#include "engine.h"
#include "primitives.h"

#include <string.h>

/* Memory for the preview's delays. Far more than the pedal has, so a patch over
 * 512 KB still plays. */
#define POOL_BYTES (64u * 1024u * 1024u)

typedef struct {
    engine_node n;
    float out, prev;
    dsp_delay delay;
    dsp_curve curve;
    dsp_over over;
    dsp_smooth smooth;
    dsp_ramp ramp;
    dsp_hold hold;
    uint32_t noise;
    uint32_t offset, bytes; /* delay memory within the pool; bytes 0 = none */
} node;

static engine_node program[ENGINE_MAX_NODES];
static node banks[2][ENGINE_MAX_NODES];
static node *nodes = banks[0];
static float tables[2][ENGINE_MAX_TABLE]; /* one bank plays while the other is filled */
static int count;
static int fault;
static int no_memory[ENGINE_MAX_NODES], no_memory_count;
static float input[ENGINE_MAX_FRAMES], output[ENGINE_MAX_FRAMES];
static union { float f; unsigned char b[POOL_BYTES]; } pool;

static struct { uint32_t offset, bytes; } used[2 * ENGINE_MAX_NODES]; /* sorted by offset */
static int used_count;

static float scope[ENGINE_SCOPE_ROWS * ENGINE_MAX_NODES * 2];
static int scope_rows, scope_samples;

static int delay_interp(const engine_node *n) { return n->options & 3; }
static int delay_storage(const engine_node *n) { return (n->options >> 2) & 1; }
static int delay_in_ms(const engine_node *n) { return (n->options >> 3) & 1; }

static void claim(uint32_t offset, uint32_t bytes)
{
    int i = used_count++;
    while (i > 0 && used[i - 1].offset > offset) { used[i] = used[i - 1]; i--; }
    used[i].offset = offset;
    used[i].bytes = bytes;
}

/* First gap that fits. Returns 0 if there is none. */
static int find_room(uint32_t bytes, uint32_t *offset)
{
    uint32_t at = 0;
    int i;
    for (i = 0; i < used_count; i++) {
        if (used[i].offset - at >= bytes) break;
        at = used[i].offset + used[i].bytes;
    }
    if (POOL_BYTES - at < bytes) return 0;
    *offset = at;
    return 1;
}

/* Give a delay memory of the right size, keeping its most recent contents. */
static int fit_delay(node *k, int old_storage)
{
    const int storage = delay_storage(&k->n);
    const uint32_t size = DSP_DELAY_SIZE(k->n.size, delay_interp(&k->n));
    const uint32_t width = storage == DSP_INT16 ? 2u : 4u;
    const dsp_delay old = k->delay;
    const int had = k->bytes != 0;
    uint32_t keep, i;

    if (had && old.size == size && old_storage == storage) { k->delay.max = (uint32_t)k->n.size; return 1; }
    k->bytes = 0;
    if (size > POOL_BYTES / width) return 0;
    if (!find_room((size * width + 3u) & ~3u, &k->offset)) return 0;
    k->bytes = (size * width + 3u) & ~3u;
    claim(k->offset, k->bytes);

    k->delay.buffer = pool.b + k->offset;
    k->delay.size = size;
    k->delay.max = (uint32_t)k->n.size;
    k->delay.pos = 0;
    memset(k->delay.buffer, 0, k->bytes);
    if (had) {
        keep = old.size < size ? old.size : size;
        for (i = keep; i > 0; i--) dsp_delay_write(&k->delay, storage, dsp_delay_tap(&old, old_storage, i));
    }
    return 1;
}

static int spare(void) { return nodes == banks[0] ? 1 : 0; }

engine_node *engine_program(void) { return program; }
float *engine_tables(void) { return tables[spare()]; }
float *engine_input(void) { return input; }
float *engine_output(void) { return output; }
int engine_fault(void) { return fault; }
int engine_no_memory_id(int n) { return n >= 0 && n < no_memory_count ? no_memory[n] : 0; }

/* Swap in a new program. Blocks that are still there keep their state. */
int engine_load(int new_count)
{
    node *next = banks[spare()];
    const float *next_tables = tables[spare()];
    static int old_storage[ENGINE_MAX_NODES];
    int i, j;

    if (new_count < 0) new_count = 0;
    if (new_count > ENGINE_MAX_NODES) new_count = ENGINE_MAX_NODES;
    used_count = 0;
    no_memory_count = 0;

    for (i = 0; i < new_count; i++) {
        node *k = &next[i];
        memset(k, 0, sizeof *k);
        for (j = 0; j < count; j++) {
            if (nodes[j].n.id == program[i].id && nodes[j].n.type == program[i].type) { *k = nodes[j]; break; }
        }
        old_storage[i] = delay_storage(&k->n);
        if (program[i].type == NODE_NOISE && (j == count || k->n.extra != program[i].extra)) k->noise = dsp_noise_start((uint32_t)program[i].extra);
        k->n = program[i];
        k->n.in[0].value = dsp_flush(k->n.in[0].value);
        k->n.in[1].value = dsp_flush(k->n.in[1].value);
        if (k->bytes) claim(k->offset, k->bytes);
        k->curve.table = next_tables + k->n.extra;
        k->curve.size = k->n.size;
        k->curve.xmin = k->n.p[0];
        k->curve.xmax = k->n.p[1];
    }
    for (i = 0; i < new_count; i++) {
        if (next[i].n.type == NODE_DELAY && !fit_delay(&next[i], old_storage[i])) {
            no_memory[no_memory_count++] = next[i].n.id;
        }
    }
    nodes = next;
    count = new_count;
    scope_rows = scope_samples = 0;
    return no_memory_count;
}

void engine_reset(void)
{
    int i;
    for (i = 0; i < count; i++) {
        node *k = &nodes[i];
        k->out = k->prev = 0.0f;
        if (k->bytes) memset(k->delay.buffer, 0, k->bytes);
        memset(&k->over, 0, sizeof k->over);
        memset(&k->smooth, 0, sizeof k->smooth);
        memset(&k->ramp, 0, sizeof k->ramp);
        memset(&k->hold, 0, sizeof k->hold);
        k->noise = dsp_noise_start((uint32_t)k->n.extra);
    }
    fault = 0;
}

static inline float read_input(const node *k, int i)
{
    const int32_t s = k->n.in[i].source;
    return s == -1 ? k->n.in[i].value : s >= 0 ? nodes[s].out : nodes[-2 - s].prev;
}

/* Keep each node's lowest and highest output over every ENGINE_SCOPE_SAMPLES samples. */
static void watch(void)
{
    float *row = scope + scope_rows * count * 2;
    int i;
    if (scope_rows == ENGINE_SCOPE_ROWS) return; /* nobody is reading */
    for (i = 0; i < count; i++) {
        const float v = nodes[i].out;
        if (!scope_samples || v < row[2 * i]) row[2 * i] = v;
        if (!scope_samples || v > row[2 * i + 1]) row[2 * i + 1] = v;
    }
    if (++scope_samples == ENGINE_SCOPE_SAMPLES) { scope_samples = 0; scope_rows++; }
}

float *engine_scope(void) { return scope; }

/* The rows stay valid until the next engine_process. Starts a fresh row, so call it on a row boundary
 * (every 384 samples, say) to lose nothing. */
int engine_scope_rows(void)
{
    const int rows = scope_rows;
    scope_rows = scope_samples = 0;
    return rows;
}

void engine_process(int frames)
{
    int t, i;
    if (frames > ENGINE_MAX_FRAMES) frames = ENGINE_MAX_FRAMES;
    for (t = 0; t < frames; t++) {
        float y = 0.0f;
        if (fault) { output[t] = 0.0f; continue; }

        for (i = 0; i < count; i++) {
            node *k = &nodes[i];
            float v = 0.0f;
            switch (k->n.type) {
            case NODE_IN: v = dsp_flush(input[t]); break;
            case NODE_OUT: v = y = read_input(k, 0); break;
            case NODE_ADD: v = dsp_add(read_input(k, 0), read_input(k, 1)); break;
            case NODE_MULTIPLY: v = dsp_multiply(read_input(k, 0), read_input(k, 1)); break;
            case NODE_DELAY:
                if (k->bytes) {
                    const float time = read_input(k, 1);
                    v = dsp_delay_read(&k->delay, delay_storage(&k->n), delay_interp(&k->n),
                                       delay_in_ms(&k->n) ? dsp_ms_to_samples(time) : time);
                }
                break;
            case NODE_CURVE: v = dsp_curve_next(&k->curve, k->n.options & 3, 1 << (k->n.options >> 2), &k->over, read_input(k, 0)); break;
            case NODE_SMOOTH: v = dsp_smooth_next(&k->smooth, k->n.options, read_input(k, 0), read_input(k, 1)); break;
            case NODE_RAMP: v = dsp_ramp_next(&k->ramp, read_input(k, 0), read_input(k, 1)); break;
            case NODE_NOISE: v = dsp_noise_next(&k->noise); break;
            case NODE_COMPARE: v = dsp_compare(read_input(k, 0), read_input(k, 1)); break;
            case NODE_HOLD: v = dsp_hold_next(&k->hold, read_input(k, 0), read_input(k, 1)); break;
            case NODE_VALUE: v = dsp_flush(k->n.p[0]); break;
            default: break; /* NODE_SILENT */
            }
            if (!(v - v == 0.0f)) { fault = k->n.id; break; } /* true for NaN and infinity */
            k->out = v;
        }
        if (fault) { output[t] = 0.0f; continue; }

        /* Delays take their input last, so a loop through one adds no extra latency. */
        for (i = 0; i < count; i++) {
            node *k = &nodes[i];
            if (k->n.type == NODE_DELAY && k->bytes) dsp_delay_write(&k->delay, delay_storage(&k->n), read_input(k, 0));
        }
        for (i = 0; i < count; i++) nodes[i].prev = nodes[i].out;
        watch();
        output[t] = y;
    }
}

float engine_limit(int frames)
{
    const float ceiling = 0.891250938f; /* -1 dBFS */
    float peak = 0.0f;
    int t;
    if (frames > ENGINE_MAX_FRAMES) frames = ENGINE_MAX_FRAMES;
    for (t = 0; t < frames; t++) {
        const float a = output[t] < 0.0f ? -output[t] : output[t];
        if (a > peak) peak = a;
        if (output[t] > ceiling) output[t] = ceiling;
        else if (output[t] < -ceiling) output[t] = -ceiling;
    }
    return peak;
}
