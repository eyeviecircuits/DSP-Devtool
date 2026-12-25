/* The preview's graph engine: runs a compiled patch sample by sample.
 * Compiled to WebAssembly for the app, and natively for the tests. */
#ifndef ENGINE_H
#define ENGINE_H

#include <stdint.h>

#define ENGINE_MAX_NODES 1024
#define ENGINE_MAX_FRAMES 128
#define ENGINE_NODE_WORDS 12
#define ENGINE_MAX_TABLE 1048576 /* curve table entries, all curves together */
#define ENGINE_SCOPE_SAMPLES 48 /* samples behind each waveform row */
#define ENGINE_SCOPE_ROWS 64

/* One node of a program, in evaluation order. src/model/compile.ts writes this. */
typedef struct {
    int32_t id;       /* the block's number; state follows it from program to program */
    int32_t type;     /* NODE_... */
    int32_t options;  /* delay: interpolation | storage << 2 | (time in ms) << 3; curve: outside | oversampling (0, 1, 2 for 1x, 2x, 4x) << 2; smooth: unit */
    int32_t size;     /* delay: maximum length in samples; curve: table size */
    struct {
        int32_t source; /* -1: value; n: output of node n; -2 - n: its previous output */
        float value;
    } in[2];
    float p[2];       /* curve: xmin, xmax; value: the value */
    int32_t extra;    /* curve: where its table starts; noise: seed */
    int32_t unused;
} engine_node;

enum { NODE_SILENT, NODE_IN, NODE_OUT, NODE_DELAY, NODE_ADD, NODE_MULTIPLY,
       NODE_CURVE, NODE_SMOOTH, NODE_RAMP, NODE_NOISE, NODE_COMPARE, NODE_HOLD, NODE_VALUE };

engine_node *engine_program(void);     /* write up to ENGINE_MAX_NODES here... */
float *engine_tables(void);            /* ...and up to ENGINE_MAX_TABLE curve table entries here... */
int engine_load(int count);            /* ...then load; returns how many delays got no memory */
int engine_no_memory_id(int n);        /* the id of the nth of those */
float *engine_input(void);             /* ENGINE_MAX_FRAMES samples */
float *engine_output(void);
void engine_process(int frames);       /* input to output, no limiter */
int engine_fault(void);                /* id of the block that made NaN or infinity, or 0 */
void engine_reset(void);               /* clear all state and any fault */
int engine_scope_rows(void);           /* preview only: waveform rows since the last call. Each row holds */
float *engine_scope(void);             /* the lowest and highest output of every node, in program order */
float engine_limit(int frames);        /* preview only: hold output within -1 dBFS; returns the peak */

#endif
