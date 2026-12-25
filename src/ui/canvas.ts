// Draws the patch and turns touches into edits.
import { BLOCK_DEFS } from '../model/blocks';
import type { Block, BlockType } from '../model/blocks';
import { addBlock, blockName, blocksOf, cableInto, cablesOf, connect, moveBlock, removeCable } from '../model/patch';
import type { Patch } from '../model/patch';
import type { Store } from '../store';
import {
  HEAD, LINE, PLOT, WIDTH, blockBox, blockHeight, bodyTop, cableCurve, cableEnds, curveAt, inputPort,
  inputValue, outputPort, patchBox, portsOf, rowAt, textLines,
} from './geometry';
import type { Box, Point, Port } from './geometry';

const TOUCH = 22; // half of a 44 pt target
const SLOP = 8; // movement before a press becomes a drag
const SNAP = 44; // how close a dragged cable end must be to a port
const ZOOM_MIN = 0.1;
const ZOOM_MAX = 4;
const GRID = 44;

export interface View { x: number; y: number; z: number }
export type Selection = { kind: 'block'; id: number; edit?: string } | { kind: 'cable'; id: number } | null;

type Hit = { kind: 'port'; port: Port } | { kind: 'block'; id: number; row: string | null } | { kind: 'cable'; id: number } | { kind: 'none' };

type Gesture =
  | { kind: 'idle' }
  | { kind: 'press'; id: number; at: Point; hit: Hit }
  | { kind: 'move'; id: number; at: Point; block: Block }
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
  onSelect: (s: Selection) => void = () => {};
  onViewChange: () => void = () => {};
  /** Screen area not covered by panels. */
  clearArea: () => Box = () => ({ x0: 0, y0: 0, x1: innerWidth, y1: innerHeight });

  private ctx: CanvasRenderingContext2D;
  private pointers = new Map<number, Point & { type: string }>();
  private gesture: Gesture = { kind: 'idle' };
  private armed: Port | null = null; // tapped port waiting for its partner
  private ghost: { type: BlockType; at: Point } | null = null;
  private queued = false;
  private colors = { bg: '', grid: '', line: '', dim: '', fill: '', accent: '' };

  constructor(private el: HTMLCanvasElement, private store: Store) {
    this.ctx = el.getContext('2d', { alpha: false })!;
    store.subscribe((e) => {
      // If the patch changed under a gesture (undo, delete), that gesture no longer applies.
      if (e === 'commit' && ['press', 'move', 'cable'].includes(this.gesture.kind)) this.gesture = { kind: 'spent' };
      if (this.armed && !store.patch.blocks[this.armed.block]) this.armed = null;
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
    const z = Math.max(this.view.z, 0.6);
    const box = blockBox(this.store.patch, b);
    this.setView({ x: (a.x0 + a.x1) / 2 - (box.x0 + box.x1) / 2 * z, y: (a.y0 + a.y1) / 2 - (box.y0 + box.y1) / 2 * z, z });
  }

  /** Slide a block out from under the panels if they cover it. */
  reveal(id: number) {
    const b = this.store.patch.blocks[id];
    if (!b) return;
    const area = this.clearArea();
    const at = this.toScreen(b);
    const over = at.x + WIDTH * this.view.z + 30 - area.x1;
    if (over > 0) this.setView({ ...this.view, x: this.view.x - Math.min(over, Math.max(0, at.x - area.x0 - 10)) });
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
    this.redraw();
  }

  // --- Adding blocks ------------------------------------------------------

  /** Add near the middle of the visible area, in the first free spot. */
  addAtCentre(type: BlockType) {
    const area = this.clearArea();
    const mid = this.toWorld({ x: (area.x0 + area.x1) / 2, y: (area.y0 + area.y1) / 2 });
    const { patch, id } = addBlock(this.store.base, type, 0, 0);
    const h = blockHeight(patch, patch.blocks[id]!);
    const others = blocksOf(this.store.base).map((b) => blockBox(this.store.base, b));
    const free = (x: number, y: number) => others.every((o) =>
      x + WIDTH + 40 <= o.x0 || x >= o.x1 + 40 || y + h + 20 <= o.y0 || y >= o.y1 + 20);
    const x0 = Math.round(mid.x - WIDTH / 2);
    const y0 = Math.round(mid.y - h / 2);
    for (let ring = 0; ; ring++) {
      let best: Point | null = null;
      for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
        const p = { x: x0 + i * 62, y: y0 + j * 44 };
        if (free(p.x, p.y) && (!best || Math.hypot(p.x - x0, p.y - y0) < Math.hypot(best.x - x0, best.y - y0))) best = p;
      }
      if (best) { this.store.commit(moveBlock(patch, id, best.x, best.y)); return; }
    }
  }

  setGhost(type: BlockType | null, at: Point = { x: 0, y: 0 }) {
    this.ghost = type ? { type, at } : null;
    this.redraw();
  }

  dropGhost() {
    if (!this.ghost) return;
    const { type, at } = this.ghost;
    this.ghost = null;
    const w = this.toWorld(at);
    this.store.commit(addBlock(this.store.base, type, Math.round(w.x - WIDTH / 2), Math.round(w.y - HEAD / 2)).patch);
  }

  // --- Finding what was touched --------------------------------------------

  private nearestPort(at: Point, accept: (p: Port) => boolean, reach: number, trimInside: boolean): Port | null {
    let best: Port | null = null;
    let bestDist = Infinity;
    // When zoomed far out, keep the middle of a block free for moving it.
    const inside = trimInside ? Math.min(reach, WIDTH * this.view.z * 0.3) : reach;
    for (const b of blocksOf(this.store.patch)) for (const port of portsOf(b)) {
      if (!accept(port)) continue;
      const s = this.toScreen(port);
      const inward = port.input === null ? s.x - at.x : at.x - s.x;
      const dist = Math.hypot(s.x - at.x, s.y - at.y);
      if (dist <= reach && inward <= inside && dist < bestDist) { best = port; bestDist = dist; }
    }
    return best;
  }

  private blockAt(at: Point): Block | null {
    const w = this.toWorld(at);
    const p = this.store.patch;
    return blocksOf(p).reverse().find((b) =>
      w.x >= b.x && w.x <= b.x + WIDTH && w.y >= b.y && w.y <= b.y + blockHeight(p, b)) ?? null;
  }

  private hit(at: Point): Hit {
    const port = this.nearestPort(at, () => true, TOUCH, true);
    if (port) return { kind: 'port', port };
    const block = this.blockAt(at);
    if (block) {
      const row = rowAt(block, this.toWorld(at).y - block.y);
      return { kind: 'block', id: block.id, row: BLOCK_DEFS[block.type].inputs[row]?.key ?? null };
    }
    const p = this.store.patch;
    let best = TOUCH;
    let found: number | null = null;
    for (const c of cablesOf(p)) {
      const curve = cableCurve(...cableEnds(p, c));
      for (let i = 0; i <= 40; i++) {
        const s = this.toScreen(curveAt(curve, i / 40));
        const dist = Math.hypot(s.x - at.x, s.y - at.y);
        if (dist < best) { best = dist; found = c.id; }
      }
    }
    return found === null ? { kind: 'none' } : { kind: 'cable', id: found };
  }

  /** The port a dragged cable would join: the closest one, or the best one on the block underneath. */
  private cableTarget(source: Port, at: Point): Port | null {
    const accept = (p: Port) => (p.input === null) !== (source.input === null);
    const near = this.nearestPort(at, accept, SNAP, false);
    if (near) return near;
    const block = this.blockAt(at);
    if (!block) return null;
    const y = this.toWorld(at).y;
    return portsOf(block).filter(accept).sort((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y))[0] ?? null;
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
      this.store.preview(moveBlock(this.store.base, g.block.id,
        Math.round(g.block.x + (at.x - g.at.x) / z), Math.round(g.block.y + (at.y - g.at.y) / z)));
    } else if (g.kind === 'cable' && g.id === e.pointerId) {
      g.to = at;
      g.target = this.cableTarget(g.source, at);
      this.redraw();
    }
  }

  private startDrag(at: Point, hit: Hit, id: number): Gesture {
    this.armed = null;
    if (hit.kind === 'block') return { kind: 'move', id, at, block: this.store.base.blocks[hit.id]! };
    if (hit.kind !== 'port') return { kind: 'spent' };
    // Dragging a connected input picks up the end of its cable.
    const p = this.store.base;
    const held = hit.port.input !== null ? cableInto(p, hit.port.block, hit.port.input) : undefined;
    const source = held ? outputPort(p.blocks[held.from]!)! : hit.port;
    const base = held ? removeCable(p, held.id) : p;
    return { kind: 'cable', id, to: at, source, base, target: null };
  }

  private up(e: PointerEvent) {
    if (!this.pointers.delete(e.pointerId)) return;
    const g = this.gesture;
    this.gesture = { kind: this.pointers.size ? 'spent' : 'idle' };
    if (g.kind === 'press') this.tap(g.hit);
    else if (g.kind === 'move') this.store.commit(this.store.patch);
    else if (g.kind === 'cable') this.store.commit(g.target ? join(g.base, g.source, g.target) : g.base);
    this.redraw();
  }

  private cancelPointer(e: PointerEvent) {
    if (!this.pointers.delete(e.pointerId)) return;
    this.abandon();
    this.gesture = { kind: this.pointers.size ? 'spent' : 'idle' };
    this.redraw();
  }

  private abandon() { this.store.cancel(); }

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
      }
      return;
    }
    this.armed = null;
    if (hit.kind === 'block') {
      const edit = hit.row && !cableInto(this.store.patch, hit.id, hit.row) ? hit.row : undefined;
      this.select({ kind: 'block', id: hit.id, edit });
    } else this.select(hit.kind === 'cable' ? { kind: 'cable', id: hit.id } : null);
  }

  select(s: Selection) {
    this.selection = s;
    this.onSelect(s);
    if (s?.kind === 'block') this.reveal(s.id);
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
    ctx.textBaseline = 'middle';
    const tl = this.toWorld({ x: 0, y: 0 });
    const br = this.toWorld({ x: w, y: h });

    for (const cable of cablesOf(p)) {
      const curve = cableCurve(...cableEnds(p, cable));
      const picked = this.selection?.kind === 'cable' && this.selection.id === cable.id;
      ctx.strokeStyle = cable.loopDelay ? c.accent : c.line;
      ctx.lineWidth = (picked ? 3.5 : 1.25) * px;
      ctx.setLineDash(cable.loopDelay ? [7 * px, 4 * px] : []);
      this.stroke(curve);
      ctx.setLineDash([]);
    }

    for (const b of blocksOf(p)) {
      const height = blockHeight(p, b);
      if (b.x > br.x + 20 || b.x + WIDTH < tl.x - 20 || b.y > br.y || b.y + height < tl.y) continue;
      this.drawBlock(p, b, height, px);
    }
    // On top, so a block can't hide which cable carries the delay.
    for (const cable of cablesOf(p)) {
      if (cable.loopDelay) this.tag(curveAt(cableCurve(...cableEnds(p, cable)), 0.5), '1 smp delay', c.accent);
    }

    if (g.kind === 'cable') {
      const end = g.target ?? this.toWorld(g.to);
      const curve = g.source.input === null ? cableCurve(g.source, end) : cableCurve(end, g.source);
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = 2 * px;
      this.stroke(curve);
      this.ring(g.source, 10 * px);
      if (g.target) {
        this.ring(g.target, 14 * px);
        // Shown above the finger, which hides the port itself.
        const b = p.blocks[g.target.block]!;
        const swap = g.target.input !== null && cableInto(p, b.id, g.target.input) ? ' (replaces)' : '';
        const at = this.toWorld({ x: g.to.x, y: g.to.y - 64 });
        this.tag(at, `${blockName(b)} ${g.target.input ?? 'out'}${swap}`, c.accent);
      }
    }
    if (this.armed) {
      const b = p.blocks[this.armed.block]!;
      const port = portsOf(b).find((q) => q.input === this.armed!.input)!;
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = 2 * px;
      this.ring(port, 14 * px);
      this.tag({ x: port.x, y: port.y - 30 * px }, this.armed.input === null ? 'tap an input' : 'tap an output', c.accent);
    }
    if (g.kind === 'press' && g.hit.kind === 'port') {
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = 2 * px;
      this.ring(g.hit.port, 14 * px);
    }
    if (this.ghost) {
      const at = this.toWorld(this.ghost.at);
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = 1.5 * px;
      ctx.strokeRect(at.x - WIDTH / 2, at.y - HEAD / 2, WIDTH, HEAD);
      ctx.fillStyle = c.accent;
      ctx.font = '600 12px ui-monospace, Menlo, monospace';
      ctx.fillText(BLOCK_DEFS[this.ghost.type].title, at.x - WIDTH / 2 + 11, at.y);
    }
    this.drawMs = performance.now() - t0;
  }

  private drawGrid(w: number, h: number) {
    const { ctx, view: v } = this;
    let step = GRID * v.z;
    while (step < 22) step *= 4;
    ctx.strokeStyle = this.colors.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = ((v.x % step) + step) % step; x < w; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let y = ((v.y % step) + step) % step; y < h; y += step) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();
  }

  private drawBlock(p: Patch, b: Block, height: number, px: number) {
    const { ctx, colors: c } = this;
    const picked = this.selection?.kind === 'block' && this.selection.id === b.id;
    ctx.fillStyle = c.fill;
    ctx.fillRect(b.x, b.y, WIDTH, height);
    ctx.strokeStyle = c.line;
    ctx.lineWidth = (picked ? 3 : 1) * px;
    ctx.strokeRect(b.x, b.y, WIDTH, height);

    const left = b.x + 11;
    const right = b.x + WIDTH - 8;
    const inner = right - left;
    ctx.fillStyle = c.line;
    ctx.font = '600 12px ui-monospace, Menlo, monospace';
    const name = blockName(b);
    ctx.fillText(name, left, b.y + HEAD / 2);

    const legible = this.view.z >= 0.3;
    if (legible) {
      ctx.font = '11px ui-monospace, Menlo, monospace';
      const pair = (label: string, value: string | undefined, y: number, loud = false) => {
        ctx.fillStyle = loud ? c.accent : c.dim;
        ctx.fillText(label, left, y, inner);
        if (value === undefined) return;
        const room = inner - ctx.measureText(label).width - 6; // long values are squeezed, never cut
        ctx.fillStyle = c.line;
        ctx.textAlign = 'right';
        ctx.fillText(value, right, y, Math.max(20, room));
        ctx.textAlign = 'left';
      };
      const inputs = BLOCK_DEFS[b.type].inputs;
      inputs.forEach((n, i) => pair(n.label, inputValue(p, b, n.key), inputPort(b, i).y));
      let y = b.y + bodyTop(b);
      if (b.shape) {
        ctx.strokeStyle = c.dim;
        ctx.lineWidth = px;
        ctx.strokeRect(left, y, inner, PLOT);
        ctx.strokeStyle = c.line;
        ctx.beginPath();
        for (const [u, t] of b.shape.points) ctx.lineTo(left + u * inner, y + (1 - t) * PLOT);
        ctx.stroke();
        y += PLOT + 4;
      }
      for (const line of textLines(p, b)) {
        pair(line.label, line.value, y + LINE / 2, line.loud);
        y += LINE;
      }
    }

    const alert = this.alerts.get(b.id);
    if (alert) {
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = 4 * px;
      ctx.strokeRect(b.x, b.y, WIDTH, height);
      this.tag({ x: b.x + WIDTH / 2, y: b.y - 14 * px }, alert, c.accent);
    }

    // A filled port has a cable on it.
    ctx.strokeStyle = c.line;
    ctx.lineWidth = 1.25 * px;
    for (const port of portsOf(b)) {
      const used = port.input === null ? cablesOf(p).some((k) => k.from === b.id) : !!cableInto(p, b.id, port.input);
      ctx.beginPath();
      ctx.arc(port.x, port.y, 5, 0, Math.PI * 2);
      ctx.fillStyle = used ? c.line : c.bg;
      ctx.fill();
      ctx.stroke();
    }
  }

  private stroke([a, b, d, e]: [Point, Point, Point, Point]) {
    this.ctx.beginPath();
    this.ctx.moveTo(a.x, a.y);
    this.ctx.bezierCurveTo(b.x, b.y, d.x, d.y, e.x, e.y);
    this.ctx.stroke();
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
    ctx.font = `${12 * px}px ui-monospace, Menlo, monospace`;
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
