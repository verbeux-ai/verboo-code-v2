#include <stdbool.h>
#include <stdint.h>

// The newest picture of one screen that the user shares. Each function may be
// called from any thread, but not from two at the same time for one screen.
struct cast;

// Takes the connection in any case. NULL when PipeWire is missing or refuses.
struct cast *computer_cast_open(int connection, uint32_t node);
// Waits for the first picture and gives its size in pixels.
bool computer_cast_size(struct cast *cast, int seconds, int *width, int *height);
// RGBA rows of exactly width * 4 bytes. False when the size changed meanwhile.
bool computer_cast_read(struct cast *cast, uint8_t *pixels, int width, int height);
void computer_cast_close(struct cast *cast);
