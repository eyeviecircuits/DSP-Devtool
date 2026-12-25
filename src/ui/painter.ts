// Paint a control: draw a stroke while the sound plays, and the movement keeps looping.
import { inputsOf } from '../model/blocks';
import { formatNumber } from '../model/decimal';
import { paint, paintRange } from '../model/paint';
import type { Stroke } from '../model/paint';
import { blockName, cableInto, removeCable, setNumber } from '../model/patch';
import type { Store } from '../store';
import { button, h } from './inspector';
import { MONO } from './symbols';
import type { Colors } from './symbols';

export class Painter {
  private target: { id: number; input: string } | null = null;
  private low = 0;
  private high = 1;
  private surface = document.createElement('canvas');
  private trail: { x: number; y: number; t: number }[] = [];
  /** Where to put the blocks a stroke makes. */
  place: (id: number, input: string) => { x: number; y: number } = () => ({ x: 0, y: 0 });
  onDone: (made: number[]) => void = () => {};

  constructor(private el: HTMLElement, private store: Store, private colors: () => Colors) {
    this.surface.addEventListener('pointerdown', (e) => this.stroke(e));
    addEventListener('resize', () => this.draw());
    store.subscribe((e) => { if (e === 'commit' && this.target && !store.patch.blocks[this.target.id]) this.close(); });
  }

  open(id: number, input: string) {
    this.target = { id, input };
    [this.low, this.high] = paintRange(this.store.patch, id, input);
    this.trail = [];
    this.el.hidden = false;
    this.render();
  }

  close() { this.target = null; this.el.hidden = true; this.el.replaceChildren(); }

  private render() {
    const { id, input } = this.target!;
    const b = this.store.patch.blocks[id]!;
    const label = inputsOf(b).find((n) => n.key === input)!.label;
    const scale = (k: number) => () => { this.low *= k; this.high *= k; this.render(); };
    this.el.replaceChildren(this.surface, h('div', 'row',
      h('div', 'what', h('b', '', `Paint ${label} of ${blockName(b)}`), h('span', '', 'Height is the value. Your timing is the loop.')),
      button('Range / 2', scale(0.5)), button('Range x 2', scale(2)), button('Cancel', () => this.close())));
    this.draw();
  }

  private readonly top = 78; // clear of the buttons
  private span() { return { from: this.top, to: this.surface.clientHeight - 24 }; }

  private valueAt(y: number) {
    const { from, to } = this.span();
    const up = Math.min(1, Math.max(0, (to - y) / (to - from)));
    return Math.fround(this.low + (this.high - this.low) * up);
  }

  private draw() {
    if (!this.target || !this.surface.isConnected) return;
    const dpr = devicePixelRatio;
    const w = this.surface.clientWidth;
    const { from, to } = this.span();
    this.surface.width = Math.round(w * dpr);
    this.surface.height = Math.round(this.surface.clientHeight * dpr);
    const ctx = this.surface.getContext('2d')!;
    const c = this.colors();
    ctx.scale(dpr, dpr);
    ctx.strokeStyle = c.dim;
    ctx.fillStyle = c.dim;
    ctx.font = `12px ${MONO}`;
    ctx.lineWidth = 1;
    for (const k of [0, 0.25, 0.5, 0.75, 1]) {
      const y = to - (to - from) * k;
      ctx.globalAlpha = k % 1 ? 0.4 : 1;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillText(formatNumber(Number((this.low + (this.high - this.low) * k).toPrecision(4))), 10, y - 6);
    }
    // The stroke, thicker where the hand was slower.
    ctx.strokeStyle = c.wave;
    ctx.lineCap = 'round';
    for (let i = 1; i < this.trail.length; i++) {
      const [a, b] = [this.trail[i - 1]!, this.trail[i]!];
      const speed = Math.hypot(b.x - a.x, b.y - a.y) / Math.max(1, b.t - a.t);
      ctx.lineWidth = 3 + 11 / (1 + speed * 1.5);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    const last = this.trail.at(-1);
    if (last) {
      ctx.fillStyle = c.line;
      ctx.font = `600 16px ${MONO}`;
      const text = formatNumber(Number(this.valueAt(last.y).toPrecision(4)));
      ctx.fillText(text, Math.min(w - text.length * 10 - 8, last.x + 30), Math.max(from + 16, last.y - 30));
    }
  }

  private stroke(e: PointerEvent) {
    if (!e.isPrimary || !this.target) return;
    e.preventDefault();
    this.surface.setPointerCapture(e.pointerId);
    const { id, input } = this.target;
    const old = cableInto(this.store.base, id, input);
    const bare = old ? removeCable(this.store.base, old.id) : this.store.base;
    const start = e.timeStamp;
    const s: Stroke = { points: [], low: this.low, high: this.high };
    this.trail = [];
    const add = (m: PointerEvent) => {
      const r = this.surface.getBoundingClientRect();
      const at = { x: m.clientX - r.left, y: m.clientY - r.top, t: Math.max(0, m.timeStamp - start) };
      const v = this.valueAt(at.y);
      this.trail.push(at);
      s.points.push({ t: at.t, v });
      return v;
    };
    const move = (m: PointerEvent) => {
      if (m.pointerId !== e.pointerId) return;
      const all = m.getCoalescedEvents?.() ?? [];
      let v = 0;
      for (const one of all.length ? all : [m]) v = add(one);
      this.store.preview(setNumber(bare, id, input, v)); // heard as it is drawn
      this.draw();
    };
    const end = (u: PointerEvent) => {
      if (u.pointerId !== e.pointerId) return;
      this.surface.removeEventListener('pointermove', move);
      this.surface.removeEventListener('pointerup', end);
      this.surface.removeEventListener('pointercancel', end);
      if (u.type !== 'pointerup' || s.points.length < 3) { this.trail = []; this.store.cancel(); this.draw(); return; }
      // Holding still at the end is part of the rhythm.
      s.points.push({ t: Math.max(0, u.timeStamp - start), v: s.points.at(-1)!.v });
      const { patch, made } = paint(this.store.base, id, input, s, this.place(id, input));
      this.close();
      this.store.commit(patch);
      this.onDone(made);
    };
    this.store.preview(setNumber(bare, id, input, add(e)));
    this.draw();
    this.surface.addEventListener('pointermove', move);
    this.surface.addEventListener('pointerup', end);
    this.surface.addEventListener('pointercancel', end);
  }
}
