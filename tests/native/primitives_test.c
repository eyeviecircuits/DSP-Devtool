/* Unit tests for dsp/primitives.h, run natively. */
#include "../../dsp/primitives.h"
#include <math.h>
#include <stdio.h>
#include <string.h>

static int failures;
#define CHECK(c) do { if (!(c)) { printf("line %d: %s\n", __LINE__, #c); failures++; } } while (0)
#define CHECK_EQ(a, b) do { const float x_ = (a), y_ = (b); if (!(x_ == y_)) { printf("line %d: %s = %.9g, want %.9g\n", __LINE__, #a, (double)x_, (double)y_); failures++; } } while (0)

static float mem[64];
static dsp_delay make(int max, int interp)
{
    dsp_delay d;
    memset(mem, 0, sizeof mem);
    d.buffer = mem; d.max = (uint32_t)max; d.size = DSP_DELAY_SIZE(max, interp); d.pos = 0;
    return d;
}
/* Feed 1, 2, 3 ... so the value `ago` samples back is n + 1 - ago. */
static void count_up(dsp_delay *d, int storage, int n, float scale)
{
    int i;
    for (i = 1; i <= n; i++) dsp_delay_write(d, storage, (float)i * scale);
}

int main(void)
{
    dsp_delay d;
    int i;

    /* Add, Multiply, denormals */
    CHECK_EQ(dsp_add(0.25f, -1.0f), -0.75f);
    CHECK_EQ(dsp_multiply(3.0f, -0.5f), -1.5f);
    CHECK_EQ(dsp_multiply(1e-20f, 1e-20f), 0.0f);
    CHECK_EQ(dsp_add(1e-39f, 0.0f), 0.0f);
    CHECK_EQ(dsp_flush(1.17549435e-38f), 1.17549435e-38f);
    CHECK(isnan(dsp_flush(NAN)));
    CHECK(isinf(dsp_multiply(3e38f, 10.0f)));

    /* Delay, no interpolation: rounds to nearest, held to 1..max */
    d = make(10, DSP_INTERP_NONE);
    count_up(&d, DSP_FLOAT32, 25, 1.0f);
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_NONE, 1.0f), 25.0f);
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_NONE, 3.49f), 23.0f);
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_NONE, 3.5f), 22.0f);
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_NONE, 10.0f), 16.0f);
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_NONE, 9.7f), 16.0f);
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_NONE, 1e30f), 16.0f);
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_NONE, -5.0f), 25.0f);
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_NONE, 0.0f), 25.0f);

    /* Linear */
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_LINEAR, 2.25f), 23.75f);
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_LINEAR, 9.5f), 16.5f);
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_LINEAR, 0.5f), 25.0f);

    /* Cubic: held to 2..max, and exact on a cubic polynomial, which Hermite is not */
    d = make(10, DSP_INTERP_CUBIC);
    count_up(&d, DSP_FLOAT32, 25, 1.0f);
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_CUBIC, 1.0f), 24.0f);
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_CUBIC, 10.0f), 16.0f);
    CHECK(fabsf(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_CUBIC, 9.5f) - 16.5f) < 1e-5f);
    for (i = 1; i <= 25; i++) { const float t = (float)(25 - i); dsp_delay_write(&d, DSP_FLOAT32, t * t * t); }
    for (i = 0; i <= 28; i++) {
        const float time = 2.0f + (float)i * 0.25f, t = time - 1.0f;
        CHECK(fabsf(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_CUBIC, time) - t * t * t) < 2e-4f);
    }
    /* Smallest cubic delay stays inside its memory. */
    d = make(2, DSP_INTERP_CUBIC);
    count_up(&d, DSP_FLOAT32, 7, 1.0f);
    CHECK_EQ(dsp_delay_read(&d, DSP_FLOAT32, DSP_INTERP_CUBIC, 99.0f), 6.0f);

    /* int16 clips at -1 and 1, rounds to nearest */
    CHECK(dsp_to_int16(1.5f) == 32767 && dsp_to_int16(-1.5f) == -32767 && dsp_to_int16(INFINITY) == 32767);
    CHECK(dsp_to_int16(NAN) == 0 && dsp_to_int16(0.4f / 32767.0f) == 0 && dsp_to_int16(-0.6f / 32767.0f) == -1);
    for (i = -32767; i <= 32767; i++) if (dsp_to_int16((float)i / 32767.0f) != i) { CHECK(!"int16 round trip"); break; }
    d = make(4, DSP_INTERP_NONE);
    dsp_delay_write(&d, DSP_INT16, 2.0f);
    CHECK_EQ(dsp_delay_read(&d, DSP_INT16, DSP_INTERP_NONE, 1.0f), 1.0f);

    CHECK_EQ(dsp_ms_to_samples(10.0f), 480.0f);

    { /* Curve: y = x table over -1..1 */
        static const float t[5] = { -1.0f, -0.5f, 0.0f, 0.5f, 1.0f }, bend[3] = { 0.0f, 1.0f, 0.5f };
        const dsp_curve id = { t, 5, -1.0f, 1.0f }, b = { bend, 3, 0.0f, 4.0f };
        CHECK_EQ(dsp_curve_read(&id, DSP_EXTEND, 0.25f), 0.25f);
        CHECK_EQ(dsp_curve_read(&id, DSP_EXTEND, 7.0f), 7.0f);
        CHECK_EQ(dsp_curve_read(&id, DSP_EXTEND, -7.0f), -7.0f);
        CHECK_EQ(dsp_curve_read(&id, DSP_HOLD_ENDS, 7.0f), 1.0f);
        CHECK_EQ(dsp_curve_read(&id, DSP_HOLD_ENDS, -7.0f), -1.0f);
        CHECK_EQ(dsp_curve_read(&id, DSP_WRAP, 1.5f), -0.5f);
        CHECK_EQ(dsp_curve_read(&id, DSP_WRAP, -1.5f), 0.5f);
        CHECK_EQ(dsp_curve_read(&id, DSP_WRAP, 6.25f), 0.25f);
        CHECK_EQ(dsp_curve_read(&id, DSP_WRAP, 1e30f), -1.0f);
        CHECK_EQ(dsp_curve_read(&b, DSP_HOLD_ENDS, 1.0f), 0.5f);
        CHECK_EQ(dsp_curve_read(&b, DSP_HOLD_ENDS, 2.0f), 1.0f);
        CHECK_EQ(dsp_curve_read(&b, DSP_HOLD_ENDS, 4.0f), 0.5f);
        CHECK_EQ(dsp_curve_read(&b, DSP_EXTEND, 6.0f), 0.0f);
        CHECK_EQ(dsp_curve_read(&b, DSP_EXTEND, -2.0f), -1.0f);
    }
    { /* Oversampling: how much folds back when a loud 7 kHz tone is clipped hard */
        static float hard[4097];
        static const int rates[3] = { 1, 2, 4 };
        double folded[3], kept[3];
        int r;
        for (i = 0; i < 4097; i++) { const float x = (float)(i - 2048) / 2048.0f * 8.0f; hard[i] = x > 1.0f ? 1.0f : x < -1.0f ? -1.0f : x; }
        for (r = 0; r < 3; r++) {
            const dsp_curve c = { hard, 4097, -8.0f, 8.0f };
            dsp_over o = { 0 };
            double re = 0.0, im = 0.0, all = 0.0, re3 = 0.0, im3 = 0.0;
            const double w = 2.0 * 3.14159265358979 * 7000.0 / 48000.0;
            for (i = -4800; i < 48000; i++) {
                const double y = (double)dsp_curve_next(&c, DSP_HOLD_ENDS, rates[r], &o, (float)(4.0 * sin(w * i)));
                if (i < 0) continue;
                re += y * cos(w * i); im += y * sin(w * i);
                re3 += y * cos(3.0 * w * i); im3 += y * sin(3.0 * w * i);
                all += y * y;
            }
            kept[r] = 2.0 * (re * re + im * im) / 48000.0 / 48000.0;
            /* 21 kHz is a true overtone; everything else that isn't 7 kHz folded back. */
            folded[r] = all / 48000.0 - kept[r] - 2.0 * (re3 * re3 + im3 * im3) / 48000.0 / 48000.0;
            printf("%dx: folded tones %.1f dB below the note\n", rates[r], -10.0 * log10(folded[r] / kept[r]));
        }
        CHECK(folded[1] < folded[0] / 30.0 && folded[2] < folded[1] / 10.0);
        CHECK(fabs(10.0 * log10(kept[2] / kept[0])) < 0.5);
    }
    { /* Smooth */
        dsp_smooth s = { 0 };
        double worst = 0.0;
        float y = 0.0f;
        for (i = 0; i < 4000; i++) { /* our 1 - exp(-u) against the real one, u from 1e-7 to 40 */
            const float u = (float)(1e-7 * pow(4e8, i / 3999.0));
            const double want = -expm1(-(double)u), e = fabs(dsp_one_minus_exp(u) - want) / want;
            if (e > worst) worst = e;
        }
        printf("1 - exp(-u): worst relative error %.2g\n", worst);
        CHECK(worst < 1e-6);
        CHECK_EQ(dsp_smooth_next(&s, DSP_MS, 0.1234567f, 0.0f), 0.1234567f); /* exactly no smoothing */
        CHECK_EQ(dsp_smooth_next(&s, DSP_COEFF, 0.7f, 1.0f), 0.7f);
        CHECK_EQ(dsp_smooth_next(&s, DSP_COEFF, 5.0f, 0.0f), 0.7f);
        CHECK_EQ(dsp_smooth_next(&s, DSP_HZ, 5.0f, 0.0f), 0.7f);
        CHECK_EQ(dsp_smooth_next(&s, DSP_COEFF, 1.7f, 0.5f), 1.2f);
        memset(&s, 0, sizeof s);
        for (i = 0; i < 480; i++) y = dsp_smooth_next(&s, DSP_MS, 1.0f, 10.0f); /* 10 ms covers 63.2% */
        CHECK(fabsf(y - 0.63212056f) < 1e-4f);
        memset(&s, 0, sizeof s);
        for (i = 0; i < 48000; i++) y = dsp_smooth_next(&s, DSP_HZ, 1.0f, 0.1f); /* slow rates stay accurate */
        CHECK(fabsf(y - (float)(1.0 - exp(-2.0 * 3.14159265358979 * 0.1))) < 1e-3f);
    }
    { /* Ramp */
        dsp_ramp r = { 0 };
        float y = 0.0f, top = 0.0f;
        CHECK_EQ(dsp_ramp_next(&r, 0.0f, 0.0f), 0.0f);
        CHECK_EQ(dsp_ramp_next(&r, 12000.0f, 0.0f), 0.0f);
        CHECK_EQ(dsp_ramp_next(&r, 12000.0f, 0.0f), 0.25f);
        CHECK_EQ(dsp_ramp_next(&r, 12000.0f, 1.0f), 0.0f);  /* reset */
        CHECK_EQ(dsp_ramp_next(&r, 12000.0f, 1.0f), 0.25f); /* still high: no new reset */
        CHECK_EQ(dsp_ramp_next(&r, -12000.0f, 0.0f), 0.5f);
        CHECK_EQ(dsp_ramp_next(&r, -12000.0f, 0.0f), 0.25f);
        CHECK_EQ(dsp_ramp_next(&r, -12000.0f, 0.0f), 0.0f);
        CHECK_EQ(dsp_ramp_next(&r, -12000.0f, 0.0f), 0.75f);
        memset(&r, 0, sizeof r);
        for (i = 0; i <= 4800000; i++) { y = dsp_ramp_next(&r, 0.007f, 0.0f); if (y > top) top = y; } /* 100 s */
        /* Rates come in steps of 48000 / 2^32 Hz, so 100 s can be off by 100 of those. */
        CHECK(fabsf(y - 0.7f) < 100.0f * 48000.0f / 4294967296.0f && top < 1.0f);
        memset(&r, 0, sizeof r);
        for (i = 0; i < 100; i++) { y = dsp_ramp_next(&r, 1e30f, 0.0f); CHECK(y >= 0.0f && y < 1.0f); }
    }
    { /* Noise: even, repeatable, different for each seed */
        uint32_t a = dsp_noise_start(0), b = dsp_noise_start(0), c = dsp_noise_start(1);
        double sum = 0.0, squares = 0.0, against = 0.0, next = 0.0;
        float lo = 1.0f, hi = -1.0f, last = 0.0f;
        for (i = 0; i < 1000000; i++) {
            const float x = dsp_noise_next(&a), z = dsp_noise_next(&c);
            if (x != dsp_noise_next(&b)) { CHECK(!"same seed, same noise"); break; }
            sum += x; squares += x * x; against += x * z; next += x * last; last = x;
            if (x < lo) lo = x;
            if (x > hi) hi = x;
        }
        CHECK(lo >= -1.0f && lo < -0.9999f && hi < 1.0f && hi > 0.9999f);
        CHECK(fabs(sum / 1e6) < 3e-3 && fabs(squares / 1e6 - 1.0 / 3.0) < 3e-3);
        CHECK(fabs(against / 1e6) < 3e-3 && fabs(next / 1e6) < 3e-3);
    }
    { /* Compare, triggers, Hold */
        dsp_hold h = { 0 };
        float last = 0.0f;
        CHECK_EQ(dsp_compare(1.0f, 0.5f), 1.0f);
        CHECK_EQ(dsp_compare(0.5f, 0.5f), 0.0f);
        CHECK(!dsp_rising(&last, -1.0f) && !dsp_rising(&last, 0.0f) && dsp_rising(&last, 0.001f) && !dsp_rising(&last, 5.0f));
        CHECK(!dsp_rising(&last, 0.0f) && dsp_rising(&last, 1.0f));
        CHECK_EQ(dsp_hold_next(&h, 3.0f, 0.0f), 0.0f);
        CHECK_EQ(dsp_hold_next(&h, 4.0f, 1.0f), 4.0f);
        CHECK_EQ(dsp_hold_next(&h, 5.0f, 1.0f), 4.0f);
        CHECK_EQ(dsp_hold_next(&h, 6.0f, -1.0f), 4.0f);
        CHECK_EQ(dsp_hold_next(&h, 7.0f, 0.5f), 7.0f);
    }
    if (!failures) puts("primitives ok");
    return failures != 0;
}
