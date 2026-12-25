/* The DSP primitives. C99, no malloc, no platform code.
 * The preview engine and the exported pedal code both use this file.
 *
 * Every output passes through dsp_flush, so denormals are zero on any CPU.
 * Build with floating-point contraction and fast-math off. */
#ifndef DSP_PRIMITIVES_H
#define DSP_PRIMITIVES_H

#include <stdint.h>

#define DSP_SAMPLE_RATE 48000.0f

/* Denormals count as zero. NaN passes through so it can be detected. */
static inline float dsp_flush(float x)
{
    return (x < 1.17549435e-38f && x > -1.17549435e-38f) ? 0.0f : x;
}

static inline float dsp_add(float a, float b) { return dsp_flush(a + b); }
static inline float dsp_multiply(float a, float b) { return dsp_flush(a * b); }

/* ---- Delay ---------------------------------------------------------------
 * Each sample: read first, then write. A delay of 1 therefore returns the
 * previous input, and the input never affects the same sample's output. */

enum { DSP_INTERP_NONE, DSP_INTERP_LINEAR, DSP_INTERP_CUBIC };
enum { DSP_FLOAT32, DSP_INT16 };

/* Cubic reads one sample past the longest delay. */
#define DSP_DELAY_SIZE(max, interp) ((uint32_t)(max) + ((interp) == DSP_INTERP_CUBIC ? 1u : 0u))

typedef struct {
    void *buffer;  /* size elements of float or int16_t, starting at zero */
    uint32_t size; /* DSP_DELAY_SIZE(max, interp) */
    uint32_t max;  /* longest delay in samples */
    uint32_t pos;  /* where the next input goes */
} dsp_delay;

/* int16 storage clips at -1 and 1 and rounds to the nearest step of 1/32767. */
static inline int16_t dsp_to_int16(float x)
{
    if (x >= 1.0f) return 32767;
    if (x <= -1.0f) return -32767;
    if (x != x) return 0;
    x *= 32767.0f;
    return (int16_t)(x >= 0.0f ? x + 0.5f : x - 0.5f);
}

/* The input from `ago` samples back, 1..size. */
static inline float dsp_delay_tap(const dsp_delay *d, int storage, uint32_t ago)
{
    const uint32_t i = d->pos >= ago ? d->pos - ago : d->pos + d->size - ago;
    return storage == DSP_INT16 ? (float)((const int16_t *)d->buffer)[i] / 32767.0f
                                : ((const float *)d->buffer)[i];
}

/* time is in samples, held between the minimum (1, or 2 for cubic) and max. */
static inline float dsp_delay_read(const dsp_delay *d, int storage, int interp, float time)
{
    const float lo = interp == DSP_INTERP_CUBIC ? 2.0f : 1.0f;
    uint32_t i;
    float f, y;
    if (!(time > lo)) time = lo;
    i = d->max;
    f = 0.0f;
    if (time < (float)d->max && (uint32_t)time < d->max) {
        i = (uint32_t)time;
        f = time - (float)i;
    }
    if (interp == DSP_INTERP_NONE) {
        y = dsp_delay_tap(d, storage, f >= 0.5f ? i + 1u : i);
    } else if (f == 0.0f) {
        y = dsp_delay_tap(d, storage, i);
    } else if (interp == DSP_INTERP_LINEAR) {
        const float a = dsp_delay_tap(d, storage, i);
        const float b = dsp_delay_tap(d, storage, i + 1u);
        y = a + (b - a) * f;
    } else { /* cubic: 4-point Lagrange */
        const float a = dsp_delay_tap(d, storage, i - 1u);
        const float b = dsp_delay_tap(d, storage, i);
        const float c = dsp_delay_tap(d, storage, i + 1u);
        const float e = dsp_delay_tap(d, storage, i + 2u);
        const float p = f + 1.0f, q = f - 1.0f, r = f - 2.0f;
        y = a * (f * q * r / -6.0f) + b * (p * q * r / 2.0f)
          + c * (p * f * r / -2.0f) + e * (p * f * q / 6.0f);
    }
    return dsp_flush(y);
}

static inline void dsp_delay_write(dsp_delay *d, int storage, float x)
{
    if (storage == DSP_INT16) ((int16_t *)d->buffer)[d->pos] = dsp_to_int16(x);
    else ((float *)d->buffer)[d->pos] = x;
    if (++d->pos >= d->size) d->pos = 0;
}

static inline float dsp_ms_to_samples(float ms) { return ms * (DSP_SAMPLE_RATE / 1000.0f); }

#endif
