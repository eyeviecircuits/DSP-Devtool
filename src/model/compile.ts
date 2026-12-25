// Turns a patch into the flat program the C engine runs. Layout: engine_node in dsp/engine.h.
import type { Block } from './blocks';
import { blocksOf, cableInto, cablesOf, sameSample } from './patch';
import type { Patch } from './patch';

export const MAX_NODES = 1024;
export const NODE_WORDS = 8;

const NODE_TYPES: Partial<Record<Block['type'], number>> = { in: 1, out: 2, delay: 3, add: 4, multiply: 5 };
const INPUTS: Partial<Record<Block['type'], string[]>> = {
  out: ['signal'], delay: ['signal', 'time'], add: ['a', 'b'], multiply: ['a', 'b'],
};
const INTERP = ['none', 'linear', 'cubic'];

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

export function compilePatch(p: Patch): ArrayBuffer {
  const order = evaluationOrder(p);
  if (order.length > MAX_NODES) throw new Error(`The preview plays at most ${MAX_NODES} blocks.`);
  const index = new Map(order.map((b, i) => [b.id, i]));
  const buffer = new ArrayBuffer(order.length * NODE_WORDS * 4);
  const ints = new Int32Array(buffer);
  const floats = new Float32Array(buffer);
  order.forEach((b, i) => {
    const at = i * NODE_WORDS;
    ints[at] = b.id;
    ints[at + 1] = NODE_TYPES[b.type] ?? 0;
    if (b.type === 'delay') {
      ints[at + 2] = INTERP.indexOf(b.switches.interp!)
        | (b.switches.storage === 'int16' ? 4 : 0) | (b.switches.unit === 'ms' ? 8 : 0);
      ints[at + 3] = b.numbers.max!;
    }
    const inputs = INPUTS[b.type] ?? [];
    for (let k = 0; k < 2; k++) {
      const key = inputs[k];
      const cable = key ? cableInto(p, b.id, key) : undefined;
      const from = cable ? index.get(cable.from)! : 0;
      ints[at + 4 + 2 * k] = !cable ? -1 : cable.loopDelay ? -2 - from : from;
      floats[at + 5 + 2 * k] = key ? b.numbers[key]! : 0;
    }
  });
  return buffer;
}
