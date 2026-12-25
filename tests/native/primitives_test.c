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
    if (!failures) puts("primitives ok");
    return failures != 0;
}
