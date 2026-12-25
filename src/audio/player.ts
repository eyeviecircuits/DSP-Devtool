// The page's side of the preview: starts audio and sends patches to the engine.
import { SAMPLE_RATE } from '../model/blocks';
import { compilePatch } from '../model/compile';
import type { Patch } from '../model/patch';

/** Rows of waveform history kept per block: 1 ms each. */
export const SCOPE_ROWS = 2048;

export class Player {
  /** Lowest and highest output per row, by block number. */
  scope = new Map<number, Float32Array>();
  /** Where the next row goes, the same for every block. */
  scopeHead = 0;
  onScope: () => void = () => {};
  private programs = new Map<number, number[]>(); // serial to block numbers
  private serial = 0;
  private tooBig: number[] = [];
  playing = false;
  /** Block that produced NaN or infinity; 0 if none. */
  fault = 0;
  /** Which running block is heard at each block's output, by path. */
  heard = new Map<string, number>();
  /** Loudest sample while limiting; 0 when the limiter is idle. */
  peak = 0;
  noMemory: number[] = [];
  onChange: () => void = () => {};
  node: AudioWorkletNode | null = null;
  private ctx: AudioContext | null = null;
  private loading: Promise<void> | null = null;
  private wav: Float32Array | null = null;
  private patch: Patch | null = null;
  private sent = '';

  constructor(private version: string) {}

  /** Call directly from a tap: Safari only starts audio then. */
  async play() {
    if (!this.ctx) {
      // Without this the iPad's silent mode would mute the app.
      const session = (navigator as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = 'playback';
      this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
      this.ctx.onstatechange = () => this.stateChanged();
    }
    const ctx = this.ctx;
    this.playing = true;
    this.onChange();
    const resumed = ctx.resume();
    try {
      this.loading ??= this.load(ctx);
      await Promise.all([resumed, this.loading]);
    } catch (e) {
      this.loading = null;
      this.playing = false;
      this.onChange();
      throw e;
    }
    this.sendPatch();
  }

  async pause() {
    this.playing = false;
    this.peak = 0;
    this.onChange();
    await this.ctx?.suspend();
  }

  private async load(ctx: AudioContext) {
    if (ctx.sampleRate !== SAMPLE_RATE) throw new Error(`audio runs at ${ctx.sampleRate} Hz here, not 48000`);
    const [wasm] = await Promise.all([
      fetch(`./engine.wasm?v=${this.version}`).then((r) => { if (!r.ok) throw new Error('engine missing'); return r.arrayBuffer(); }),
      ctx.audioWorklet.addModule(`./worklet.js?v=${this.version}`),
    ]);
    const node = new AudioWorkletNode(ctx, 'patch-player', { numberOfInputs: 0, outputChannelCount: [1], processorOptions: { wasm } });
    node.port.onmessage = ({ data }: MessageEvent<{ fault?: number; peak?: number; noMemory?: number[]; scope?: Float32Array; serial?: number }>) => {
      if (data.scope) { this.addScope(data.scope, data.serial!); return; }
      if (data.fault !== undefined) this.fault = data.fault;
      if (data.peak !== undefined) this.peak = this.playing ? data.peak : 0;
      if (data.noMemory) this.noMemory = [...data.noMemory, ...this.tooBig];
      this.onChange();
    };
    node.onprocessorerror = () => { this.playing = false; this.onChange(); };
    node.connect(ctx.destination);
    this.node = node;
    if (this.wav) node.port.postMessage({ wav: this.wav });
    this.sent = '';
    this.sendPatch();
  }

  /** iPadOS stops audio for calls and when locked. Show that, and pick up again when possible. */
  private stateChanged() {
    if (this.playing && this.ctx?.state !== 'running' && !document.hidden) void this.ctx?.resume().catch(() => {});
    this.onChange();
  }
  returned() { if (this.playing && this.ctx?.state !== 'running') void this.ctx?.resume().catch(() => {}); }

  setPatch(p: Patch) {
    this.patch = p;
    if (this.playing) this.sendPatch();
  }

  setWav(samples: Float32Array) {
    this.wav = samples;
    this.node?.port.postMessage({ wav: samples });
  }

  /** Clear everything the blocks remember, including a fault. */
  reset() {
    this.fault = 0;
    this.node?.port.postMessage({ reset: true });
    this.onChange();
  }

  private sendPatch() {
    if (!this.node || !this.patch) return;
    const { nodes, tables, ids, noMemory, heard } = compilePatch(this.patch);
    this.heard = heard;
    // Moving a block changes nothing here.
    const key = `${new Uint32Array(nodes).join()} ${tableKey(this.patch)}`;
    if (key === this.sent) return;
    this.sent = key;
    this.tooBig = noMemory;
    this.programs.set(++this.serial, ids);
    this.node.port.postMessage({ program: nodes, tables, serial: this.serial }, [nodes, tables.buffer]);
  }

  private addScope(rows: Float32Array, serial: number) {
    const ids = this.programs.get(serial);
    if (!ids) return;
    for (const old of this.programs.keys()) if (old < serial) this.programs.delete(old);
    for (const id of this.scope.keys()) if (!ids.includes(id)) this.scope.delete(id);
    const count = rows.length / 2 / ids.length;
    ids.forEach((id, n) => {
      let ring = this.scope.get(id);
      if (!ring) this.scope.set(id, ring = new Float32Array(SCOPE_ROWS * 2));
      for (let r = 0; r < count; r++) {
        const to = ((this.scopeHead + r) % SCOPE_ROWS) * 2;
        const from = (r * ids.length + n) * 2;
        ring[to] = rows[from]!;
        ring[to + 1] = rows[from + 1]!;
      }
    });
    this.scopeHead = (this.scopeHead + count) % SCOPE_ROWS;
    this.onScope();
  }
}

const shapeIds = new WeakMap<object, number>();
let shapeCount = 0;
/** Changes whenever any curve's table would. Shapes are never edited in place, so identity is enough. */
function tableKey(p: Patch): string {
  return [p.blocks, ...Object.values(p.groups).map((g) => g.blocks)].flatMap((b) => Object.values(b)).filter((b) => b.shape).map((b) => {
    if (!shapeIds.has(b.shape!)) shapeIds.set(b.shape!, ++shapeCount);
    return `${shapeIds.get(b.shape!)} ${b.numbers.ymin} ${b.numbers.ymax} ${b.switches.join}`;
  }).join();
}
