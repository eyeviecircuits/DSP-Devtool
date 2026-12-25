// Turns a patch into the flat program the C engine runs. Layout: engine_node in dsp/engine.h.
import { BLOCK_DEFS } from './blocks';
import type { Block } from './blocks';
import { MAX_TABLE, curveTable } from './curve';
import { IdBook, flatten } from './flatten';
import { blocksOf, cableInto, cablesOf, sameSample, totalDelayBytes } from './patch';
import type { Patch } from './patch';

export const MAX_NODES = 1024;
export const NODE_WORDS = 12;

const TYPES: Partial<Record<Block['type'], number>> = {
  in: 1, out: 2, delay: 3, add: 4, multiply: 5, curve: 6, smooth: 7, ramp: 8, noise: 9, compare: 10, hold: 11, pot: 12, toggle: 12,
};
const SILENT = 0;

export interface Program {
  nodes: ArrayBuffer;
  /** Block numbers in evaluation order. */
  ids: number[];
  tables: Float32Array<ArrayBuffer>;
  /** Curves whose tables didn't fit in the preview. */
  noMemory: number[];
  /** Which running block is heard at each block's output, by path. See flatten.ts. */
  heard: Map<string, number>;
  delayBytes: number;
}

/** Evaluation order: every block after the ones it needs in the same sample. */
export function evaluationOrder(p: Patch): Block[] {
  const needs = new Map<number, number[]>();
  for (const c of cablesOf(p)) {
    if (!c.loopDelay && sameSample(p, c)) needs.set(c.to, [...(needs.get(c.to) ?? []), c.from]);
  }
  const order: Block[] = [];
  const state = new Map<number, 'open' | 'done'>();
  for (const root of blocksOf(p)) {
    const stack = [root.id];
    while (stack.length) {
      const id = stack.at(-1)!;
      if (state.get(id) === 'done') { stack.pop(); continue; }
      if (!state.has(id)) {
        state.set(id, 'open');
        for (const from of needs.get(id) ?? []) {
          if (state.get(from) === 'open') throw new Error('loop without a marked cable');
          if (!state.has(from)) stack.push(from);
        }
      } else {
        state.set(id, 'done');
        order.push(p.blocks[id]!);
        stack.pop();
      }
    }
  }
  return order;
}

export const steady = new IdBook();

export function compilePatch(whole: Patch, book = steady): Program {
  const { patch: p, heard } = flatten(whole, book);
  const order = evaluationOrder(p);
  if (order.length > MAX_NODES) throw new Error(`The preview plays at most ${MAX_NODES} blocks.`);
  const index = new Map(order.map((b, i) => [b.id, i]));
  const nodes = new ArrayBuffer(order.length * NODE_WORDS * 4);
  const ints = new Int32Array(nodes);
  const floats = new Float32Array(nodes);
  const tables: Float32Array[] = [];
  const noMemory: number[] = [];
  let used = 0;

  order.forEach((b, i) => {
    const at = i * NODE_WORDS;
    const option = (key: string) => BLOCK_DEFS[b.type].switches.find((s) => s.key === key)!.options.indexOf(b.switches[key]!);
    ints[at] = b.id;
    ints[at + 1] = TYPES[b.type]!;
    BLOCK_DEFS[b.type].inputs.forEach(({ key }, k) => {
      const cable = cableInto(p, b.id, key);
      const from = cable ? index.get(cable.from)! : 0;
      ints[at + 4 + 2 * k] = !cable ? -1 : cable.loopDelay ? -2 - from : from;
      floats[at + 5 + 2 * k] = b.numbers[key]!;
    });
    switch (b.type) {
      case 'delay':
        ints[at + 2] = option('interp') | option('storage') << 2 | option('unit') << 3;
        ints[at + 3] = b.numbers.max!;
        break;
      case 'curve': {
        const size = b.numbers.size!;
        if (used + size > MAX_TABLE) { ints[at + 1] = SILENT; noMemory.push(b.id); break; }
        ints[at + 2] = option('outside') | option('quality') << 2;
        ints[at + 3] = size;
        floats[at + 8] = b.numbers.xmin!;
        floats[at + 9] = b.numbers.xmax!;
        ints[at + 10] = used;
        tables.push(curveTable(b));
        used += size;
        break;
      }
      case 'smooth': ints[at + 2] = option('unit'); break;
      case 'noise': ints[at + 10] = b.numbers.seed! | 0; break;
      case 'pot': floats[at + 8] = p.pots[Number(b.switches.index) - 1]!; break;
      case 'toggle': floats[at + 8] = p.toggles[Number(b.switches.index) - 1]!; break;
    }
  });

  const all = new Float32Array(used);
  let to = 0;
  for (const t of tables) { all.set(t, to); to += t.length; }
  return { nodes, ids: order.map((b) => b.id), tables: all, noMemory, heard, delayBytes: totalDelayBytes(p) };
}
