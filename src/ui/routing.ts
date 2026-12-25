// Right-angled cable paths.
//
// A path leaves the output's tail sideways and turns at each number in turn: go to x = r[0],
// then y = r[1], then x = r[2]... and finally to the input's tail. Side inputs are reached
// sideways, so they take an odd count; inputs from below are reached vertically and take an
// even one. The same list is what a hand-placed cable saves.
import { GRID, snap } from '../model/blocks';
import { cablesOf } from '../model/patch';
import type { Cable, Patch } from '../model/patch';
import { bodyBox, findPort, fullBox } from './geometry';
import type { Box, Point, Port } from './geometry';

export interface Route { turns: number[]; points: Point[] }

export const turnsFit = (turns: number[], below: boolean) => turns.length % 2 === (below ? 0 : 1);

/** Corner points from tail to tail. Segment i runs from point i to i + 1; even ones are horizontal. */
function corners(s: Point, e: Point, turns: number[]): Point[] {
  const out = [s];
  let { x, y } = s;
  turns.forEach((v, i) => { if (i % 2) y = v; else x = v; out.push({ x, y }); });
  out.push(turns.length % 2 ? { x, y: e.y } : { x: e.x, y }, e);
  return out;
}

const crosses = (a: Point, b: Point, k: Box, pad: number) =>
  Math.max(a.x, b.x) > k.x0 - pad && Math.min(a.x, b.x) < k.x1 + pad
  && Math.max(a.y, b.y) > k.y0 - pad && Math.min(a.y, b.y) < k.y1 + pad;

const THROUGH = 1e5; // cost of running through a symbol

interface Seg { a: Point; b: Point; from: number }

/** Length two segments share when lying on the same line. */
function shared(a: Point, b: Point, k: Seg): number {
  if (a.y === b.y && k.a.y === k.b.y && a.y === k.a.y) return Math.min(Math.max(a.x, b.x), Math.max(k.a.x, k.b.x)) - Math.max(Math.min(a.x, b.x), Math.min(k.a.x, k.b.x));
  if (a.x === b.x && k.a.x === k.b.x && a.x === k.a.x) return Math.min(Math.max(a.y, b.y), Math.max(k.a.y, k.b.y)) - Math.max(Math.min(a.y, b.y), Math.min(k.a.y, k.b.y));
  return 0;
}

function pickRoute(s: Port, e: Port, bodies: Box[], full: Box[], placed: Seg[]): number[] {
  const S = s.tail;
  const E = e.tail;
  const out = Math.sign(S.x - s.tip.x) * GRID;
  const into = Math.sign(E.x - e.tip.x) * GRID;
  const mid = snap((S.x + E.x) / 2);
  const down = (v: number) => Math.floor(v / GRID) * GRID;
  const up = (v: number) => Math.ceil(v / GRID) * GRID;
  // Levels just clear of the blocks in the way.
  const x0 = Math.min(S.x, E.x) - 3 * GRID;
  const x1 = Math.max(S.x, E.x) + 3 * GRID;
  const my = (S.y + E.y) / 2;
  const levels = [...new Set([S.y, E.y, E.y + GRID, snap(my),
    ...full.filter((k) => k.x1 > x0 && k.x0 < x1).flatMap((k) => [down(k.y0), down(k.y0) - GRID, up(k.y1), up(k.y1) + GRID])])]
    .sort((a, b) => Math.abs(a - my) - Math.abs(b - my)).slice(0, 24);
  const firsts = [S.x, S.x + out, S.x + 2 * out];

  const options: number[][] = [];
  if (e.below) {
    options.push([]);
    for (const x of [...firsts, mid]) for (const y of levels) options.push([x, y]);
  } else {
    for (const x of new Set([mid, ...firsts, E.x, E.x + into, E.x + 2 * into])) options.push([x]);
    for (const a of firsts) for (const y of levels) for (const b of [E.x, E.x + into, E.x + 2 * into]) options.push([a, y, b]);
  }

  let best = options[0]!;
  let bestCost = Infinity;
  let blocked = true;
  const search = (list: number[][], xa: number, xb: number) => {
    // Only what lies in the columns these paths use can matter.
    const inColumns = (k: Box) => k.x1 + 4 > xa && k.x0 - 4 < xb;
    const nearBodies = bodies.filter(inColumns);
    const nearFull = full.filter(inColumns);
    const nearPlaced = placed.filter((k) => Math.max(k.a.x, k.b.x) >= xa && Math.min(k.a.x, k.b.x) <= xb);
    const ranked = list.map((turns) => {
      const pts = corners(S, E, turns);
      let length = 0;
      let bends = 0;
      let last = 'h'; // the output leaves sideways
      for (let i = 0; i + 1 < pts.length; i++) {
        const len = Math.abs(pts[i]!.x - pts[i + 1]!.x) + Math.abs(pts[i]!.y - pts[i + 1]!.y);
        if (!len) continue;
        const way = pts[i]!.y === pts[i + 1]!.y ? 'h' : 'v';
        length += len;
        if (way !== last) bends++;
        last = way;
      }
      if ((last === 'v') !== e.below) bends++;
      // Sharing a run with the same signal can win back at most 0.6 of the length.
      return { turns, pts, cost: length + 30 * bends, least: 0.4 * length + 30 * bends };
    }).sort((a, b) => a.cost - b.cost);
    for (const o of ranked) {
      if (o.least >= bestCost) continue;
      let { cost } = o;
      let through = false;
      for (let i = 0; i + 1 < o.pts.length; i++) {
        const a = o.pts[i]!;
        const b = o.pts[i + 1]!;
        if (a.x === b.x && a.y === b.y) continue;
        for (const k of nearBodies) if (crosses(a, b, k, 4)) { cost += THROUGH; through = true; }
        for (const k of nearFull) if (crosses(a, b, k, -4)) cost += 60;
        for (const k of nearPlaced) {
          const n = shared(a, b, k);
          if (n > 0) cost += k.from === s.block ? -0.6 * n : 300 + n;
        }
      }
      if (cost < bestCost) { best = o.turns; bestCost = cost; blocked = through; }
    }
  };
  search(options, x0, x1);
  if (blocked) {
    // Boxed in: allow one more detour, using the gaps between columns of blocks.
    const mx = (S.x + E.x) / 2;
    const columns = [...new Set(full.flatMap((k) => [down(k.x0), down(k.x0) - GRID, up(k.x1), up(k.x1) + GRID]))]
      .sort((a, b) => Math.abs(a - mx) - Math.abs(b - mx)).slice(0, 16);
    const wider: number[][] = [];
    for (const a of firsts) for (const y of levels) for (const x of columns) {
      if (e.below) wider.push([a, y, x, E.y], [a, y, x, E.y + GRID]);
      else for (const y2 of [E.y - GRID, E.y + GRID, E.y - 3 * GRID, E.y + 3 * GRID]) wider.push([a, y, x, y2, E.x + into]);
    }
    for (const x of columns) for (const y of e.below ? levels : []) wider.push([x, y]);
    search(wider, Math.min(x0, ...columns), Math.max(x1, ...columns));
  }
  return best;
}

/** Straight-through corners and zero-length steps removed. */
function tidy(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const a = out.at(-1);
    if (a && a.x === p.x && a.y === p.y) continue;
    const b = out.at(-2);
    if (a && b && ((a.x === b.x && a.x === p.x) || (a.y === b.y && a.y === p.y))) out.pop();
    out.push(p);
  }
  return out;
}

/** Routes for every cable. With `moved`, only cables that block touches are routed again. */
export function routeAll(p: Patch, before?: Map<number, Route>, moved?: number): Map<number, Route> {
  const blocks = Object.values(p.blocks);
  const bodies = blocks.map(bodyBox);
  const full = blocks.map((b) => fullBox(p, b));
  const placed: Seg[] = [];
  const routes = new Map<number, Route>();
  const todo: Cable[] = [];
  const keep = (c: Cable, r: Route) => {
    routes.set(c.id, r);
    for (let i = 0; i + 1 < r.points.length; i++) placed.push({ a: r.points[i]!, b: r.points[i + 1]!, from: c.from });
  };
  for (const c of cablesOf(p)) {
    const s = findPort(p.blocks[c.from]!, null);
    const e = findPort(p.blocks[c.to]!, c.input);
    const old = before?.get(c.id);
    if (c.route && turnsFit(c.route, e.below)) keep(c, finish(s, e, c.route));
    else if (old && moved !== undefined && c.from !== moved && c.to !== moved) keep(c, old);
    else todo.push(c);
  }
  for (const c of todo) {
    const s = findPort(p.blocks[c.from]!, null);
    const e = findPort(p.blocks[c.to]!, c.input);
    keep(c, finish(s, e, pickRoute(s, e, bodies, full, placed)));
  }
  return routes;
}

const finish = (s: Port, e: Port, turns: number[]): Route =>
  ({ turns, points: tidy([s.tip, ...corners(s.tail, e.tail, turns), e.tip]) });

/** A finger on a cable: which segment of its corner list, and how far away. */
export function nearestSegment(p: Patch, c: Cable, r: Route, at: Point): { segment: number; distance: number } {
  const pts = corners(findPort(p.blocks[c.from]!, null).tail, findPort(p.blocks[c.to]!, c.input).tail, r.turns);
  let segment = 0;
  let distance = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const x = Math.min(Math.max(at.x, Math.min(a.x, b.x)), Math.max(a.x, b.x));
    const y = Math.min(Math.max(at.y, Math.min(a.y, b.y)), Math.max(a.y, b.y));
    const d = Math.hypot(at.x - x, at.y - y);
    if (d < distance) { segment = i; distance = d; }
  }
  return { segment, distance };
}

/** Move one segment to a new line. The two end segments are tied to their ports, so those grow a step. */
export function moveSegment(p: Patch, c: Cable, turns: number[], segment: number, to: Point): number[] {
  const v = snap(segment % 2 ? to.x : to.y);
  const s = findPort(p.blocks[c.from]!, null).tail;
  const e = findPort(p.blocks[c.to]!, c.input);
  let next: number[];
  if (segment === 0) next = [s.x, v, ...turns];
  else if (segment === turns.length + 1) next = [...turns, v, e.below ? e.tail.y : e.tail.x];
  else next = turns.map((t, i) => (i === segment - 1 ? v : t));
  // Two turns at the same place cancel out.
  for (let i = 0; i + 2 < next.length;) {
    if (next[i] === next[i + 2]) next.splice(i + 1, 2); else i++;
  }
  return next;
}

/** Where cables from one output part ways. */
export interface Branches {
  dots: Point[];
  /** How far along each cable runs together with an earlier one, so a shared stretch is drawn once. */
  together: Map<number, number>;
}

export function findBranches(p: Patch, routes: Map<number, Route>): Branches {
  const earlier = new Map<number, Point[][]>();
  const dots = new Map<string, Point>();
  const together = new Map<number, number>();
  for (const c of cablesOf(p)) {
    const path = routes.get(c.id)?.points;
    if (!path) continue;
    const others = earlier.get(c.from) ?? [];
    earlier.set(c.from, [...others, path]);
    let most = 0;
    for (const o of others) {
      const { at, length, parted } = sharedStart(o, path);
      if (parted) dots.set(`${at.x},${at.y}`, at);
      most = Math.max(most, length);
    }
    together.set(c.id, most);
  }
  return { dots: [...dots.values()], together };
}

function sharedStart(a: Point[], b: Point[]): { at: Point; length: number; parted: boolean } {
  let at = a[0]!;
  let length = 0;
  let i = 1;
  let j = 1;
  while (i < a.length && j < b.length) {
    const p = a[i]!;
    const q = b[j]!;
    const way = (t: Point) => [Math.sign(t.x - at.x), Math.sign(t.y - at.y)].join();
    if (way(p) !== way(q)) return { at, length, parted: true };
    const dp = Math.abs(p.x - at.x) + Math.abs(p.y - at.y);
    const dq = Math.abs(q.x - at.x) + Math.abs(q.y - at.y);
    at = dp <= dq ? p : q;
    length += Math.min(dp, dq);
    if (dp <= dq) i++;
    if (dq <= dp) j++;
  }
  return { at, length, parted: false };
}
