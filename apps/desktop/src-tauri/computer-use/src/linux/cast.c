// Receives shared screens through PipeWire. The library is loaded when it is
// needed, so the application also starts on systems without it.
#include <dlfcn.h>
#include <pthread.h>
#include <stdlib.h>
#include <unistd.h>
#include <pipewire/pipewire.h>
#include <spa/param/video/format-utils.h>
#include "cast.h"

#define FUNCTIONS(use) \
    use(pw_init) use(pw_context_new) use(pw_context_connect_fd) use(pw_context_destroy) use(pw_core_disconnect) \
    use(pw_thread_loop_new) use(pw_thread_loop_destroy) use(pw_thread_loop_start) use(pw_thread_loop_stop) \
    use(pw_thread_loop_lock) use(pw_thread_loop_unlock) use(pw_thread_loop_signal) use(pw_thread_loop_timed_wait) \
    use(pw_thread_loop_get_loop) use(pw_stream_new) use(pw_stream_add_listener) use(pw_stream_connect) \
    use(pw_stream_destroy) use(pw_stream_dequeue_buffer) use(pw_stream_queue_buffer) use(pw_stream_update_params)

static struct {
#define FIELD(name) __typeof__(&name) name;
    FUNCTIONS(FIELD)
#undef FIELD
} pw;
static bool loaded = false;

static void load(void) {
    void *library = dlopen("libpipewire-0.3.so.0", RTLD_NOW | RTLD_LOCAL);
    if (library == NULL) return;
#define FIND(name) if ((pw.name = (__typeof__(&name))dlsym(library, #name)) == NULL) return;
    FUNCTIONS(FIND)
#undef FIND
    pw.pw_init(NULL, NULL);
    loaded = true;
}

struct cast {
    struct pw_thread_loop *loop;
    struct pw_context *context;
    struct pw_core *core;
    struct pw_stream *stream;
    struct spa_hook listener;
    struct spa_video_info_raw format;
    // The newest picture stays out of the queue until a newer one arrives.
    struct pw_buffer *held;
    bool failed;
};

static void on_state(void *data, enum pw_stream_state old, enum pw_stream_state state, const char *error) {
    (void)old; (void)error;
    struct cast *cast = data;
    if (state == PW_STREAM_STATE_ERROR || state == PW_STREAM_STATE_UNCONNECTED) {
        cast->failed = true;
        pw.pw_thread_loop_signal(cast->loop, false);
    }
}

static void on_param(void *data, uint32_t id, const struct spa_pod *param) {
    struct cast *cast = data;
    if (id != SPA_PARAM_Format || param == NULL || spa_format_video_raw_parse(param, &cast->format) < 0) return;
    uint8_t memory[512];
    struct spa_pod_builder builder = SPA_POD_BUILDER_INIT(memory, sizeof memory);
    const struct spa_pod *buffers = spa_pod_builder_add_object(&builder,
        SPA_TYPE_OBJECT_ParamBuffers, SPA_PARAM_Buffers,
        SPA_PARAM_BUFFERS_buffers, SPA_POD_CHOICE_RANGE_Int(4, 3, 8),
        SPA_PARAM_BUFFERS_dataType, SPA_POD_CHOICE_FLAGS_Int((1 << SPA_DATA_MemPtr) | (1 << SPA_DATA_MemFd)));
    pw.pw_stream_update_params(cast->stream, &buffers, 1);
}

static bool usable(const struct pw_buffer *buffer) {
    const struct spa_data *data = &buffer->buffer->datas[0];
    // A change of the pointer alone comes without a picture.
    return buffer->buffer->n_datas > 0 && data->data != NULL && data->chunk->size > 0
        && (data->chunk->flags & SPA_CHUNK_FLAG_CORRUPTED) == 0;
}

static void on_process(void *data) {
    struct cast *cast = data;
    struct pw_buffer *buffer;
    while ((buffer = pw.pw_stream_dequeue_buffer(cast->stream)) != NULL) {
        if (!usable(buffer)) {
            pw.pw_stream_queue_buffer(cast->stream, buffer);
            continue;
        }
        if (cast->held != NULL) pw.pw_stream_queue_buffer(cast->stream, cast->held);
        cast->held = buffer;
        pw.pw_thread_loop_signal(cast->loop, false);
    }
}

static void on_removed(void *data, struct pw_buffer *buffer) {
    struct cast *cast = data;
    if (cast->held == buffer) cast->held = NULL;
}

static const struct pw_stream_events events = {
    PW_VERSION_STREAM_EVENTS,
    .state_changed = on_state, .param_changed = on_param, .process = on_process, .remove_buffer = on_removed,
};

static bool start(struct cast *cast, int connection, uint32_t node) {
    cast->context = pw.pw_context_new(pw.pw_thread_loop_get_loop(cast->loop), NULL, 0);
    if (cast->context == NULL) {
        close(connection);
        return false;
    }
    cast->core = pw.pw_context_connect_fd(cast->context, connection, NULL, 0);
    if (cast->core == NULL) return false;
    cast->stream = pw.pw_stream_new(cast->core, "screen", NULL);
    if (cast->stream == NULL) return false;
    pw.pw_stream_add_listener(cast->stream, &cast->listener, &events, cast);
    uint8_t memory[1024];
    struct spa_pod_builder builder = SPA_POD_BUILDER_INIT(memory, sizeof memory);
    const struct spa_pod *format = spa_pod_builder_add_object(&builder,
        SPA_TYPE_OBJECT_Format, SPA_PARAM_EnumFormat,
        SPA_FORMAT_mediaType, SPA_POD_Id(SPA_MEDIA_TYPE_video),
        SPA_FORMAT_mediaSubtype, SPA_POD_Id(SPA_MEDIA_SUBTYPE_raw),
        SPA_FORMAT_VIDEO_format, SPA_POD_CHOICE_ENUM_Id(5, SPA_VIDEO_FORMAT_BGRx,
            SPA_VIDEO_FORMAT_BGRx, SPA_VIDEO_FORMAT_BGRA, SPA_VIDEO_FORMAT_RGBx, SPA_VIDEO_FORMAT_RGBA),
        SPA_FORMAT_VIDEO_size, SPA_POD_CHOICE_RANGE_Rectangle(
            &SPA_RECTANGLE(1920, 1080), &SPA_RECTANGLE(1, 1), &SPA_RECTANGLE(16384, 16384)),
        SPA_FORMAT_VIDEO_framerate, SPA_POD_Fraction(&SPA_FRACTION(0, 1)),
        // The agent looks a few times per action; more pictures only cost time.
        SPA_FORMAT_VIDEO_maxFramerate, SPA_POD_CHOICE_RANGE_Fraction(
            &SPA_FRACTION(15, 1), &SPA_FRACTION(1, 1), &SPA_FRACTION(30, 1)));
    return pw.pw_stream_connect(cast->stream, PW_DIRECTION_INPUT, node,
        PW_STREAM_FLAG_AUTOCONNECT | PW_STREAM_FLAG_MAP_BUFFERS, &format, 1) >= 0;
}

struct cast *computer_cast_open(int connection, uint32_t node) {
    static pthread_once_t once = PTHREAD_ONCE_INIT;
    pthread_once(&once, load);
    struct cast *cast = loaded ? calloc(1, sizeof *cast) : NULL;
    if (cast != NULL) cast->loop = pw.pw_thread_loop_new("verboo-screen", NULL);
    if (cast == NULL || cast->loop == NULL) {
        close(connection);
        free(cast);
        return NULL;
    }
    pw.pw_thread_loop_lock(cast->loop);
    bool started = start(cast, connection, node) && pw.pw_thread_loop_start(cast->loop) >= 0;
    pw.pw_thread_loop_unlock(cast->loop);
    if (started) return cast;
    computer_cast_close(cast);
    return NULL;
}

bool computer_cast_size(struct cast *cast, int seconds, int *width, int *height) {
    pw.pw_thread_loop_lock(cast->loop);
    while (cast->held == NULL && !cast->failed && seconds-- > 0) pw.pw_thread_loop_timed_wait(cast->loop, 1);
    bool found = cast->held != NULL && !cast->failed;
    *width = (int)cast->format.size.width;
    *height = (int)cast->format.size.height;
    pw.pw_thread_loop_unlock(cast->loop);
    return found;
}

bool computer_cast_read(struct cast *cast, uint8_t *pixels, int width, int height) {
    pw.pw_thread_loop_lock(cast->loop);
    const struct spa_data *data = cast->held == NULL ? NULL : &cast->held->buffer->datas[0];
    bool same = data != NULL && !cast->failed && (int)cast->format.size.width == width && (int)cast->format.size.height == height;
    size_t stride = same && data->chunk->stride > 0 ? (size_t)data->chunk->stride : (size_t)width * 4;
    // The size comes from another process.
    if (same && data->chunk->offset + stride * (size_t)(height - 1) + (size_t)width * 4 > data->maxsize) same = false;
    if (same) {
        bool red_first = cast->format.format == SPA_VIDEO_FORMAT_RGBx || cast->format.format == SPA_VIDEO_FORMAT_RGBA;
        const uint8_t *rows = (const uint8_t *)data->data + data->chunk->offset;
        for (int y = 0; y < height; y++) {
            const uint8_t *from = rows + stride * (size_t)y;
            for (int x = 0; x < width; x++, from += 4, pixels += 4) {
                pixels[0] = from[red_first ? 0 : 2];
                pixels[1] = from[1];
                pixels[2] = from[red_first ? 2 : 0];
                pixels[3] = 255;
            }
        }
    }
    pw.pw_thread_loop_unlock(cast->loop);
    return same;
}

void computer_cast_close(struct cast *cast) {
    pw.pw_thread_loop_stop(cast->loop);
    if (cast->stream != NULL) pw.pw_stream_destroy(cast->stream);
    if (cast->core != NULL) pw.pw_core_disconnect(cast->core);
    if (cast->context != NULL) pw.pw_context_destroy(cast->context);
    pw.pw_thread_loop_destroy(cast->loop);
    free(cast);
}
