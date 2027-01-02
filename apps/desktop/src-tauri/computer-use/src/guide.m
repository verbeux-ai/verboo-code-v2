// A card beside the privacy page of System Settings. The user drags the
// application from it into the list, which is how macOS adds one by hand.
#import <AppKit/AppKit.h>
#include <stdatomic.h>
#include "macos.h"

static const CGFloat width = 440, height = 128, edge = 16, row = 56, gap = 10;
static NSString *const settings_id = @"com.apple.systempreferences";
static atomic_bool guide_open = false;

@interface VerbooGuideRow : NSView <NSDraggingSource>
@property NSImage *icon;
@property NSURL *application;
@end

@implementation VerbooGuideRow
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (BOOL)mouseDownCanMoveWindow { return NO; }
- (NSView *)hitTest:(NSPoint)point { return [super hitTest:point] == nil ? nil : self; }
- (void)resetCursorRects { [self addCursorRect:self.bounds cursor:NSCursor.openHandCursor]; }
- (void)mouseDown:(NSEvent *)event {}
- (void)mouseDragged:(NSEvent *)event {
    NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:self.application];
    NSPoint at = [self convertPoint:event.locationInWindow fromView:nil];
    [item setDraggingFrame:NSMakeRect(at.x - 24, at.y - 24, 48, 48) contents:self.icon];
    [self beginDraggingSessionWithItems:@[item] event:event source:self];
}
// Never a move or a deletion: the Trash must not accept the application from here.
- (NSDragOperation)draggingSession:(NSDraggingSession *)session sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
    return NSDragOperationCopy | NSDragOperationLink | NSDragOperationGeneric;
}
@end

@interface VerbooGuide : NSObject
@property NSPanel *panel;
@property NSTimer *timer;
@property NSTextField *text;
@property NSDate *seen;
@end

static VerbooGuide *guide;

// The privacy page in the coordinates of AppKit, or an empty rectangle.
static NSRect settings_frame(void) {
    NSRunningApplication *settings = [NSRunningApplication runningApplicationsWithBundleIdentifier:settings_id].firstObject;
    if (settings == nil) return NSZeroRect;
    NSArray<NSDictionary *> *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
    for (NSDictionary *window in windows) {
        CGRect bounds;
        if ([window[(__bridge NSString *)kCGWindowOwnerPID] intValue] != settings.processIdentifier) continue;
        if ([window[(__bridge NSString *)kCGWindowLayer] intValue] != 0) continue;
        if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(__bridge NSString *)kCGWindowBounds], &bounds)) continue;
        // Questions of System Settings are small windows over the page.
        if (bounds.size.width < 500 || bounds.size.height < 300) continue;
        return NSMakeRect(bounds.origin.x, NSMaxY(NSScreen.screens.firstObject.frame) - CGRectGetMaxY(bounds), bounds.size.width, bounds.size.height);
    }
    return NSZeroRect;
}

@implementation VerbooGuide
- (void)close {
    [self.timer invalidate];
    self.timer = nil;
    [self.panel orderOut:nil];
    atomic_store(&guide_open, false);
}

- (void)follow {
    NSRect page = settings_frame();
    if (NSIsEmptyRect(page)) {
        [self.panel orderOut:nil];
        // System Settings takes a moment to open. Closing it later ends the request.
        if (-self.seen.timeIntervalSinceNow > 12) [self close];
        return;
    }
    self.seen = [NSDate dateWithTimeIntervalSinceNow:-10];
    NSPoint middle = NSMakePoint(NSMidX(page), NSMidY(page));
    NSScreen *screen = NSScreen.mainScreen;
    for (NSScreen *candidate in NSScreen.screens) if (NSPointInRect(middle, candidate.frame)) screen = candidate;
    NSRect area = screen.visibleFrame;
    CGFloat below = NSMinY(page) - gap - height;
    // Without room below the page the card covers its lower edge, under the list.
    CGFloat y = below >= NSMinY(area) ? below : MAX(NSMinY(page), NSMinY(area)) + gap;
    CGFloat x = MIN(MAX(NSMidX(page) - width / 2, NSMinX(area) + gap), NSMaxX(area) - width - gap);
    [self.panel setFrameOrigin:NSMakePoint(round(x), round(y))];
    if (!self.panel.visible) [self.panel orderFrontRegardless];
}

- (void)build {
    NSURL *application = NSBundle.mainBundle.bundleURL;
    NSImage *icon = [NSWorkspace.sharedWorkspace iconForFile:application.path];
    icon.size = NSMakeSize(48, 48);
    NSPanel *panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0, 0, width, height)
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel backing:NSBackingStoreBuffered defer:YES];
    panel.releasedWhenClosed = NO;
    panel.level = NSStatusWindowLevel;
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.hidesOnDeactivate = NO;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;

    NSVisualEffectView *card = [[NSVisualEffectView alloc] initWithFrame:NSMakeRect(0, 0, width, height)];
    card.material = NSVisualEffectMaterialPopover;
    card.state = NSVisualEffectStateActive;
    card.wantsLayer = YES;
    card.layer.cornerRadius = 16;
    card.layer.cornerCurve = kCACornerCurveContinuous;
    card.layer.masksToBounds = YES;
    panel.contentView = card;

    NSTextField *text = [NSTextField wrappingLabelWithString:@""];
    text.frame = NSMakeRect(edge, edge + row + 6, width - 2 * edge - 28, 36);
    text.font = [NSFont systemFontOfSize:13];
    text.selectable = NO;
    [card addSubview:text];

    NSImage *cross = [NSImage imageWithSystemSymbolName:@"xmark" accessibilityDescription:nil];
    NSButton *close = [NSButton buttonWithImage:cross target:self action:@selector(close)];
    close.bordered = NO;
    close.contentTintColor = NSColor.secondaryLabelColor;
    close.frame = NSMakeRect(width - edge - 18, height - edge - 18, 18, 18);
    [card addSubview:close];

    NSBox *frame = [[NSBox alloc] initWithFrame:NSMakeRect(edge, edge, width - 2 * edge, row)];
    frame.boxType = NSBoxCustom;
    frame.cornerRadius = 12;
    frame.borderWidth = 1;
    frame.borderColor = NSColor.separatorColor;
    frame.fillColor = NSColor.controlBackgroundColor;
    frame.contentViewMargins = NSZeroSize;
    VerbooGuideRow *item = [[VerbooGuideRow alloc] initWithFrame:NSMakeRect(0, 0, width - 2 * edge, row)];
    item.icon = icon;
    item.application = application;
    frame.contentView = item;
    NSImageView *picture = [[NSImageView alloc] initWithFrame:NSMakeRect(12, (row - 36) / 2, 36, 36)];
    picture.image = icon;
    [item addSubview:picture];
    NSString *name = [NSFileManager.defaultManager displayNameAtPath:application.path];
    NSTextField *title = [NSTextField labelWithString:[name.pathExtension isEqualToString:@"app"] ? name.stringByDeletingPathExtension : name];
    title.font = [NSFont systemFontOfSize:14 weight:NSFontWeightSemibold];
    title.frame = NSMakeRect(60, (row - 18) / 2, width - 2 * edge - 110, 18);
    [item addSubview:title];
    NSImageView *arrow = [[NSImageView alloc] initWithFrame:NSMakeRect(width - 2 * edge - 40, (row - 24) / 2, 24, 24)];
    arrow.image = [NSImage imageWithSystemSymbolName:@"arrow.up" accessibilityDescription:nil];
    arrow.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:17 weight:NSFontWeightSemibold];
    arrow.contentTintColor = [NSColor colorWithSRGBRed:0xAD / 255.0 green:0x34 / 255.0 blue:0xFE / 255.0 alpha:1];
    [item addSubview:arrow];
    [card addSubview:frame];
    self.panel = panel;
    self.text = text;
}
@end

bool computer_guide_show(const char *text) {
    // Only an application bundle can be added to the list.
    if (![NSBundle.mainBundle.bundleURL.pathExtension isEqualToString:@"app"]) return false;
    if (guide == nil) {
        guide = [VerbooGuide new];
        [guide build];
    }
    guide.text.stringValue = @(text) ?: @"";
    guide.seen = NSDate.date;
    atomic_store(&guide_open, true);
    if (guide.timer == nil) {
        guide.timer = [NSTimer timerWithTimeInterval:0.1 target:guide selector:@selector(follow) userInfo:nil repeats:YES];
        // The card also follows while a menu is open or the user drags.
        [NSRunLoop.mainRunLoop addTimer:guide.timer forMode:NSRunLoopCommonModes];
    }
    return true;
}

void computer_guide_hide(void) { [guide close]; }

bool computer_guide_open(void) { return atomic_load(&guide_open); }
