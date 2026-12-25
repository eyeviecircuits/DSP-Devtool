#!/bin/sh
# Compiles the C engine to public/engine.wasm with Emscripten.
set -e
cd "$(dirname "$0")/.."
emcc dsp/engine.c -std=c99 -O2 -ffp-contract=off -fno-fast-math -Wall -Wextra -Wpedantic -Werror \
  --no-entry -sSTANDALONE_WASM=1 -sINITIAL_MEMORY=80MB -sALLOW_MEMORY_GROWTH=0 -sSTACK_SIZE=65536 \
  -sEXPORTED_FUNCTIONS=_engine_program,_engine_tables,_engine_scope,_engine_scope_rows,_engine_load,_engine_no_memory_id,_engine_input,_engine_output,_engine_process,_engine_fault,_engine_reset,_engine_limit \
  -o public/engine.wasm
ls -l public/engine.wasm | awk '{print "engine.wasm", $5, "bytes"}'
