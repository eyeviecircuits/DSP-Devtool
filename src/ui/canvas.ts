// Draws the patch and turns touches into edits.
import { GRID, newBlock, snap } from '../model/blocks';
import type { Block, BlockType } from '../model/blocks';
import {
  addBlock, blockName, blocksOf, cableInto, cablesOf, connect, flipBlock, insertInto, moveBlock, removeCable, seriesInput, setNumber, setRoute, switchGroup,
} from '../model/patch';
import type { Cable, Patch } from '../model/patch';
import type { Store } from '../store';
import { bodyBox, findPort, fullBox, patchBox, portsOf, slidersOf } from './geometry';
import type { Box, Point, Port } from './geometry';
import { findBranches, moveSegment, nearestSegment, routeAll } from './routing';
import type { Branches, Route } from './routing';
import type { Live } from './symbols';
import { MONO, arrow, drawExtras, drawPiece, drawSymbol, math } from './symbols';

const TOUCH = 22; // half of a 44 pt target
const SLOP = 8; // movement before a press becomes a drag
const SNAP = 44; // how close a dragged cable end must be to a port
const ZOOM_MIN = 0.1;
const ZOOM_MAX = 4;
const WAVE = 14; // height of a signal at 1.0, in canvas units
const WAVE_MAX = 22; // louder signals are cut off here on screen, one grid step
const ONTO = 16; // how close a block's centre must be to a cable to join it, in canvas units

export interface View { x: number; y: number; z: number }
export type Selection = { kind: 'block'; id: number; edit?: string } | { kind: 'blocks'; ids: number[] } | { kind: 'cable'; id: number } | null;

type Hit = { kind: 'port'; port: Port } | { kind: 'block'; id: number } | { kind: 'slider'; id: number; key: string; box: Box } | { kind: 'switch'; id: number } | { kind: 'cable'; id: number; segment: number; distance: number } | { kind: 'none' };

/** Something the palette can place: a plain block, or a copy of a saved group. */
export interface Stamp { sample: Block; live?: Live; swap?: (p: Patch, old: number) => { patch: Patch; id: number }; add: (p: Patch, x: number, y: number) => { patch: Patch; id: number } }
export const stampOf = (type: BlockType): Stamp => ({ sample: newBlock(0, type, 0, 0), add: (p, x, y) => addBlock(p, type, x, y) });

/** A cable that a dragged block would join, and which way that part of it runs. */
type Splice = { cable: number; left: boolean };

type Gesture =
  | { kind: 'idle' }
  | { kind: 'press'; id: number; at: Point; hit: Hit }
  | { kind: 'move'; id: number; at: Point; block: Block; others: Block[] }
  | { kind: 'slider'; id: number; block: number; key: string; box: Box }
  | { kind: 'box'; id: number; from: Point; to: Point }
  | { kind: 'segment'; id: number; cable: number; turns: number[]; segment: number }
  | { kind: 'cable'; id: number; to: Point; source: Port; base: Patch; target: Port | null }
  | { kind: 'pinch'; a: number; b: number; mid: Point; dist: number; view: View }
  | { kind: 'spent' }; // wait for every finger to lift

export class PatchCanvas {
  view: View = { x: 0, y: 0, z: 1 };
  selection: Selection = null;
  /** Last draw time in ms, read by the performance test. */
  drawMs = 0;
  /** Trouble the engine reported, by block id. */
  alerts = new Map<number, string>();
  /** A group was tapped again: look inside. */
  onOpen: (id: number) => void = () => {};
  private glow = new Map<number, number>(); // blocks lit up after a change, and when
  onSelect: (s: Selection) => void = () => {};
  onViewChange: () => void = () => {};
  /** Screen area not covered by panels. */
  clearArea: () => Box = () => ({ x0: 0, y0: 0, x1: innerWidth, y1: innerHeight });

  private ctx: CanvasRenderingContext2D;
  private pointers = new Map<number, Point & { type: string }>();
  private gesture: Gesture = { kind: 'idle' };
  private armed: Port | null = null; // tapped port waiting for its partner
  private ghost: { stamp: Stamp; at: Point } | null = null;
  private splice: Splice | null = null;
  private swap: number | null = null; // a group the dragged one would take the place of
  private routes = new Map<number, Route>();
  private routed = '';
  private branches: Branches = { dots: [], together: new Map() };
  /** Recent output of a block as [low, high] rows of 1 ms, and where the next row goes. */
  scope: (id: number) => Float32Array | undefined = () => undefined;
  scopeHead: () => number = () => 0;
  /** A big block's picture, colour and slider texts. */
  dress: (p: Patch, b: Block) => Live = () => ({});
  private queued = false;
  colors = { bg: '', grid: '', line: '', dim: '', accent: '', wave: '', fill: '', dark: '' };
  onColors: () => void = () => {};

  constructor(private el: HTMLCanvasElement, private store: Store) {
    this.ctx = el.getContext('2d', { alpha: false })!;
    store.subscribe((e) => {
      // If the patch changed under a gesture (undo, delete), that gesture no longer applies.
      if (e === 'commit' && ['press', 'move', 'cable', 'segment', 'slider'].includes(this.gesture.kind)) this.gesture = { kind: 'spent' };
      if (this.armed && !store.patch.blocks[this.armed.block]) this.armed = null;
      this.route(e === 'preview' && this.gesture.kind === 'move' ? new Set([this.gesture.block, ...this.gesture.others].map((b) => b.id)) : undefined);
      this.redraw();
    });
    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', (e) => this.up(e));
    el.addEventListener('pointercancel', (e) => this.cancelPointer(e));
    el.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    this.desktopSafariPinch();
    new ResizeObserver(() => this.resize()).observe(el);
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.readColors());
    this.readColors();
  }

  // --- View ---------------------------------------------------------------

  toWorld = (p: Point): Point => ({ x: (p.x - this.view.x) / this.view.z, y: (p.y - this.view.y) / this.view.z });
  toScreen = (p: Point): Point => ({ x: p.x * this.view.z + this.view.x, y: p.y * this.view.z + this.view.y });

  setView(v: View) { this.view = v; this.onViewChange(); this.redraw(); }

  private zoomAt(at: Point, z: number, from: View = this.view, to: Point = at) {
    const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
    const k = zoom / from.z;
    this.setView({ x: to.x - (at.x - from.x) * k, y: to.y - (at.y - from.y) * k, z: zoom });
  }

  fit() {
    const box = patchBox(this.store.patch);
    const area = this.clearArea();
    if (!box) { this.setView({ x: area.x0, y: area.y0, z: 1 }); return; }
    const w = area.x1 - area.x0;
    const h = area.y1 - area.y0;
    const z = Math.max(ZOOM_MIN, Math.min(1, (w - 60) / (box.x1 - box.x0), (h - 60) / (box.y1 - box.y0)));
    this.setView({
      x: area.x0 + w / 2 - (box.x0 + box.x1) / 2 * z,
      y: area.y0 + h / 2 - (box.y0 + box.y1) / 2 * z, z,
    });
  }

  centre(id: number) {
    const b = this.store.patch.blocks[id];
    if (!b) return;
    const a = this.clearArea();
    const z = Math.max(this.view.z, 0.8);
    this.setView({ x: (a.x0 + a.x1) / 2 - b.x * z, y: (a.y0 + a.y1) / 2 - b.y * z, z });
  }

  /** Show the whole patch if any of these blocks is out of sight. */
  keepInView(ids: number[]) {
    const a = this.clearArea();
    const p = this.store.patch;
    const hidden = ids.some((id) => {
      const k = bodyBox(p.blocks[id]!);
      const [u, w] = [this.toScreen({ x: k.x0, y: k.y0 }), this.toScreen({ x: k.x1, y: k.y1 })];
      return u.x < a.x0 || w.x > a.x1 || u.y < a.y0 || w.y > a.y1;
    });
    if (hidden) this.fit();
  }

  /** Slide a block out from under the bar if it covers it. */
  reveal(id: number) {
    const b = this.store.patch.blocks[id];
    if (!b) return;
    const area = this.clearArea();
    const box = fullBox(this.store.patch, b);
    const over = box.y1 * this.view.z + this.view.y + 8 - area.y1;
    const room = box.y0 * this.view.z + this.view.y - area.y0 - 8;
    if (over > 0) this.setView({ ...this.view, y: this.view.y - Math.min(over, Math.max(0, room)) });
  }

  private resize() {
    const r = this.el.getBoundingClientRect();
    this.el.width = Math.round(r.width * devicePixelRatio);
    this.el.height = Math.round(r.height * devicePixelRatio);
    this.draw();
  }

  private readColors() {
    const css = getComputedStyle(document.documentElement);
    for (const k of Object.keys(this.colors) as (keyof typeof this.colors)[]) this.colors[k] = css.getPropertyValue(`--${k}`).trim();
    this.onColors();
    this.redraw();
  }

  // --- Adding blocks ------------------------------------------------------

  /** Add near the middle of the visible area, in the first free spot. */
  addAtCentre(stamp: Stamp) {
    const area = this.clearArea();
    const mid = this.toWorld({ x: (area.x0 + area.x1) / 2, y: (area.y0 + area.y1) / 2 });
    const { patch, id } = stamp.add(this.store.base, snap(mid.x), snap(mid.y));
    const { x: x0, y: y0 } = patch.blocks[id]!;
    const box = fullBox(patch, patch.blocks[id]!);
    const others = blocksOf(this.store.base).map((b) => fullBox(this.store.base, b));
    const free = (dx: number, dy: number) => others.every((o) =>
      box.x1 + dx + 8 <= o.x0 || box.x0 + dx >= o.x1 + 8 || box.y1 + dy + 8 <= o.y0 || box.y0 + dy >= o.y1 + 8);
    for (let ring = 0; ; ring++) {
      let best: Point | null = null;
      for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
        const d = { x: i * GRID * 2, y: j * GRID * 2 };
        if (free(d.x, d.y) && (!best || Math.hypot(d.x, d.y) < Math.hypot(best.x, best.y))) best = d;
      }
      if (best) { this.store.commit(moveBlock(patch, id, x0 + best.x, y0 + best.y)); return; }
    }
  }

  setGhost(stamp: Stamp | null, at: Point = { x: 0, y: 0 }) {
    this.ghost = stamp ? { stamp, at } : null;
    const w = this.toWorld(at);
    const under = stamp?.swap ? this.blockAt(at) : null;
    this.swap = under?.type === 'group' ? under.id : null;
    this.splice = stamp && !this.swap ? this.findSplice({ ...stamp.sample, x: w.x, y: w.y }) : null;
    this.redraw();
  }

  dropGhost() {
    if (!this.ghost) return;
    const { stamp, at } = this.ghost;
    const { splice, swap } = this;
    this.ghost = this.splice = this.swap = null;
    if (swap && stamp.swap) { this.store.commit(stamp.swap(this.store.base, swap).patch); return; }
    const w = this.toWorld(at);
    const { patch, id } = stamp.add(this.store.base, snap(w.x), snap(w.y));
    this.store.commit(this.joinCable(patch, id, splice));
  }

  // --- Placing a block in series --------------------------------------------

  private findSplice(b: Block): Splice | null {
    const p = this.store.base;
    if (!seriesInput(p, b)) return null;
    let best: Splice | null = null;
    let near = ONTO;
    for (const c of cablesOf(p)) {
      if (c.from === b.id || c.to === b.id) continue;
      const pts = this.routes.get(c.id)?.points ?? [];
      for (let i = 0; i + 1 < pts.length; i++) {
        const [u, v] = [pts[i]!, pts[i + 1]!];
        const x = Math.min(Math.max(b.x, Math.min(u.x, v.x)), Math.max(u.x, v.x));
        const y = Math.min(Math.max(b.y, Math.min(u.y, v.y)), Math.max(u.y, v.y));
        const d = Math.hypot(b.x - x, b.y - y);
        if (d < near) { near = d; best = { cable: c.id, left: v.x < u.x || (v.x === u.x && b.flip) }; }
      }
    }
    return best;
  }

  /** Splice a block into the cable it was dropped on, facing the way the cable runs. */
  private joinCable(p: Patch, id: number, s: Splice | null): Patch {
    if (!s) return p;
    return insertInto(p.blocks[id]!.flip === s.left ? p : flipBlock(p, id), id, s.cable);
  }

  // --- Cable paths ----------------------------------------------------------

  /** Work out cable paths again if anything they depend on changed. */
  private route(moved?: Set<number>) {
    const p = this.store.patch;
    const key = JSON.stringify([Object.values(p.blocks).map((b) => [b.id, b.type, b.x, b.y, b.flip, b.title, b.ports]),
      cablesOf(p).map((c) => [c.id, c.from, c.to, c.input, c.route]), moved && [...moved]]);
    if (key === this.routed) return;
    this.routed = key;
    this.routes = routeAll(p, this.routes, moved);
    this.branches = findBranches(p, this.routes);
  }

  // --- Finding what was touched --------------------------------------------

  private nearestPort(at: Point, accept: (p: Port) => boolean, reach: number): Port | null {
    let best: Port | null = null;
    let near = reach;
    for (const b of blocksOf(this.store.patch)) for (const port of portsOf(b)) {
      if (!accept(port)) continue;
      const s = this.toScreen(port.tail);
      const d = Math.hypot(s.x - at.x, s.y - at.y);
      if (d <= near) { best = port; near = d; }
    }
    return best;
  }

  /** The block under a point, allowing `slack` screen points around small symbols. */
  private blockAt(at: Point, slack = 0): Block | null {
    const w = this.toWorld(at);
    let best: Block | null = null;
    let near = Infinity;
    for (const b of blocksOf(this.store.patch)) {
      const k = bodyBox(b);
      const dx = Math.max(k.x0 - w.x, w.x - k.x1, 0) * this.view.z;
      const dy = Math.max(k.y0 - w.y, w.y - k.y1, 0) * this.view.z;
      const d = Math.hypot(dx, dy);
      if (d <= slack && d <= near) { best = b; near = d; }
    }
    return best;
  }

  private hit(at: Point): Hit {
    const on = this.blockAt(at);
    if (on) {
      // Too small to aim at when zoomed far out.
      if (on.type === 'group' && this.view.z >= 0.45) {
        const w = this.toWorld(at);
        const k = bodyBox(on);
        if (w.x > k.x1 - 44 && w.y < k.y0 + 44) return { kind: 'switch', id: on.id };
        const s = slidersOf(on).find(({ box }) => w.x >= box.x0 - 8 && w.x <= box.x1 + 8 && w.y >= box.y0 - 5 && w.y <= box.y1 + 5);
        if (s && !cableInto(this.store.patch, on.id, s.key)) return { kind: 'slider', id: on.id, key: s.key, box: s.box };
      }
      return { kind: 'block', id: on.id };
    }
    const port = this.nearestPort(at, () => true, TOUCH);
    if (port) return { kind: 'port', port };
    const p = this.store.patch;
    let found: Hit | null = null;
    let near = TOUCH / this.view.z;
    for (const c of cablesOf(p)) {
      const r = this.routes.get(c.id);
      if (!r) continue;
      const { segment, distance } = nearestSegment(p, c, r, this.toWorld(at));
      if (distance < near) { near = distance; found = { kind: 'cable', id: c.id, segment, distance: distance * this.view.z }; }
    }
    if (found) return found;
    const close = this.blockAt(at, TOUCH);
    return close ? { kind: 'block', id: close.id } : { kind: 'none' };
  }

  /** The port a dragged cable would join: the closest one, or the best one on the block underneath. */
  private cableTarget(source: Port, at: Point): Port | null {
    const accept = (p: Port) => (p.input === null) !== (source.input === null);
    const block = this.blockAt(at);
    const w = this.toWorld(at);
    if (block) {
      const d = (q: Port) => Math.hypot(q.tip.x - w.x, q.tip.y - w.y);
      return portsOf(block).filter(accept).sort((a, b) => d(a) - d(b))[0] ?? null;
    }
    return this.nearestPort(at, accept, SNAP);
  }

  // --- Touches --------------------------------------------------------------

  private pos(e: PointerEvent | WheelEvent): Point {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private down(e: PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    // A resting palm must not interfere with the Pencil.
    if (e.pointerType === 'touch' && [...this.pointers.values()].some((p) => p.type === 'pen')) return;
    if (e.pointerType === 'pen' && this.pointers.size) {
      this.abandon();
      this.pointers.clear();
      this.gesture = { kind: 'idle' };
    }
    this.el.setPointerCapture(e.pointerId);
    const at = this.pos(e);
    this.pointers.set(e.pointerId, { ...at, type: e.pointerType });
    if (this.pointers.size === 1) {
      this.gesture = { kind: 'press', id: e.pointerId, at, hit: this.hit(at) };
    } else if (this.pointers.size === 2 && this.gesture.kind !== 'spent') {
      this.abandon(); // a second finger always means pan and zoom
      this.startPinch();
    }
    this.redraw();
  }

  private startPinch() {
    const [first, second] = [...this.pointers];
    if (!first || !second) return;
    const [a, p] = first;
    const [b, q] = second;
    this.gesture = {
      kind: 'pinch', a, b, mid: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 },
      dist: Math.max(1, Math.hypot(p.x - q.x, p.y - q.y)), view: this.view,
    };
  }

  private move(e: PointerEvent) {
    const known = this.pointers.get(e.pointerId);
    if (!known) return;
    const at = this.pos(e);
    this.pointers.set(e.pointerId, { ...at, type: known.type });
    let g = this.gesture;

    if (g.kind === 'pinch') {
      const p = this.pointers.get(g.a)!;
      const q = this.pointers.get(g.b)!;
      const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      this.zoomAt(g.mid, g.view.z * Math.hypot(p.x - q.x, p.y - q.y) / g.dist, g.view, mid);
      return;
    }
    if (g.kind === 'press' && g.id === e.pointerId && Math.hypot(at.x - g.at.x, at.y - g.at.y) > SLOP) {
      this.gesture = g = this.startDrag(g.at, g.hit, e.pointerId);
    }
    if (g.kind === 'move' && g.id === e.pointerId) {
      const { z } = this.view;
      const [x, y] = [snap(g.block.x + (at.x - g.at.x) / z), snap(g.block.y + (at.y - g.at.y) / z)];
      this.store.preview([g.block, ...g.others].reduce((p, b) => moveBlock(p, b.id, b.x + x - g.block.x, b.y + y - g.block.y), this.store.base));
      this.splice = g.others.length ? null : this.findSplice(this.store.patch.blocks[g.block.id]!);
    } else if (g.kind === 'slider' && g.id === e.pointerId) {
      const v = Math.min(1, Math.max(0, (this.toWorld(at).x - g.box.x0) / (g.box.x1 - g.box.x0)));
      this.store.preview(setNumber(this.store.base, g.block, g.key, Math.round(v * 1000) / 1000));
    } else if (g.kind === 'box' && g.id === e.pointerId) {
      g.to = this.toWorld(at);
      this.redraw();
    } else if (g.kind === 'segment' && g.id === e.pointerId) {
      const p = this.store.base;
      this.store.preview(setRoute(p, g.cable, moveSegment(p, p.cables[g.cable]!, g.turns, g.segment, this.toWorld(at))));
    } else if (g.kind === 'cable' && g.id === e.pointerId) {
      g.to = at;
      g.target = this.cableTarget(g.source, at);
      this.redraw();
    }
  }

  private startDrag(at: Point, hit: Hit, id: number): Gesture {
    this.armed = null;
    if (hit.kind === 'slider') return { kind: 'slider', id, block: hit.id, key: hit.key, box: hit.box };
    if (hit.kind === 'block' || hit.kind === 'switch') {
      const s = this.selection;
      const others = s?.kind === 'blocks' && s.ids.includes(hit.id) ? s.ids.filter((k) => k !== hit.id).map((k) => this.store.base.blocks[k]!) : [];
      return { kind: 'move', id, at, block: this.store.base.blocks[hit.id]!, others };
    }
    // Near a cable but not on it, a drag is more likely meant to select.
    if (hit.kind === 'cable' && hit.distance <= TOUCH / 2) return { kind: 'segment', id, cable: hit.id, turns: this.routes.get(hit.id)!.turns, segment: hit.segment };
    if (hit.kind !== 'port') { const from = this.toWorld(at); return { kind: 'box', id, from, to: from }; }
    // Dragging a connected input picks up the end of its cable.
    const p = this.store.base;
    const held = hit.port.input !== null ? cableInto(p, hit.port.block, hit.port.input) : undefined;
    const source = held ? findPort(p.blocks[held.from]!, null) : hit.port;
    const base = held ? removeCable(p, held.id) : p;
    return { kind: 'cable', id, to: at, source, base, target: null };
  }

  private up(e: PointerEvent) {
    if (!this.pointers.delete(e.pointerId)) return;
    const g = this.gesture;
    this.gesture = { kind: this.pointers.size ? 'spent' : 'idle' };
    if (g.kind === 'press') this.tap(g.hit);
    else if (g.kind === 'move') {
      const { splice } = this;
      this.splice = null;
      this.store.commit(this.joinCable(this.store.patch, g.block.id, splice));
    } else if (g.kind === 'segment' || g.kind === 'slider') this.store.commit(this.store.patch);
    else if (g.kind === 'box') this.pickInside(g.from, g.to);
    else if (g.kind === 'cable') this.store.commit(g.target ? join(g.base, g.source, g.target) : g.base);
    this.redraw();
  }

  private pickInside(a: Point, b: Point) {
    const ids = blocksOf(this.store.patch).filter((k) => {
      const box = bodyBox(k);
      return box.x1 > Math.min(a.x, b.x) && box.x0 < Math.max(a.x, b.x) && box.y1 > Math.min(a.y, b.y) && box.y0 < Math.max(a.y, b.y);
    }).map((k) => k.id);
    this.select(!ids.length ? null : ids.length === 1 ? { kind: 'block', id: ids[0]! } : { kind: 'blocks', ids });
  }

  private cancelPointer(e: PointerEvent) {
    if (!this.pointers.delete(e.pointerId)) return;
    this.abandon();
    this.gesture = { kind: this.pointers.size ? 'spent' : 'idle' };
    this.redraw();
  }

  private abandon() { this.splice = null; this.store.cancel(); }

  /** Drop any half-finished gesture, for example when undo is tapped mid-drag. */
  reset() {
    this.abandon();
    this.armed = null;
    this.gesture = { kind: this.pointers.size ? 'spent' : 'idle' };
  }

  private tap(hit: Hit) {
    if (hit.kind === 'port') {
      const a = this.armed;
      if (a && (a.input === null) !== (hit.port.input === null)) {
        this.armed = null;
        this.store.commit(join(this.store.base, a, hit.port));
      } else {
        this.armed = a && a.block === hit.port.block && a.input === hit.port.input ? null : hit.port;
        // An open input also opens its number, ready to set.
        if (this.armed?.input && !cableInto(this.store.patch, hit.port.block, this.armed.input)) this.select({ kind: 'block', id: hit.port.block, edit: this.armed.input });
      }
      return;
    }
    this.armed = null;
    if (hit.kind === 'switch') { this.store.commit(switchGroup(this.store.base, hit.id)); return; }
    if (hit.kind === 'slider') { this.select({ kind: 'block', id: hit.id, edit: hit.key }); return; }
    if (hit.kind === 'block') {
      const again = this.selection?.kind === 'block' && this.selection.id === hit.id;
      if (again && this.store.patch.blocks[hit.id]!.type === 'group') this.onOpen(hit.id);
      else this.select({ kind: 'block', id: hit.id });
    }
    else this.select(hit.kind === 'cable' ? { kind: 'cable', id: hit.id } : null);
  }

  select(s: Selection) {
    this.selection = s;
    this.onSelect(s);
    if (s?.kind === 'block') this.reveal(s.id);
    this.redraw();
  }

  /** Light blocks up for a moment, to show what just changed. */
  light(ids: number[]) {
    for (const id of ids) this.glow.set(id, performance.now());
    this.redraw();
  }

  private wheel(e: WheelEvent) {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : 1;
    if (e.ctrlKey || e.metaKey) this.zoomAt(this.pos(e), this.view.z * Math.exp(-e.deltaY * unit * 0.01));
    else {
      const sideways = e.shiftKey && !e.deltaX;
      this.setView({
        ...this.view,
        x: this.view.x - (sideways ? e.deltaY : e.deltaX) * unit,
        y: this.view.y - (sideways ? 0 : e.deltaY) * unit,
      });
    }
  }

  /** Safari on a Mac reports trackpad pinches as gesture events. On the iPad they only need blocking. */
  private desktopSafariPinch() {
    let from: View = this.view;
    type G = UIEvent & { scale: number; clientX: number; clientY: number };
    const on = (name: string, f: (e: G) => void) =>
      document.addEventListener(name, (e) => { e.preventDefault(); if (!navigator.maxTouchPoints) f(e as G); }, { passive: false });
    on('gesturestart', () => { from = this.view; });
    on('gesturechange', (e) => {
      const r = this.el.getBoundingClientRect();
      this.zoomAt({ x: e.clientX - r.left, y: e.clientY - r.top }, from.z * e.scale);
    });
    on('gestureend', () => {});
  }

  // --- Drawing ----------------------------------------------------------------

  redraw() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => { this.queued = false; this.draw(); });
  }

  private draw() {
    const t0 = performance.now();
    const { ctx, colors: c, view: v } = this;
    const dpr = devicePixelRatio;
    const g = this.gesture;
    const p = g.kind === 'cable' ? g.base : this.store.patch;
    const w = this.el.width / dpr;
    const h = this.el.height / dpr;
    const px = 1 / v.z; // one screen point, in canvas units

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, w, h);
    this.drawGrid(w, h);

    ctx.setTransform(dpr * v.z, 0, 0, dpr * v.z, dpr * v.x, dpr * v.y);
    const thin = Math.max(1.5, 1 * px);
    const stroke = (pts: Point[]) => { ctx.beginPath(); for (const q of pts) ctx.lineTo(q.x, q.y); ctx.stroke(); };
    ctx.lineJoin = 'miter';

    // Plain cables go down as one path, so shared stretches aren't drawn twice as dark.
    const plain = new Path2D();
    const special: [Cable, Point[]][] = [];
    ctx.fillStyle = ctx.strokeStyle = c.line;
    ctx.lineWidth = thin;
    for (const cable of cablesOf(p)) {
      const pts = this.routes.get(cable.id)?.points;
      if (!pts) continue;
      if (cable.loopDelay || this.splice?.cable === cable.id || (this.selection?.kind === 'cable' && this.selection.id === cable.id)) {
        special.push([cable, pts]);
        continue;
      }
      pts.forEach((q, i) => (i ? plain.lineTo(q.x, q.y) : plain.moveTo(q.x, q.y)));
      arrow(ctx, pts.at(-2)!, pts.at(-1)!);
    }
    ctx.stroke(plain);
    for (const [cable, pts] of special) {
      const picked = this.selection?.kind === 'cable' && this.selection.id === cable.id;
      const onto = this.splice?.cable === cable.id;
      ctx.strokeStyle = ctx.fillStyle = cable.loopDelay || onto ? c.accent : c.line;
      ctx.lineWidth = picked || onto ? thin * 2.5 : thin;
      stroke(pts);
      arrow(ctx, pts.at(-2)!, pts.at(-1)!);
    }
    ctx.fillStyle = c.line;
    this.drawWaves(p, w, h, px);
    for (const [cable, pts] of special) if (cable.loopDelay) this.drawLoopDelay(pts, thin);
    ctx.fillStyle = c.line;
    for (const d of this.branches.dots) { ctx.beginPath(); ctx.arc(d.x, d.y, 3.5, 0, Math.PI * 2); ctx.fill(); }

    const tl = this.toWorld({ x: 0, y: 0 });
    const br = this.toWorld({ x: w, y: h });
    const plugged = new Set(cablesOf(p).flatMap((k) => [`${k.from}`, `${k.to} ${k.input}`]));
    const used = (q: Port) => plugged.has(q.input === null ? `${q.block}` : `${q.block} ${q.input}`);
    for (const b of blocksOf(p)) {
      if (b.x > br.x + 200 || b.x < tl.x - 200 || b.y > br.y + 100 || b.y < tl.y - 120) continue;
      const s = this.selection;
      const picked = s?.kind === 'block' ? s.id === b.id : s?.kind === 'blocks' && s.ids.includes(b.id);
      this.drawGlow(b);
      drawExtras(ctx, p, b, c, thin, used, v.z >= 0.35);
      const [width, color] = [picked ? thin * 1.9 : thin, picked || this.alerts.has(b.id) || this.swap === b.id ? c.accent : c.line];
      if (b.type === 'group') {
        drawPiece(ctx, b, c, width, color, {
          rows: this.scope(b.id), head: this.scopeHead(), legible: v.z >= 0.35, ...this.dress(p, b),
          turned: (key) => {
            const from = cableInto(p, b.id, key)?.from;
            if (from === undefined) return undefined;
            const rows = this.scope(from);
            return rows ? rows[((this.scopeHead() - 1 + rows.length / 2) % (rows.length / 2)) * 2 + 1]! : 0;
          },
        });
      } else drawSymbol(ctx, p, b, c, width, color);
      const alert = this.alerts.get(b.id);
      if (alert) this.tag({ x: b.x, y: bodyBox(b).y0 - 40 }, alert, c.accent);
    }

    ctx.strokeStyle = c.accent;
    ctx.lineWidth = 2 * px;
    if (g.kind === 'box') {
      ctx.lineWidth = px;
      ctx.strokeRect(g.from.x, g.from.y, g.to.x - g.from.x, g.to.y - g.from.y);
    }
    if (g.kind === 'cable') {
      const end = g.target?.tail ?? this.toWorld(g.to);
      const from = g.source.tail;
      const mid = (from.x + end.x) / 2;
      stroke([g.source.tip, from, { x: mid, y: from.y }, { x: mid, y: end.y }, end, ...(g.target ? [g.target.tip] : [])]);
      this.ring(from, 10 * px);
      if (g.target) {
        this.ring(g.target.tail, 14 * px);
        // Shown above the finger, which hides the port itself.
        const b = p.blocks[g.target.block]!;
        const swap = g.target.input !== null && cableInto(p, b.id, g.target.input) ? ' (replaces)' : '';
        this.tag(this.toWorld({ x: g.to.x, y: g.to.y - 64 }), `${blockName(b)} ${g.target.input ?? 'out'}${swap}`, c.accent);
      }
    }
    if (this.armed) {
      const { tail } = findPort(p.blocks[this.armed.block]!, this.armed.input);
      this.ring(tail, 14 * px);
      this.tag({ x: tail.x, y: tail.y - 30 * px }, this.armed.input === null ? 'tap an input' : 'tap an output', c.accent);
    }
    if (g.kind === 'press' && g.hit.kind === 'port') this.ring(g.hit.port.tail, 14 * px);
    if (this.ghost) {
      const at = this.toWorld(this.ghost.at);
      const b = { ...this.ghost.stamp.sample, x: snap(at.x), y: snap(at.y) };
      if (this.splice) b.flip = this.splice.left;
      if (!this.swap && b.type === 'group') drawPiece(ctx, b, c, thin, c.accent, this.ghost.stamp.live ?? {});
      else if (!this.swap) drawSymbol(ctx, p, b, c, thin, c.accent);
    }
    if (this.splice || this.swap) {
      const at = this.ghost?.at ?? (g.kind === 'move' ? this.pointers.get(g.id) : undefined);
      if (at) this.tag(this.toWorld({ x: at.x, y: at.y - (this.ghost?.stamp.sample.type === 'group' && !this.swap ? 100 * this.view.z + 24 : 70) }), this.swap ? `swap for ${this.ghost!.stamp.sample.title}` : 'place in series', c.accent);
    }
    this.drawMs = performance.now() - t0;
  }

  /**
   * The signal on each cable, newest at the output and travelling towards the input: 1 ms per
   * canvas unit, 1.0 always the same height. Cut off at WAVE_MAX, so nothing covers the canvas.
   */
  private drawWaves(p: Patch, w: number, h: number, px: number) {
    const { ctx } = this;
    const head = this.scopeHead();
    const tl = this.toWorld({ x: 0, y: 0 });
    const br = this.toWorld({ x: w, y: h });
    const step = Math.max(1, Math.ceil(1.25 * px)); // no finer than the screen shows
    const thin = Math.max(1, 0.9 * px);
    ctx.fillStyle = this.colors.wave;
    for (const cable of cablesOf(p)) {
      const pts = this.routes.get(cable.id)?.points;
      const rows = this.scope(cable.from);
      if (!pts || !rows) continue;
      const count = rows.length / 2;
      const skip = this.branches.together.get(cable.id) ?? 0;
      let start = 0;
      for (let i = 0; i + 1 < pts.length; i++) {
        const [a, b] = [pts[i]!, pts[i + 1]!];
        const len = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
        const [dx, dy] = [Math.sign(b.x - a.x), Math.sign(b.y - a.y)];
        const end = Math.min(len, count - start);
        if (Math.max(a.x, b.x) + 25 > tl.x && Math.min(a.x, b.x) - 25 < br.x && Math.max(a.y, b.y) + 25 > tl.y && Math.min(a.y, b.y) - 25 < br.y) {
          let [below, above] = [-Infinity, Infinity]; // the step before, so steps join up
          // Buckets are fixed in time, not on screen, so the wave slides instead of shimmering.
          for (let s = Math.max(0, skip - start); s <= end; s += step) {
            const at = Math.floor((head - 1 - start - s) / step) * step;
            let low = Infinity;
            let high = -Infinity;
            for (let k = 0; k < step; k++) {
              const r = (((at + k) % count) + count) % count * 2;
              if (rows[r]! < low) low = rows[r]!;
              if (rows[r + 1]! > high) high = rows[r + 1]!;
            }
            // One plain rectangle per step: thousands of these are far cheaper than a stroked line.
            const from = Math.max(-WAVE_MAX, Math.min(WAVE_MAX, Math.min(low, above) * WAVE));
            const to = Math.max(-WAVE_MAX, Math.min(WAVE_MAX, Math.max(high, below) * WAVE));
            [below, above] = [low, high];
            const tall = to - from + thin;
            const wide = Math.min(step, end - s);
            // Up is positive on level runs; on vertical ones, right is.
            if (dx) ctx.fillRect(dx > 0 ? a.x + s : a.x - s - wide, a.y - to - thin / 2, wide, tall);
            else ctx.fillRect(a.x + from - thin / 2, dy > 0 ? a.y + s : a.y - s - wide, tall, wide);
          }
        }
        start += len;
      }
    }
  }

  private drawGlow(b: Block) {
    const since = this.glow.get(b.id);
    if (since === undefined) return;
    const left = 1 - (performance.now() - since) / 900;
    if (left <= 0) { this.glow.delete(b.id); return; }
    const k = bodyBox(b);
    this.ctx.globalAlpha = left * 0.45;
    this.ctx.fillStyle = this.colors.accent;
    this.ctx.fillRect(k.x0 - 12, k.y0 - 12, k.x1 - k.x0 + 24, k.y1 - k.y0 + 24);
    this.ctx.globalAlpha = 1;
    this.redraw();
  }

  /** The one-sample delay a loop's closing cable carries, as a small box on its longest run. */
  private drawLoopDelay(pts: Point[], width: number) {
    const { ctx, colors: c } = this;
    ctx.strokeStyle = c.accent;
    let at = pts[0]!;
    let most = -1;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [a, b] = [pts[i]!, pts[i + 1]!];
      const len = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
      if (len > most) { most = len; at = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
    }
    ctx.fillStyle = c.bg;
    ctx.lineWidth = width;
    ctx.fillRect(at.x - 18, at.y - 14, 36, 28);
    ctx.strokeRect(at.x - 18, at.y - 14, 36, 28);
    ctx.fillStyle = c.accent;
    ctx.textBaseline = 'middle';
    math(ctx, [['z', 'italic'], ['\u22121', 'sup']], at.x, at.y + 2, 17);
  }

  private drawGrid(w: number, h: number) {
    const { ctx, view: v } = this;
    let step = GRID * v.z;
    while (step < 18) step *= 2;
    const size = Math.max(1, Math.min(2, v.z * 1.3));
    ctx.fillStyle = this.colors.grid;
    for (let x = ((v.x % step) + step) % step; x < w; x += step) {
      for (let y = ((v.y % step) + step) % step; y < h; y += step) ctx.fillRect(x - size / 2, y - size / 2, size, size);
    }
  }

  private ring(at: Point, r: number) {
    this.ctx.beginPath();
    this.ctx.arc(at.x, at.y, r, 0, Math.PI * 2);
    this.ctx.stroke();
  }

  /** A small boxed label that keeps its size at any zoom. */
  private tag(at: Point, text: string, color: string) {
    const { ctx } = this;
    const px = 1 / this.view.z;
    ctx.font = `${12 * px}px ${MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const w = ctx.measureText(text).width + 12 * px;
    ctx.fillStyle = this.colors.bg;
    ctx.strokeStyle = color;
    ctx.lineWidth = px;
    ctx.fillRect(at.x - w / 2, at.y - 10 * px, w, 20 * px);
    ctx.strokeRect(at.x - w / 2, at.y - 10 * px, w, 20 * px);
    ctx.fillStyle = color;
    ctx.fillText(text, at.x - w / 2 + 6 * px, at.y);
  }
}

function join(p: Patch, a: Port, b: Port): Patch {
  const [from, to] = a.input === null ? [a, b] : [b, a];
  return connect(p, from.block, to.block, to.input!);
}
