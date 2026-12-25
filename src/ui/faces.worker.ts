// Works out what an effect does by running it: the picture on each block is measured, not drawn
// from a formula, so it stays true after you change what is inside.
export type Kind = 'shape' | 'response' | 'echo';
export interface Ask { key: string; kind: Kind; nodes: ArrayBuffer; tables: Float32Array<ArrayBuffer> }
export interface Answer { key: string; points: Float32Array<ArrayBuffer> }

export const POINTS = 120;
let engine: { run: (x: Float32Array) => Float32Array; load: (a: Ask) => void } | null = null;

function start(wasm: ArrayBuffer) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const c = new WebAssembly.Instance(new WebAssembly.Module(wasm), {}).exports as any;
  c._initialize?.();
  const memory = c.memory.buffer as ArrayBuffer;
  const input = new Float32Array(memory, c.engine_input(), 128);
  const output = new Float32Array(memory, c.engine_output(), 128);
  engine = {
    load({ nodes, tables }) {
      c.engine_load(0); // forget the last one
      new Uint8Array(memory, c.engine_program(), nodes.byteLength).set(new Uint8Array(nodes));
      new Float32Array(memory, c.engine_tables(), tables.length).set(tables);
      c.engine_load(nodes.byteLength / 48);
      c.engine_reset();
    },
    run(x) {
      const y = new Float32Array(x.length);
      for (let i = 0; i < x.length; i += 128) {
        const part = x.subarray(i, i + 128);
        input.set(part);
        c.engine_process(part.length);
        y.set(output.subarray(0, part.length), i);
      }
      return y;
    },
  };
}

/** Two turns of a guitar-sized low note, scaled to fill the picture. */
function shape(): Float32Array<ArrayBuffer> {
  const turn = 440;
  const y = engine!.run(Float32Array.from({ length: turn * 60 }, (_, i) => 0.22 * Math.sin(2 * Math.PI * i / turn))).subarray(turn * 58);
  const top = y.reduce((m, v) => Math.max(m, Math.abs(v)), 1e-4);
  return Float32Array.from({ length: POINTS }, (_, i) => y[Math.floor(i / (POINTS - 1) * (y.length - 1))]! / top);
}

/** Loudness from 40 Hz to 16 kHz, in dB. */
function response(): Float32Array<ArrayBuffer> {
  engine!.run(new Float32Array(9600)); // let the sliders settle
  const x = new Float32Array(6144);
  x[0] = 0.02;
  const y = engine!.run(x);
  return Float32Array.from({ length: POINTS }, (_, i) => {
    const w = 2 * Math.PI * 40 * 400 ** (i / (POINTS - 1)) / 48000;
    const turn = 2 * Math.cos(w);
    let [a, b] = [0, 0];
    for (let k = 0; k < y.length; k++) { const c = y[k]! + turn * a - b; b = a; a = c; }
    return 10 * Math.log10(Math.max(1e-9, a * a + b * b - turn * a * b) / 0.0004);
  });
}

/** What one short pick leaves behind over three seconds, in dB below the pick. */
function echo(): Float32Array<ArrayBuffer> {
  engine!.run(new Float32Array(24000));
  const x = new Float32Array(144000);
  for (let i = 0; i < 960; i++) x[i] = 0.4 * Math.sin(2 * Math.PI * i / 100) * Math.sin(Math.PI * i / 960);
  const y = engine!.run(x);
  const each = y.length / POINTS;
  return Float32Array.from({ length: POINTS }, (_, i) => {
    let top = 1e-6;
    for (let k = Math.floor(i * each); k < (i + 1) * each; k++) top = Math.max(top, Math.abs(y[k]!));
    return 20 * Math.log10(top / 0.4);
  });
}

onmessage = ({ data }: MessageEvent<{ wasm: ArrayBuffer } | Ask>) => {
  if ('wasm' in data) { start(data.wasm); return; }
  if (!engine) return;
  engine.load(data);
  const points = { shape, response, echo }[data.kind]();
  const answer: Answer = { key: data.key, points };
  (postMessage as (m: Answer, t: Transferable[]) => void)(answer, [points.buffer]);
};
