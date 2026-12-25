# DSP patcher

Read `SPEC.md` first. It is the owner's spec, word for word, and it wins over this file
except where "Answers" below settles something it left open.

- Build one stage at a time. Stop after each and wait to be told to continue.
- Make no taste decisions. If the spec and the answers don't cover one, ask.
- Never loosen a test to make it pass.

**Current stage: 1 (canvas, no sound).**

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

## Defaults stated to the owner, no objection
- One Out per patch. In, Pots and Toggles may be placed more than once and share a source.
- Every new Noise has seed 0.
- Pots have no smoothing and change on 128-sample blocks.
- One drag is one undo step. History survives closing the app. Pan and zoom are not undoable.

## Behaviour chosen while building
- Changing a unit switch leaves the number alone.
- Pot and toggle positions belong to the patch, not the block, so two Pot 1 blocks agree.
- Curve points are stored as 0 to 1 within the x and y range. The formula's relation to the
  y range is undecided: ask at Stage 3.

## Layout
- `src/model/` has no DOM code: block definitions, patch edits, loop marking, file format, history, decimals.
- `src/ui/` holds the canvas, gestures and inspector. `src/storage.ts` is IndexedDB autosave.
- `scripts/build-sw.mjs` writes the offline service worker after each build.
- All URLs are relative, so the site works from any subfolder.

## Commands
- `npm run dev`, `npm run build`, `npm run preview`
- `npm test` runs the unit tests. `npm run e2e` builds and drives the app in a browser with real multi-touch input.
