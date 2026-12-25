# DSP patcher

Read `SPEC.md` first. It is the owner's spec, word for word, and it wins over this file
except where "Answers" below settles something it left open.

- Build one stage at a time. Stop after each and wait to be told to continue.
- Taste decisions belong to the owner. If the spec and the answers don't cover one, ask. The exception
  is the inside of the effects in `src/model/effects.ts`, which the owner asked for as starting points.
- Never loosen a test to make it pass.

**Current stage: 4 (groups, snapshots, mutate), plus ready-made effects.**

"Paint with sound" in the spec is not literal. It means less time in the weeds of DSP and more in an
artistic mindset: creation and experimentation. A tool for drawing control strokes was built on the
literal reading and removed at the owner's request; don't bring it back.

## Answers (settled by the owner)
- New Delay: time 1, samples, no interpolation, float32, maximum 48,000 samples (187.5 KB).
- Over 512 KB of delay: warn clearly, keep the preview playing.
- Delay "cubic" is Lagrange. "None" rounds a fractional time to the nearest sample.
- Smooth "ms" is the time to cover 63% of a step. A new Smooth is 0 ms, exactly no smoothing.
- Curve points: a visible straight/smooth switch, starting on straight. A new Curve has
  1,024 table entries and extends past its range.
- A marked loop cable loses its mark once it is no longer in a loop. The next cable to
  close a loop gets the mark.
- Numbers: keypad, plus dragging a digit up and down to change that decimal place.
- Limiter (preview only): -1 dBFS ceiling, signal untouched below it.
- Curve formulas give their true value. The y range only sets what the graph shows; for drawn and
  point shapes it is the edges of the drawing area.
- Smooth-joined curve points never overshoot the points on either side.
- Waveforms use one scale on every cable: 1.0 is always the same height.
- The spec's "never effects" rule is relaxed: the app ships standard effects as big blocks, openable down to
  the textbook schematic and fully editable, and the owner can add their own. The app opens to this view.
- Stage 4's decisions, mutate's amount included, were left to Claude. What was chosen is below.
- Ask decisions as individual question boxes, each with a suggested answer.
- Look: DSP textbook schematic. Symbols, right-angled cables, arrowheads, branch dots, and a small
  z^-1 on a cable that carries a loop's delay. Math symbols in italic serif, everything else monospace.
  Every value still shows beside its symbol.
- A Flip button turns a block to face left. Drawing only.
- Numbers and switches sit in a bottom bar, with the keypad above it.
- Unconnected inputs are short arrows with a name and value.
- Cables route themselves; dragging a segment places it by hand and the patch remembers.
- Blocks snap to the grid. Colours follow the iPad's light or dark setting.
- Live waveforms (Stage 3): blue, drawn over the black cable line.
- Dropping a block on a cable puts it in series.
- The WAV is remembered on the device and never stored in patch files.

## Defaults stated to the owner, no objection
- One Out per patch. In, Pots and Toggles may be placed more than once and share a source.
- Every new Noise has seed 0.
- Pots have no smoothing and change on 128-sample blocks.
- One drag is one undo step. History survives closing the app. Pan and zoom are not undoable.

## Behaviour chosen while building
- Changing a unit switch leaves the number alone.
- Pot and toggle positions belong to the patch, not the block, so two Pot 1 blocks agree.
- Curve points and drawings are stored as 0 to 1 within the x and y range. Drawings keep the table's
  resolution, up to 4096 values.
- A formula with no finite value somewhere in the x range is refused, with the place named.
- Smooth: an amount of 0 or less means no smoothing in ms and frozen in Hz. Raw coefficients are not limited.
- Ramp keeps its phase as a 32-bit fraction, so rates come in steps of 0.000011 Hz.
- Waveforms: 1 ms per canvas unit, lowest and highest value of each ms, moving from output to input.
  Drawn as rectangles because stroked lines were several times slower.
- The limiter is a plain ceiling with no release time, which is what keeps everything below it untouched.
- Curve's oversampling switch (1x, 2x, 4x) uses half-band all-pass filters and makes the sound a few samples late.
- int16 storage rounds to steps of 1/32767, with no dither.
- A fault freezes the engine until Reset, which clears all state. Opening a file also clears it.
- Changing a delay's maximum or storage keeps what it holds.

- A block dropped on a cable turns to face the way the cable runs. A block already wired at its first
  input or its output only moves.
- File version 6 added oversampling on Curve, and an effect's face and tint. Version 5 added sliders and switching groups off. Version 4 added groups. Version 3 added drawn and formula curves. In version 2, x and y became a symbol's centre, plus `flip` and an optional cable `route`. Version 1 is
  upgraded on open, autosaved undo history included.

- An effect is a group. Each one placed or duplicated has contents of its own. (Patches saved earlier may
  hold copies that share contents; "Make separate" splits them.) A group has one output. Its inputs are
  Input blocks inside it, shown outside as a cable input or as a slider.
- Sliders always run 0 to 1, so pots, lfo, follow and random can turn any of them. A Curve inside the
  effect turns that into real units. The first input that isn't a slider carries the sound.
- Switching a group off passes its main input straight through; its insides keep running.
- Tapping an effect adds it before Out. Dropping one on another swaps it, matching sliders by name.
- Patches carry their groups; the library of the owner's own blocks is on the device.
- A loop outside a group is marked only if the group passes sound through within one sample.
- Snapshots: any number, kept on the device, not in patch files. Returning to one is undoable.
- Mutate at amount a (0 to 1): each number has chance a of being multiplied by 16^(a*r), r evenly spread
  from -1 to 1, with a chance a/8 of flipping sign; a number at 0 moves by up to a. a/2 of the cables have
  one end moved. Each curve has chance a of bending by up to a/2 of its height. At least one of each kind
  switched on. Sliders move by up to a instead, and the "effects" switch (off at first) swaps blocks for
  others. Pots, unit switches and memory sizes are never touched. Out always keeps a cable.
- The play strip shows whenever nothing is selected. One finger on empty canvas draws a selection box.

## Layout
- `src/model/groups.ts` edits groups, `flatten.ts` removes them before running, `mutate.ts` makes random changes.
- `src/model/effects.ts` describes the standard effects, using the tools in `workshop.ts`, which also lays out
  their schematics. `tests/unit/effects.test.ts` holds them to measurements: loudness, stray tones, tuning,
  decay, compression. The owner wants them at the level of a great plugin, so extend those when adding one.
- `src/ui/faces.ts` and `faces.worker.ts`: the picture on each effect is measured by running it, so it stays
  true after edits. `readout` turns sliders into real units through the Curve inside, whose `title` is its unit.
- `src/store.ts`: inside a group, `patch` and `base` are its contents; `whole` is the complete patch.
- `src/ui/deck.ts` is the play strip.
- `dsp/primitives.h` holds each primitive once, for preview and export. `dsp/engine.c` runs a compiled patch.
- `src/model/curve.ts` parses formulas and builds curve tables. `src/ui/curve-editor.ts` edits them.
- `src/model/compile.ts` turns a patch into the engine's program. Its layout must match `engine_node` in `dsp/engine.h`.
- `public/worklet.js` is the audio thread. `src/audio/` is the page's side. `public/engine.wasm` is built, not committed.
- `src/model/` has no DOM code: block definitions, patch edits, loop marking, file format, history, decimals.
- `src/ui/geometry.ts` places ports and text, `symbols.ts` draws the blocks, `routing.ts` finds cable paths,
  `canvas.ts` handles gestures and `inspector.ts` is the bottom bar. `src/storage.ts` is IndexedDB autosave.
- `scripts/build-sw.mjs` writes the offline service worker after each build.
- All URLs are relative, so the site works from any subfolder.

## Commands
- `npm run engine` compiles the C. It needs Emscripten 7.0.5 (`emcc`) on the PATH, and so do the build and tests.
- `npm run dev`, `npm run build`, `npm run preview`
- `npm test` runs the unit tests, including native C against WebAssembly against a reference in `tests/unit/engines.ts`. Add `-- --silent=false --reporter=verbose` to see the largest difference. `npm run e2e` builds and drives the app in a browser with real multi-touch input.
