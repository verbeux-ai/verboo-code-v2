#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

void computer_access(bool *capture, bool *input);
// The user allowed screen recording after this process started, which the
// system does not tell a running process.
void computer_confirm_capture(void);
// JSON array of normal windows on screen, the front one first. The caller frees it.
char *computer_windows(void);
void computer_activate(int pid, double x, double y, double width, double height, const char *title);
// JSON array of the screens, the main one first. The caller frees it.
char *computer_screens(void);
// JSON object of a program, or NULL. The caller frees it.
char *computer_front(void);
char *computer_owner_at(double x, double y);
double computer_scale(double x, double y, double width, double height);
// RGBA rows of exactly width * 4 bytes, or NULL. The caller frees it. Without a
// pid it draws the screen at these bounds.
uint8_t *computer_capture(int pid, double x, double y, double width, double height, int pixels_wide, int pixels_high);

typedef enum { POINTER_MOVE, POINTER_DRAG, POINTER_DOWN, POINTER_UP } pointer_event;
// A window with its position and its height.
typedef struct { int pid; int64_t window; double x, y, height; } pointer_target;
// Finds the window that receives pointer input at a position. False when only the
// pointer of the user reaches what is there.
bool computer_aim(double x, double y, pointer_target *target);
// Without a target these move and use the pointer of the user.
bool computer_pointer(const pointer_target *target, pointer_event event, double x, double y, int button, int count);
bool computer_scroll(const pointer_target *target, double x, double y, int dx, int dy);
bool computer_pointer_at(double *x, double *y);
void computer_pointer_back(double x, double y);
// The drawn pointer of the agent: RGBA rows of a square picture and the position of
// its top left corner. Both expect the main thread. The picture is read once.
void computer_arrow_show(const uint8_t *pixels, int side, double x, double y, double width);
void computer_arrow_hide(void);
// Seconds since the last key, button or movement.
double computer_idle(void);
bool computer_key(uint16_t code, uint64_t flags);
bool computer_text(const uint16_t *text, size_t length);

// JSON object of an installed application, or NULL. The caller frees it.
char *computer_find_app(const char *name);
bool computer_open_app(const char *path);
// Both expect a live NSWindow and the main thread.
void computer_float_panel(void *window, bool keyboard, double radius);
void computer_show_quietly(void *window);
void computer_show_panel(void *window);
void computer_release_keyboard(void *window);

// A card beside the privacy page of System Settings with the application to drag
// into it. Showing and hiding expect the main thread. False outside a bundle.
bool computer_guide_show(const char *text);
void computer_guide_hide(void);
// Whether the card still waits; the user can close it or System Settings.
bool computer_guide_open(void);
