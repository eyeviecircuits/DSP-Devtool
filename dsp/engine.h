/* The preview's graph engine: runs a compiled patch sample by sample.
 * Compiled to WebAssembly for the app, and natively for the tests. */
#ifndef ENGINE_H
#define ENGINE_H

#include <stdint.h>

#define ENGINE_MAX_NODES 1024
#define ENGINE_MAX_FRAMES 128
#define ENGINE_NODE_WORDS 8

/* One node of a program, in evaluation order. src/model/compile.ts writes this. */
typedef struct {
    int32_t id;       /* the block's number; state follows it from program to program */
    int32_t type;     /* NODE_... */
    int32_t options;  /* delay: interpolation | storage << 2 | (time in ms) << 3 */
    int32_t max;      /* delay: maximum length in samples */
    struct {
        int32_t source; /* -1: value; n: output of node n; -2 - n: its previous output */
        float value;
    } in[2];
} engine_node;

enum { NODE_SILENT, NODE_IN, NODE_OUT, NODE_DELAY, NODE_ADD, NODE_MULTIPLY };

engine_node *engine_program(void);     /* write up to ENGINE_MAX_NODES here... */
int engine_load(int count);            /* ...then load; returns how many delays got no memory */
int engine_no_memory_id(int n);        /* the id of the nth of those */
float *engine_input(void);             /* ENGINE_MAX_FRAMES samples */
float *engine_output(void);
void engine_process(int frames);       /* input to output, no limiter */
int engine_fault(void);                /* id of the block that made NaN or infinity, or 0 */
void engine_reset(void);               /* clear all state and any fault */
float engine_limit(int frames);        /* preview only: hold output within -1 dBFS; returns the peak */

#endif
