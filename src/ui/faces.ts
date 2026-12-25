// Asks the worker for each effect's picture, one at a time and only the latest.
import { mainInput, newBlock } from '../model/blocks';
import type { Block } from '../model/blocks';
import { compilePatch } from '../model/compile';
import { curveFunction } from '../model/curve';
import { IdBook } from '../model/flatten';
import type { Group, Patch } from '../model/patch';
import type { Answer, Ask, Kind } from './faces.worker';

const KINDS: string[] = ['shape', 'response', 'echo'];

export class Faces {
  onReady: () => void = () => {};
  private worker: Worker | null = null;
  private done = new Map<string, Float32Array>(); // by block and settings
  private last = new Map<string, Float32Array>(); // by block, shown until the new one arrives
  private waiting = new Map<string, () => Ask>();
  private busy = '';
  private stamps = new WeakMap<Group, number>();
  private count = 0;

  constructor(version: string) {
    fetch(`./engine.wasm?v=${version}`).then((r) => r.arrayBuffer()).then((wasm) => {
      this.worker = new Worker(new URL('./faces.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }: MessageEvent<Answer>) => {
        this.done.set(data.key, data.points);
        if (this.done.size > 200) this.done.delete(this.done.keys().next().value!);
        this.busy = '';
        this.next();
        this.onReady();
      };
      this.worker.postMessage({ wasm }, [wasm]);
      this.next();
    }).catch(() => { /* the blocks show their live sound instead */ });
  }

  /** The picture of a group block, or null while there is none. `where` tells copies apart. */
  of(p: Patch, b: Block, where: string): { kind: Kind; points: Float32Array } | null {
    const g = p.groups[b.group!];
    if (!g?.face || !KINDS.includes(g.face)) return null;
    if (!this.stamps.has(g)) this.stamps.set(g, ++this.count);
    const key = `${this.stamps.get(g)} ${Object.values(b.numbers).join()}`;
    const kind = g.face as Kind;
    const ready = this.done.get(key);
    if (ready) { this.last.set(where, ready); this.waiting.delete(where); return { kind, points: ready }; }
    if (this.busy !== key) { this.waiting.set(where, () => this.ask(p, b, kind, key)); this.next(); }
    const old = this.last.get(where);
    return old ? { kind, points: old } : null;
  }

  private ask(p: Patch, b: Block, kind: Kind, key: string): Ask {
    // The block alone, between an In and an Out.
    const main = mainInput(b);
    const alone: Patch = {
      ...p, blocks: { 1: newBlock(1, 'in', 0, 0), 2: { ...b, id: 2, off: false }, 3: newBlock(3, 'out', 0, 0) },
      cables: Object.fromEntries([
        ...(main ? [{ id: 1, from: 1, to: 2, input: main, loopDelay: false }] : []),
        { id: 2, from: 2, to: 3, input: 'signal', loopDelay: false },
      ].map((c) => [c.id, c])),
    };
    const { nodes, tables } = compilePatch(alone, new IdBook());
    return { key, kind, nodes, tables };
  }

  private next() {
    if (this.busy || !this.worker) return;
    const first = this.waiting.entries().next();
    if (first.done) return;
    const [where, make] = first.value;
    this.waiting.delete(where);
    const a = make();
    this.busy = a.key;
    this.worker.postMessage(a, [a.nodes, a.tables.buffer]);
  }
}

/** A slider's value the way a player would say it: "380 ms", "2.4 kHz", "+7". */
export function readout(g: Group | undefined, key: string, v: number): string {
  const plain = String(Math.round(v * 100));
  if (!g) return plain;
  const pin = Number(key.slice(1));
  const cable = Object.values(g.cables).find((c) => c.from === pin && g.blocks[c.to]?.type === 'curve' && g.blocks[c.to]!.title);
  const curve = cable && g.blocks[cable.to]!;
  if (!curve) return plain;
  const { xmin, xmax } = curve.numbers as { xmin: number; xmax: number };
  const x = curveFunction(curve)((Math.min(xmax, Math.max(xmin, v)) - xmin) / (xmax - xmin));
  const short = (n: number) => (Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1).replace(/\.0$/, '') : n.toFixed(2).replace(/0$/, ''));
  switch (curve.title) {
    case 'Hz': return x >= 1000 ? `${short(x / 1000)} kHz` : `${short(x)} Hz`;
    case 'ms': return x >= 1000 ? `${short(x / 1000)} s` : `${short(x)} ms`;
    case '%': return `${Math.round(x * 100)}%`;
    case 'dB': { const d = 20 * Math.log10(x); return `${d > 0.05 ? '+' : ''}${Math.abs(d) < 0.05 ? '0' : d.toFixed(1)} dB`; }
    case 'st': return `${x > 0 ? '+' : ''}${Number(x.toFixed(2))}`;
    case 'x': return `${short(x)}x`;
    default: return plain;
  }
}
