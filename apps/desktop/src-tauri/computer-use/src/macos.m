// The macOS calls behind macos.rs. Input events and the capture for macOS 13 are
// derived from MiniSkydive's Swift client (Apache-2.0), translated to
// Objective-C.
//
// Calls arrive on a worker thread. The main thread never waits for that worker,
// so the few AppKit calls that belong to the main thread may wait for it.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CoreImage/CoreImage.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <objc/runtime.h>
#include <dlfcn.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <stdatomic.h>
#include <unistd.h>
#include "macos.h"

static void on_main(dispatch_block_t block) {
    if (pthread_main_np() != 0) block(); else dispatch_sync(dispatch_get_main_queue(), block);
}

static atomic_bool capture_confirmed = false;

void computer_confirm_capture(void) { atomic_store(&capture_confirmed, true); }

void computer_access(bool *capture, bool *input) {
    *capture = atomic_load(&capture_confirmed) || CGPreflightScreenCaptureAccess();
    *input = AXIsProcessTrusted();
}

static char *json(id value) {
    NSData *data = value == nil ? nil : [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
    return data == nil ? NULL : strndup(data.bytes, data.length);
}

static NSArray<NSDictionary *> *visible_windows(void) {
    CFArrayRef list = CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
    return CFBridgingRelease(list) ?: @[];
}

static CGRect window_bounds(NSDictionary *window) {
    CGRect bounds = CGRectNull;
    CFDictionaryRef value = (__bridge CFDictionaryRef)window[(__bridge NSString *)kCGWindowBounds];
    if (value == NULL || !CGRectMakeWithDictionaryRepresentation(value, &bounds)) return CGRectNull;
    return bounds;
}

static bool normal_window(NSDictionary *window) {
    CGRect bounds = window_bounds(window);
    return [window[(__bridge NSString *)kCGWindowLayer] intValue] == 0
        && [window[(__bridge NSString *)kCGWindowAlpha] doubleValue] > 0
        && !CGRectIsNull(bounds) && bounds.size.width >= 40 && bounds.size.height >= 40;
}

char *computer_windows(void) {
    @autoreleasepool {
        NSMutableArray *out = [NSMutableArray array];
        for (NSDictionary *window in visible_windows()) {
            if (!normal_window(window)) continue;
            CGRect bounds = window_bounds(window);
            pid_t pid = [window[(__bridge NSString *)kCGWindowOwnerPID] intValue];
            NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
            [out addObject:@{
                @"id": window[(__bridge NSString *)kCGWindowNumber],
                @"pid": @(pid),
                @"app": window[(__bridge NSString *)kCGWindowOwnerName] ?: app.localizedName ?: @"",
                @"appId": app.bundleIdentifier ?: @"",
                @"title": window[(__bridge NSString *)kCGWindowName] ?: @"",
                @"x": @(lround(bounds.origin.x)),
                @"y": @(lround(bounds.origin.y)),
                @"width": @(lround(bounds.size.width)),
                @"height": @(lround(bounds.size.height)),
            }];
        }
        return json(out);
    }
}

char *computer_screens(void) {
    @autoreleasepool {
        CGDirectDisplayID displays[16];
        uint32_t count = 0;
        CGGetActiveDisplayList(16, displays, &count);
        NSMutableArray *out = [NSMutableArray array];
        for (uint32_t n = 0; n < count; n++) {
            CGRect bounds = CGDisplayBounds(displays[n]);
            NSDictionary *screen = @{
                @"number": @(displays[n]),
                @"x": @(lround(bounds.origin.x)),
                @"y": @(lround(bounds.origin.y)),
                @"width": @(lround(bounds.size.width)),
                @"height": @(lround(bounds.size.height)),
            };
            [out insertObject:screen atIndex:CGDisplayIsMain(displays[n]) ? 0 : out.count];
        }
        return json(out);
    }
}

static bool near(CGRect a, CGRect b) {
    return fabs(a.origin.x - b.origin.x) < 2 && fabs(a.origin.y - b.origin.y) < 2
        && fabs(a.size.width - b.size.width) < 2 && fabs(a.size.height - b.size.height) < 2;
}

static CGRect element_frame(AXUIElementRef element) {
    CGRect frame = CGRectNull;
    CFTypeRef origin = NULL, extent = NULL;
    if (AXUIElementCopyAttributeValue(element, kAXPositionAttribute, &origin) == kAXErrorSuccess
        && AXUIElementCopyAttributeValue(element, kAXSizeAttribute, &extent) == kAXErrorSuccess) {
        CGPoint point;
        CGSize size;
        if (AXValueGetValue(origin, kAXValueTypeCGPoint, &point) && AXValueGetValue(extent, kAXValueTypeCGSize, &size)) {
            frame = (CGRect){point, size};
        }
    }
    if (origin != NULL) CFRelease(origin);
    if (extent != NULL) CFRelease(extent);
    return frame;
}

void computer_activate(int pid, double x, double y, double width, double height, const char *title) {
    @autoreleasepool {
        CGRect wanted = CGRectMake(x, y, width, height);
        NSString *name = @(title) ?: @"";
        AXUIElementRef app = AXUIElementCreateApplication(pid);
        AXUIElementSetMessagingTimeout(app, 1);
        CFTypeRef value = NULL;
        if (AXUIElementCopyAttributeValue(app, kAXWindowsAttribute, &value) == kAXErrorSuccess
            && CFGetTypeID(value) == CFArrayGetTypeID()) {
            AXUIElementRef match = NULL;
            for (id item in (__bridge NSArray *)value) {
                AXUIElementRef window = (__bridge AXUIElementRef)item;
                if (!near(element_frame(window), wanted)) continue;
                CFTypeRef text = NULL;
                AXUIElementCopyAttributeValue(window, kAXTitleAttribute, &text);
                bool same = text != NULL && [(__bridge id)text isEqual:name];
                if (text != NULL) CFRelease(text);
                if (match == NULL || same) match = window;
                if (same) break;
            }
            if (match != NULL) {
                AXUIElementSetAttributeValue(match, kAXMainAttribute, kCFBooleanTrue);
                AXUIElementPerformAction(match, kAXRaiseAction);
            }
        }
        if (value != NULL) CFRelease(value);
        NSRunningApplication *running = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
        on_main(^{
            // The active application has to give way, or the system ignores the request.
            if (@available(macOS 14.0, *)) {
                if (NSApp.active && running != nil) [NSApp yieldActivationToApplication:running];
            }
            [running activateWithOptions:0];
        });
        // The system may still refuse while the product is not active itself.
        AXUIElementSetAttributeValue(app, kAXFrontmostAttribute, kCFBooleanTrue);
        CFRelease(app);
    }
}

static char *program(pid_t pid, NSString *name) {
    NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    return json(@{@"pid": @(pid), @"app": name ?: app.localizedName ?: @"", @"appId": app.bundleIdentifier ?: @""});
}

char *computer_front(void) {
    @autoreleasepool {
        __block NSRunningApplication *app = nil;
        on_main(^{ app = NSWorkspace.sharedWorkspace.frontmostApplication; });
        return app == nil ? NULL : program(app.processIdentifier, app.localizedName);
    }
}

// The window that a click at a position reaches; nil for the desktop itself.
static NSDictionary *window_at(double x, double y) {
    // AppKit measures from the bottom of the first screen, the window server from its top.
    double height = CGDisplayBounds(CGMainDisplayID()).size.height;
    __block NSInteger number = 0;
    on_main(^{
        number = [NSWindow windowNumberAtPoint:NSMakePoint(x, height - y) belowWindowWithWindowNumber:0];
    });
    if (number <= 0) return nil;
    for (NSDictionary *window in visible_windows()) {
        if ([window[(__bridge NSString *)kCGWindowNumber] integerValue] == number) return window;
    }
    return nil;
}

char *computer_owner_at(double x, double y) {
    @autoreleasepool {
        NSDictionary *window = window_at(x, y);
        return window == nil ? NULL : program([window[(__bridge NSString *)kCGWindowOwnerPID] intValue],
                                              window[(__bridge NSString *)kCGWindowOwnerName]);
    }
}

static CGDirectDisplayID display_of(CGRect bounds) {
    CGDirectDisplayID displays[16], best = CGMainDisplayID();
    uint32_t count = 0;
    double area = 0;
    CGGetActiveDisplayList(16, displays, &count);
    for (uint32_t n = 0; n < count; n++) {
        CGRect shared = CGRectIntersection(CGDisplayBounds(displays[n]), bounds);
        if (!CGRectIsNull(shared) && shared.size.width * shared.size.height > area) {
            area = shared.size.width * shared.size.height;
            best = displays[n];
        }
    }
    return best;
}

double computer_scale(double x, double y, double width, double height) {
    CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display_of(CGRectMake(x, y, width, height)));
    if (mode == NULL) return 1;
    double scale = CGDisplayModeGetWidth(mode) > 0
        ? (double)CGDisplayModeGetPixelWidth(mode) / (double)CGDisplayModeGetWidth(mode) : 1;
    CGDisplayModeRelease(mode);
    return scale;
}

// Waits for one complete picture of a stream, for systems without single captures.
@interface OneCapture : NSObject <SCStreamOutput, SCStreamDelegate>
@property(nonatomic) CGImageRef image;
@property(nonatomic) dispatch_semaphore_t done;
@end

@implementation OneCapture
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample ofType:(SCStreamOutputType)type {
    if (type != SCStreamOutputTypeScreen || !CMSampleBufferIsValid(sample) || self.image != NULL) return;
    NSArray *details = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, false);
    NSNumber *status = [details.firstObject objectForKey:SCStreamFrameInfoStatus];
    if (status != nil && status.integerValue != SCFrameStatusComplete) return;
    CVImageBufferRef pixels = CMSampleBufferGetImageBuffer(sample);
    if (pixels == NULL) return;
    CIImage *picture = [CIImage imageWithCVPixelBuffer:pixels];
    self.image = [[CIContext context] createCGImage:picture fromRect:picture.extent];
    dispatch_semaphore_signal(self.done);
}
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    dispatch_semaphore_signal(self.done);
}
@end

static bool wait_for(dispatch_semaphore_t done, double seconds) {
    return dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC))) == 0;
}

static CGImageRef capture_stream(SCContentFilter *filter, SCStreamConfiguration *configuration) {
    OneCapture *output = [OneCapture new];
    output.done = dispatch_semaphore_create(0);
    SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:configuration delegate:output];
    dispatch_queue_t queue = dispatch_queue_create("ai.verboo.computer.capture", DISPATCH_QUEUE_SERIAL);
    if (![stream addStreamOutput:output type:SCStreamOutputTypeScreen sampleHandlerQueue:queue error:nil]) return NULL;
    [stream startCaptureWithCompletionHandler:^(NSError *error) {
        if (error != nil) dispatch_semaphore_signal(output.done);
    }];
    wait_for(output.done, 3);
    dispatch_semaphore_t stopped = dispatch_semaphore_create(0);
    [stream stopCaptureWithCompletionHandler:^(NSError *error) { dispatch_semaphore_signal(stopped); }];
    wait_for(stopped, 2);
    __block CGImageRef image = NULL;
    dispatch_sync(queue, ^{ image = output.image; });
    return image;
}

static CGImageRef capture_once(SCContentFilter *filter, SCStreamConfiguration *configuration) {
    if (getenv("VERBOO_COMPUTER_STREAM_CAPTURE") == NULL) {
        if (@available(macOS 14.0, *)) {
            __block CGImageRef image = NULL;
            dispatch_semaphore_t done = dispatch_semaphore_create(0);
            [SCScreenshotManager captureImageWithFilter:filter configuration:configuration
                                      completionHandler:^(CGImageRef result, NSError *error) {
                if (result != NULL) image = CGImageRetain(result);
                dispatch_semaphore_signal(done);
            }];
            return wait_for(done, 5) ? image : NULL;
        }
    }
    return capture_stream(filter, configuration);
}

uint8_t *computer_capture(int pid, double x, double y, double width, double height, int pixels_wide, int pixels_high) {
    @autoreleasepool {
        __block SCShareableContent *content = nil;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        [SCShareableContent getShareableContentExcludingDesktopWindows:YES onScreenWindowsOnly:YES
                                                     completionHandler:^(SCShareableContent *result, NSError *error) {
            content = result;
            dispatch_semaphore_signal(done);
        }];
        if (!wait_for(done, 5) || content == nil) return NULL;
        CGRect bounds = CGRectMake(x, y, width, height);
        CGDirectDisplayID wanted = display_of(bounds);
        SCDisplay *display = nil;
        for (SCDisplay *item in content.displays) if (item.displayID == wanted) display = item;
        if (display == nil) return NULL;
        SCContentFilter *filter = nil;
        if (pid == 0) {
            // The floating bar lets clicks through while the agent acts, so it is not drawn.
            NSMutableArray<SCWindow *> *bars = [NSMutableArray array];
            for (SCWindow *item in content.windows) {
                if (item.owningApplication.processID == getpid() && item.windowLayer > 0) [bars addObject:item];
            }
            filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:bars];
        } else {
            NSMutableArray<SCRunningApplication *> *apps = [NSMutableArray array];
            for (SCRunningApplication *item in content.applications) if (item.processID == pid) [apps addObject:item];
            if (apps.count == 0) return NULL;
            // Only the application is drawn: its window, menus and dialogs.
            filter = [[SCContentFilter alloc] initWithDisplay:display includingApplications:apps exceptingWindows:@[]];
        }
        SCStreamConfiguration *configuration = [SCStreamConfiguration new];
        configuration.sourceRect = CGRectOffset(bounds, -display.frame.origin.x, -display.frame.origin.y);
        configuration.width = (size_t)pixels_wide;
        configuration.height = (size_t)pixels_high;
        configuration.pixelFormat = kCVPixelFormatType_32BGRA;
        configuration.showsCursor = NO;
        CGImageRef image = capture_once(filter, configuration);
        if (image == NULL) return NULL;

        size_t row = (size_t)pixels_wide * 4;
        uint8_t *pixels = calloc((size_t)pixels_high, row);
        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef context = pixels == NULL ? NULL : CGBitmapContextCreate(
            pixels, (size_t)pixels_wide, (size_t)pixels_high, 8, row, space,
            (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
        CGColorSpaceRelease(space);
        if (context == NULL) {
            free(pixels);
            pixels = NULL;
        } else {
            CGContextDrawImage(context, CGRectMake(0, 0, pixels_wide, pixels_high), image);
            CGContextRelease(context);
        }
        CGImageRelease(image);
        return pixels;
    }
}

static bool post(CGEventRef event) {
    if (event == NULL) return false;
    CGEventPost(kCGHIDEventTap, event);
    CFRelease(event);
    return true;
}

// An application only accepts pointer input of its own when the event names the
// window and the position in it. The system has no public names for these two.
static const CGEventField window_number = 51;
typedef void (*set_window_location)(CGEventRef, CGPoint);

static set_window_location window_location(void) {
    static set_window_location found = NULL;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ found = (set_window_location)dlsym(RTLD_DEFAULT, "CGEventSetWindowLocation"); });
    return found;
}

bool computer_aim(double x, double y, pointer_target *target) {
    @autoreleasepool {
        NSDictionary *window = window_location() == NULL ? nil : window_at(x, y);
        if (window == nil) return false;
        pid_t pid = [window[(__bridge NSString *)kCGWindowOwnerPID] intValue];
        // The Dock, the menu bar and other parts of the system follow the pointer of the user.
        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
        if (app.activationPolicy != NSApplicationActivationPolicyRegular) return false;
        // An open menu also looks where that pointer is when an item is chosen.
        if ([window[(__bridge NSString *)kCGWindowLayer] intValue] >= NSPopUpMenuWindowLevel) return false;
        CGRect bounds = window_bounds(window);
        if (CGRectIsNull(bounds)) return false;
        *target = (pointer_target){
            pid, [window[(__bridge NSString *)kCGWindowNumber] longLongValue], bounds.origin.x, bounds.origin.y, bounds.size.height,
        };
        return true;
    }
}

// Sends an event to one application. The pointer of the user does not notice.
static bool deliver(const pointer_target *target, CGEventRef event, CGPoint at) {
    if (event == NULL) return false;
    CGEventSetLocation(event, at);
    CGEventSetFlags(event, 0);
    window_location()(event, CGPointMake(at.x - target->x, at.y - target->y));
    CGEventSetIntegerValueField(event, window_number, target->window);
    CGEventSetIntegerValueField(event, kCGMouseEventWindowUnderMousePointer, target->window);
    CGEventSetIntegerValueField(event, kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent, target->window);
    CGEventPostToPid(target->pid, event);
    return true;
}

static bool deliver_pointer(const pointer_target *target, CGEventType type, CGPoint at, int button, int count) {
    // Counts presses, which is how an application tells one click from the next.
    static atomic_long presses = 0;
    bool press = type == kCGEventLeftMouseDown || type == kCGEventRightMouseDown || type == kCGEventOtherMouseDown;
    bool held = press || type == kCGEventLeftMouseDragged;
    if (press) atomic_fetch_add(&presses, 1);
    // The event types of AppKit and Quartz have the same numbers.
    NSEvent *event = [NSEvent mouseEventWithType:(NSEventType)type
                                        location:NSMakePoint(at.x - target->x, target->height - (at.y - target->y))
                                   modifierFlags:0
                                       timestamp:NSProcessInfo.processInfo.systemUptime
                                    windowNumber:(NSInteger)target->window
                                         context:nil
                                     eventNumber:atomic_load(&presses)
                                      clickCount:type == kCGEventMouseMoved ? 0 : count
                                        pressure:held ? 1 : 0];
    CGEventRef quartz = event.CGEvent;
    if (quartz == NULL) return false;
    CGEventSetIntegerValueField(quartz, kCGMouseEventButtonNumber, button);
    return deliver(target, quartz, at);
}

bool computer_pointer(const pointer_target *target, pointer_event kind, double x, double y, int button, int count) {
    static const CGEventType down[] = {kCGEventLeftMouseDown, kCGEventRightMouseDown, kCGEventOtherMouseDown};
    static const CGEventType up[] = {kCGEventLeftMouseUp, kCGEventRightMouseUp, kCGEventOtherMouseUp};
    CGEventType type = kind == POINTER_MOVE ? kCGEventMouseMoved
        : kind == POINTER_DRAG ? kCGEventLeftMouseDragged
        : kind == POINTER_DOWN ? down[button] : up[button];
    @autoreleasepool {
        if (target != NULL) return deliver_pointer(target, type, CGPointMake(x, y), button, count);
    }
    CGEventRef event = CGEventCreateMouseEvent(NULL, type, CGPointMake(x, y), (CGMouseButton)button);
    if (event == NULL) return false;
    // A modifier the user happens to hold must not change what the click means.
    CGEventSetFlags(event, 0);
    if (count > 1) CGEventSetIntegerValueField(event, kCGMouseEventClickState, count);
    return post(event);
}

bool computer_scroll(const pointer_target *target, double x, double y, int dx, int dy) {
    CGEventRef event = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 2, -dy, -dx);
    if (target != NULL) {
        bool sent = deliver(target, event, CGPointMake(x, y));
        if (event != NULL) CFRelease(event);
        return sent;
    }
    if (event != NULL) CGEventSetFlags(event, 0);
    return post(event);
}

void computer_pointer_back(double x, double y) {
    // An event, because the system handles the release before it in the same order.
    // Setting the position directly can come first, and the release moves it again.
    computer_pointer(NULL, POINTER_MOVE, x, y, 0, 1);
}

bool computer_pointer_at(double *x, double *y) {
    CGEventRef event = CGEventCreate(NULL);
    if (event == NULL) return false;
    CGPoint at = CGEventGetLocation(event);
    CFRelease(event);
    *x = at.x;
    *y = at.y;
    return true;
}

double computer_idle(void) {
    return CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateCombinedSessionState, kCGAnyInputEventType);
}

bool computer_key(uint16_t code, uint64_t flags) {
    for (int down = 1; down >= 0; down--) {
        CGEventRef event = CGEventCreateKeyboardEvent(NULL, code, down == 1);
        if (event == NULL) return false;
        CGEventSetFlags(event, flags);
        post(event);
        if (down) usleep(20000);
    }
    return true;
}

bool computer_text(const uint16_t *text, size_t length) {
    for (int down = 1; down >= 0; down--) {
        CGEventRef event = CGEventCreateKeyboardEvent(NULL, 0, down == 1);
        if (event == NULL) return false;
        CGEventSetFlags(event, 0);
        CGEventKeyboardSetUnicodeString(event, length, text);
        post(event);
        if (down) usleep(6000);
    }
    return true;
}

static NSArray<NSURL *> *application_folders(void) {
    NSMutableArray *out = [NSMutableArray array];
    for (NSString *path in @[@"/Applications", @"/System/Applications", @"/System/Applications/Utilities",
                             @"/Applications/Utilities", [NSHomeDirectory() stringByAppendingPathComponent:@"Applications"],
                             @"/System/Library/CoreServices"]) {
        [out addObject:[NSURL fileURLWithPath:path isDirectory:YES]];
    }
    return out;
}

// 3 for the whole name, 2 for its start, 1 for a part, so that "Chrome" finds Google Chrome.
static int match_name(NSString *candidate, NSString *wanted) {
    NSString *name = candidate;
    if ([name.pathExtension caseInsensitiveCompare:@"app"] == NSOrderedSame) name = name.stringByDeletingPathExtension;
    // People write "text edit" for TextEdit.
    name = [name stringByReplacingOccurrencesOfString:@" " withString:@""];
    wanted = [wanted stringByReplacingOccurrencesOfString:@" " withString:@""];
    NSStringCompareOptions loose = NSCaseInsensitiveSearch | NSDiacriticInsensitiveSearch | NSWidthInsensitiveSearch;
    if ([name compare:wanted options:loose] == NSOrderedSame) return 3;
    NSRange found = [name rangeOfString:wanted options:loose];
    return found.location == NSNotFound ? 0 : found.location == 0 ? 2 : 1;
}

char *computer_find_app(const char *text) {
    @autoreleasepool {
        NSString *wanted = [@(text) ?: @"" stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        if (wanted.length == 0) return NULL;
        NSFileManager *files = NSFileManager.defaultManager;
        NSURL *best = [NSWorkspace.sharedWorkspace URLForApplicationWithBundleIdentifier:wanted];
        int score = best == nil ? 0 : 3;
        for (NSURL *folder in application_folders()) {
            if (score == 3) break;
            NSArray<NSURL *> *items = [files contentsOfDirectoryAtURL:folder includingPropertiesForKeys:nil
                                                              options:NSDirectoryEnumerationSkipsHiddenFiles error:nil];
            NSMutableArray<NSURL *> *apps = [NSMutableArray array];
            for (NSURL *item in items) {
                if ([item.pathExtension isEqual:@"app"]) { [apps addObject:item]; continue; }
                // Publishers such as Adobe keep their applications one folder deeper.
                if (!item.hasDirectoryPath) continue;
                for (NSURL *inner in [files contentsOfDirectoryAtURL:item includingPropertiesForKeys:nil
                                                             options:NSDirectoryEnumerationSkipsHiddenFiles error:nil]) {
                    if ([inner.pathExtension isEqual:@"app"]) [apps addObject:inner];
                }
            }
            for (NSURL *item in apps) {
                int found = MAX(match_name(item.lastPathComponent, wanted), match_name([files displayNameAtPath:item.path], wanted));
                if (found > score) { score = found; best = item; }
            }
        }
        NSString *identifier = best == nil ? nil : [NSBundle bundleWithURL:best].bundleIdentifier;
        if (identifier == nil) return NULL;
        NSString *name = [files displayNameAtPath:best.path];
        if ([name.pathExtension caseInsensitiveCompare:@"app"] == NSOrderedSame) name = name.stringByDeletingPathExtension;
        return json(@{@"app": name, @"appId": identifier, @"target": best.path});
    }
}

bool computer_open_app(const char *path) {
    @autoreleasepool {
        NSWorkspaceOpenConfiguration *configuration = [NSWorkspaceOpenConfiguration configuration];
        configuration.activates = YES;
        __block bool opened = false;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        NSURL *app = [NSURL fileURLWithPath:@(path)];
        on_main(^{
            if (@available(macOS 14.0, *)) {
                NSString *identifier = [NSBundle bundleWithURL:app].bundleIdentifier;
                if (NSApp.active && identifier != nil) [NSApp yieldActivationToApplicationWithBundleIdentifier:identifier];
            }
        });
        [NSWorkspace.sharedWorkspace openApplicationAtURL:app configuration:configuration
                                        completionHandler:^(NSRunningApplication *running, NSError *error) {
            opened = running != nil;
            dispatch_semaphore_signal(done);
        }];
        return wait_for(done, 15) && opened;
    }
}

// Takes the keyboard without activating the product, so the application the
// user works in stays in front while they write in the bar.
@interface VerbooFloatingPanel : NSPanel
@end

@implementation VerbooFloatingPanel
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

// Only shows something. AppKit never picks it when another window gives the keyboard up.
@interface VerbooQuietPanel : NSPanel
@end

@implementation VerbooQuietPanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

// The pointer of the agent. It stays over menus and lets every click through.
static NSPanel *arrow;

void computer_arrow_show(const uint8_t *pixels, int side, double x, double y, double width) {
    double height = CGDisplayBounds(CGMainDisplayID()).size.height;
    if (arrow == nil) {
        NSData *data = [NSData dataWithBytes:pixels length:(NSUInteger)side * (NSUInteger)side * 4];
        CGDataProviderRef provider = CGDataProviderCreateWithCFData((__bridge CFDataRef)data);
        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGImageRef image = CGImageCreate((size_t)side, (size_t)side, 8, 32, (size_t)side * 4, space,
            (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big, provider, NULL, true, kCGRenderingIntentDefault);
        arrow = [[VerbooQuietPanel alloc] initWithContentRect:NSMakeRect(0, 0, width, width)
                                                    styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                                      backing:NSBackingStoreBuffered
                                                        defer:NO];
        arrow.opaque = NO;
        arrow.backgroundColor = NSColor.clearColor;
        arrow.hasShadow = NO;
        arrow.hidesOnDeactivate = NO;
        arrow.ignoresMouseEvents = YES;
        arrow.animationBehavior = NSWindowAnimationBehaviorNone;
        arrow.level = NSPopUpMenuWindowLevel + 1;
        arrow.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary
            | NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorIgnoresCycle;
        arrow.contentView.wantsLayer = YES;
        arrow.contentView.layer.contents = (__bridge id)image;
        CGImageRelease(image);
        CGColorSpaceRelease(space);
        CGDataProviderRelease(provider);
    }
    [arrow setFrameOrigin:NSMakePoint(x, height - y - width)];
    if (!arrow.visible) [arrow orderFrontRegardless];
}

void computer_arrow_hide(void) { [arrow orderOut:nil]; }

void computer_float_panel(void *handle, bool keyboard, double radius) {
    NSWindow *window = (__bridge NSWindow *)handle;
    // The window library creates a plain window. A panel has the same storage.
    if (class_getInstanceSize(NSPanel.class) > class_getInstanceSize(window.class)) return;
    object_setClass(window, keyboard ? VerbooFloatingPanel.class : VerbooQuietPanel.class);
    NSPanel *panel = (NSPanel *)window;
    panel.styleMask |= NSWindowStyleMaskNonactivatingPanel;
    panel.floatingPanel = YES;
    panel.becomesKeyOnlyIfNeeded = NO;
    panel.hidesOnDeactivate = NO;
    panel.level = NSStatusWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary
        | NSWindowCollectionBehaviorStationary;
    // The page fills the window, so its corners are cut by the layer that holds it.
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.hasShadow = YES;
    panel.contentView.wantsLayer = YES;
    panel.contentView.layer.cornerRadius = radius;
    panel.contentView.layer.cornerCurve = kCACornerCurveContinuous;
    panel.contentView.layer.masksToBounds = YES;
}

void computer_release_keyboard(void *handle) {
    NSWindow *window = (__bridge NSWindow *)handle;
    if (!window.keyWindow) return;
    // Leaving the screen is what hands the keyboard back to the application in front.
    [window orderOut:nil];
    [window orderFrontRegardless];
}

void computer_show_quietly(void *handle) {
    [(__bridge NSWindow *)handle orderFrontRegardless];
}

void computer_show_panel(void *handle) {
    NSWindow *window = (__bridge NSWindow *)handle;
    [window orderFrontRegardless];
    [window makeKeyWindow];
}
