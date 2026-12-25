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

/* ---- Curve ----------------------------------------------------------------
 * A table of size points spread evenly from xmin to xmax, read with linear
 * interpolation. */

enum { DSP_HOLD_ENDS, DSP_EXTEND, DSP_WRAP };

typedef struct {
    const float *table;
    int32_t size; /* at least 2 */
    float xmin, xmax;
} dsp_curve;

static inline float dsp_curve_read(const dsp_curve *c, int outside, float x)
{
    const float *t = c->table;
    const int32_t last = c->size - 1;
    const float scale = (float)last / (c->xmax - c->xmin);
    float pos = (x - c->xmin) * scale;
    int32_t i;

    if (x < c->xmin || x > c->xmax) {
        if (outside == DSP_HOLD_ENDS) return dsp_flush(x < c->xmin ? t[0] : t[last]);
        if (outside == DSP_EXTEND) { /* carry on along the end segments */
            return dsp_flush(x < c->xmin ? t[0] + (t[1] - t[0]) * scale * (x - c->xmin)
                                         : t[last] + (t[last] - t[last - 1]) * scale * (x - c->xmax));
        }
        {   /* repeat every xmax - xmin */
            const float turns = pos / (float)last;
            int32_t whole = 0;
            if (turns < 8388608.0f && turns > -8388608.0f) {
                whole = (int32_t)turns;
                if ((float)whole > turns) whole--;
                pos -= (float)whole * (float)last;
            } else pos = 0.0f;
        }
    }
    if (!(pos > 0.0f)) return dsp_flush(t[0]);
    if (pos >= (float)last) return dsp_flush(t[last]);
    i = (int32_t)pos;
    return dsp_flush(t[i] + (t[i + 1] - t[i]) * (pos - (float)i));
}

/* ---- Oversampling, for Curve ------------------------------------------------
 * Bending a wave makes overtones. Those above half the sample rate fold back
 * down as harsh, out of tune sounds. Running the curve 2 or 4 times as fast and
 * filtering the result keeps them out. The filters are pairs of all-pass chains
 * (elliptic half-band, 77 dB and 60 dB), flat to 19.5 kHz.
 * Start the state at all zeros. It delays the sound by a few samples. */

typedef struct { float x, y; } dsp_allpass;
typedef struct {
    dsp_allpass up2[6], up4[3], down4[3], down2[6];
} dsp_over;

static const float dsp_half6[6] = { 0.063968381f, 0.227341462f, 0.429655117f, 0.621937244f, 0.785891066f, 0.929044448f };
static const float dsp_half3[3] = { 0.108676926f, 0.384183535f, 0.760625270f };

/* Every other section, starting at first: one of the two chains. */
static inline float dsp_chain(dsp_allpass *s, const float *c, int first, int count, float x)
{
    int i;
    for (i = first; i < count; i += 2) {
        const float y = dsp_flush((x - s[i].y) * c[i] + s[i].x);
        s[i].x = x;
        s[i].y = y;
        x = y;
    }
    return x;
}

static inline float dsp_curve_twice(const dsp_curve *c, int outside, dsp_allpass *up, dsp_allpass *down, const float *k, int n, float x)
{
    const float a = dsp_curve_read(c, outside, dsp_chain(up, k, 0, n, x));
    const float b = dsp_curve_read(c, outside, dsp_chain(up, k, 1, n, x));
    return dsp_flush((dsp_chain(down, k, 0, n, b) + dsp_chain(down, k, 1, n, a)) * 0.5f);
}

/* times is 1, 2 or 4. */
static inline float dsp_curve_next(const dsp_curve *c, int outside, int times, dsp_over *o, float x)
{
    float a, b;
    if (times == 1) return dsp_curve_read(c, outside, x);
    if (times == 2) return dsp_curve_twice(c, outside, o->up2, o->down2, dsp_half6, 6, x);
    a = dsp_curve_twice(c, outside, o->up4, o->down4, dsp_half3, 3, dsp_chain(o->up2, dsp_half6, 0, 6, x));
    b = dsp_curve_twice(c, outside, o->up4, o->down4, dsp_half3, 3, dsp_chain(o->up2, dsp_half6, 1, 6, x));
    return dsp_flush((dsp_chain(o->down2, dsp_half6, 0, 6, b) + dsp_chain(o->down2, dsp_half6, 1, 6, a)) * 0.5f);
}

/* ---- Smooth ---------------------------------------------------------------
 * One-pole low-pass: y += c * (x - y). Start the state at all zeros. */

enum { DSP_HZ, DSP_MS, DSP_COEFF };

typedef struct {
    float y;
    float amount, c; /* c is only worked out again when the amount changes */
    int32_t unit, ready;
} dsp_smooth;

/* 1 - exp(-u) for u >= 0. Our own, so every platform gives the same bits. */
static inline float dsp_one_minus_exp(float u)
{
    int halvings = 0;
    float c;
    if (u > 32.0f) return 1.0f;
    while (u > 0.25f) { u *= 0.5f; halvings++; }
    c = u * (1.0f - u * (0.5f - u * (0.16666667f - u * (0.041666668f - u * (0.008333334f - u * 0.0013888889f)))));
    while (halvings-- > 0) c = c * (2.0f - c);
    return c;
}

static inline float dsp_smooth_coeff(int unit, float amount)
{
    if (unit == DSP_COEFF) return amount;
    if (unit == DSP_MS) return amount > 0.0f ? dsp_one_minus_exp(1.0f / dsp_ms_to_samples(amount)) : 1.0f;
    return amount > 0.0f ? dsp_one_minus_exp(amount * (6.2831855f / DSP_SAMPLE_RATE)) : 0.0f;
}

static inline float dsp_smooth_next(dsp_smooth *s, int unit, float x, float amount)
{
    if (!s->ready || amount != s->amount || unit != s->unit) {
        s->c = dsp_smooth_coeff(unit, amount);
        s->amount = amount;
        s->unit = unit;
        s->ready = 1;
    }
    s->y = s->c == 1.0f ? x : dsp_flush(s->y + s->c * (x - s->y)); /* 1 passes x through exactly */
    return s->y;
}

/* ---- Triggers -------------------------------------------------------------
 * Fires when a signal goes from <= 0 to > 0. last starts at 0. */

static inline int dsp_rising(float *last, float now)
{
    const int fired = *last <= 0.0f && now > 0.0f;
    *last = now;
    return fired;
}

/* ---- Ramp -----------------------------------------------------------------
 * The phase is a 32-bit fraction of a turn, so slow rates stay accurate: rates
 * come in steps of 48000 / 2^32 = 0.000011 Hz.
 * Start the state at all zeros. */

typedef struct {
    uint32_t phase, step;
    float rate, last_reset;
} dsp_ramp;

static inline float dsp_ramp_next(dsp_ramp *r, float rate, float reset)
{
    float y;
    if (rate != r->rate) {
        float turns = rate / DSP_SAMPLE_RATE;
        turns = turns < 8388608.0f && turns > -8388608.0f ? turns - (float)(int32_t)turns : 0.0f;
        r->step = (uint32_t)(int64_t)(turns * 4294967296.0f);
        r->rate = rate;
    }
    if (dsp_rising(&r->last_reset, reset)) r->phase = 0;
    y = (float)(r->phase >> 8) * (1.0f / 16777216.0f); /* 0 up to, but never, 1 */
    r->phase += r->step;
    return y;
}

/* ---- Noise ----------------------------------------------------------------
 * The same seed always gives the same noise. */

static inline uint32_t dsp_noise_start(uint32_t seed)
{
    seed ^= seed >> 16; seed *= 0x85ebca6bu;
    seed ^= seed >> 13; seed *= 0xc2b2ae35u;
    return seed ^ (seed >> 16);
}

static inline float dsp_noise_next(uint32_t *state)
{
    *state = *state * 1664525u + 1013904223u;
    return dsp_flush((float)((int32_t)(*state >> 8) - 8388608) * (1.0f / 8388608.0f));
}

/* ---- Compare and Hold ----------------------------------------------------- */

static inline float dsp_compare(float a, float b) { return a > b ? 1.0f : 0.0f; }

typedef struct { float held, last_trigger; } dsp_hold;

static inline float dsp_hold_next(dsp_hold *h, float x, float trigger)
{
    if (dsp_rising(&h->last_trigger, trigger)) h->held = x;
    return h->held;
}

#endif
