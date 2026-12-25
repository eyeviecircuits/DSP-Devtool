/* Runs a list of programs through the native engine.
 * stdin, repeated: int32 frames, node count, table entries; nodes; table; then that many input floats.
 * stdout: for each, the output floats, then int32 fault. */
#include "../../dsp/engine.h"
#include <stdio.h>

int main(void)
{
    int32_t head[3], fault;
    while (fread(head, sizeof head, 1, stdin) == 1) {
        int left = head[0];
        if (fread(engine_program(), sizeof(engine_node), (size_t)head[1], stdin) != (size_t)head[1]) return 1;
        if (fread(engine_tables(), 4, (size_t)head[2], stdin) != (size_t)head[2]) return 1;
        engine_load(head[1]);
        while (left > 0) {
            const int n = left < ENGINE_MAX_FRAMES ? left : ENGINE_MAX_FRAMES;
            if (fread(engine_input(), 4, (size_t)n, stdin) != (size_t)n) return 1;
            engine_process(n);
            fwrite(engine_output(), 4, (size_t)n, stdout);
            left -= n;
        }
        fault = engine_fault();
        fwrite(&fault, 4, 1, stdout);
    }
    return 0;
}
