#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

void computer_access(bool *capture, bool *input);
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
bool computer_pointer(pointer_event event, double x, double y, int button, int count);
bool computer_scroll(int dx, int dy);
bool computer_key(uint16_t code, uint64_t flags);
bool computer_text(const uint16_t *text, size_t length);

// JSON object of an installed application, or NULL. The caller frees it.
char *computer_find_app(const char *name);
bool computer_open_app(const char *path);
// Both expect a live NSWindow and the main thread.
void computer_float_panel(void *window);
void computer_show_panel(void *window);
void computer_release_keyboard(void *window);
