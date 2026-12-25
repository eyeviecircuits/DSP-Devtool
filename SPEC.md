Build a touch-first web app for my iPad: a visual DSP patcher where I connect primitive blocks and hear the result instantly. The goal is to paint with sound, not get lost in code. It's just for me. The patches will end up on my STM32H743 guitar pedal as C.

First, reply with a short plan and any questions about things this spec leaves open. Wait for my answer. Then save this whole message as SPEC.md, add a CLAUDE.md that points to it, build Stage 1 only, and stop.

## The most important rule
Make as few creative decisions for me as possible. This app ships DSP fundamentals, never effects.
- No presets, example patches, effect names or "musical" ranges.
- No hidden clamps, smoothing or colouring. Real limits, like buffer length, are shown on the block.
- Any technical choice that affects the sound is a visible switch on the block.
- If something needs a taste decision this spec doesn't cover, stop and ask me. Make ordinary engineering decisions yourself.

## Blocks
Signals are 32-bit floats, one per sample. Audio and control are the same thing: any output can go to any input. An output can feed many inputs. Each input takes one cable, and a new cable replaces the old one. An unconnected input uses a number I set on the block, with no range limit.

1. Delay: inputs signal, time. Switches: time unit (samples/ms), interpolation (none/linear/cubic), storage (float32/int16), maximum length. Minimum time is 1 sample for none and linear, 2 for cubic. int16 storage clips at -1 and 1; show that on the block.
2. Add: a + b
3. Multiply: a * b
4. Curve: maps input to output through a shape I draw freehand, set with points, or type as a formula such as abs(x) or sin(2*pi*x). Editable x and y range. Outside the range: hold, extend or wrap. Stored as a table with a visible size setting, read with linear interpolation.
5. Smooth: one-pole low-pass. Inputs signal, amount. Unit switch: Hz, ms or raw coefficient.
6. Ramp: 0 to 1 at a rate in Hz, may be negative. Has a reset input.
7. Noise: uniform -1 to 1, new value every sample, visible seed.
8. Compare: 1 if a > b, otherwise 0
9. Hold: captures its input on a trigger and keeps it.

Resets and triggers fire when a signal goes from <= 0 to > 0.

Also: In, Out, Pot 1-8 (0 to 1) and Toggle 1-4 (three positions: -1, 0, 1). These match my pedal's hardware.

Neutral starting values: a new block should do nothing audible of its own. Add: b = 0. Multiply: b = 1. Curve: y = x. Delay: minimum time. Smooth: no smoothing. Ramp: rate 0. Everything else: 0. Show every value on the block.

Changing a number takes effect immediately, even if it clicks. If I want it smooth, I'll add a Smooth block.

## Feedback
Loops are allowed anywhere. A Delay's signal input only affects later samples, so a loop through it adds no extra latency. In any other loop, the cable that closed the loop carries a one-sample delay. Mark that cable visibly and save it in the patch.

## Engine
- Write each primitive once in portable C99: no malloc, no platform code. Preview and export both use this source.
- Preview: a C graph engine compiled ahead of time to WebAssembly, running in an AudioWorklet at 48 kHz, sample by sample. The app never compiles code on the iPad.
- Rewiring must not stop playback or reset the state of unaffected blocks.
- Source is a WAV I import, looped, mixed to mono. No live input.
- A limiter protects my ears in the preview only. Show when it is working. Never export it.
- If a signal becomes NaN or infinite, mute, show me which block, and let me reset.
- Treat denormals as zero in both preview and export.
- If Emscripten can't be downloaded, use clang's wasm32 target.

## Interface
- iPad Safari first, installable to the Home Screen, works offline. It must also work on a laptop.
- Finger and Apple Pencil: nothing may depend on hover or right-click. Touch targets at least 44 pt. Drag to connect, pinch to zoom, two fingers to pan.
- Start audio from a tap, as Safari requires.
- Look: a mix of clean technical and raw. Plain grid, thin lines, monospace text, live waveforms on cables, no decoration.
- Deep undo and redo covering every change.
- Autosave locally. Also save and open patches as versioned JSON through the Files app.
- Show the delay memory used, labelled "of 512 KB, shared". Don't show a CPU percentage unless it comes from a real measurement on the pedal.

## Groups, snapshots, mutate
- Groups: select blocks, name them and save them as my own reusable block. I can open and edit them, and nest them. Each copy keeps its own state. Flatten groups before running or exporting. The library starts empty.
- Snapshots: one tap to keep the current patch, one tap to return to it.
- Mutate: random changes to numbers, cables and curves, each with its own on/off switch, plus one amount control. It has no idea of what sounds good. Always undoable. Before building it, show me exactly how "amount" will work and let me approve it.

## Hardware and C export
Target: STM32H743VGT6, Cortex-M7, single-precision math. My firmware runs 48 kHz mono in 128-sample blocks. The 512 KB is AXI SRAM, shared with the rest of my firmware.

Export one readable .c and .h file: C99, float32, static memory, no HAL.
- patch_init()
- patch_process(const float *in, float *out, int n)
- patch_set_pot(int index, float value)
- patch_set_toggle(int index, int position)

Curve tables go in flash as const. Provide a macro for choosing the memory section of the delay buffers. Comment the code so I can match each part to a block.

Don't generate CubeMX, HAL, clock or DMA code. At Stage 5, ask me for my audio loop, pot code and linker script before writing any glue code.

## Tests
- Unit tests for every primitive.
- Compile the preview engine and the exported C natively, with fast-math and floating-point contraction off. Run the same input through both, for hand-made and randomly generated patches including feedback. Outputs must be identical.
- Check the WebAssembly build against the native engine and report the largest difference.
- Never loosen a test to make it pass. Tell me instead.

## Hosting
A static site on GitHub Pages, tested, built and deployed by GitHub Actions from the main branch. It must work from a repo subfolder. Tell me exactly which settings to change in GitHub.

## Stages
Stop after each one. Give me a short list of things to try on my iPad, and say what you couldn't test yourself.
1. Canvas: place, move and delete blocks, draw cables, edit numbers, undo, save and open. All blocks shown, no sound. Deployed.
2. Sound: WAV loop, In, Out, Delay, Add, Multiply, feedback, limiter.
3. The other six primitives, pots, toggles and live waveforms.
4. Groups, snapshots and mutate.
5. C export and the matching tests.

Stage 1 is done when, on my iPad:
- I can build a 20-block patch with a feedback loop using only touch.
- Dragging and zooming stay smooth with 50 blocks.
- I can undo all the way back to an empty canvas.
- I can save, close the app, reopen it and get the same patch.
- It opens from the Home Screen with Wi-Fi off.

Don't start the next stage until I say so.
