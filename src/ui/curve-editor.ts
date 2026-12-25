// The Curve block's shape editor: draw freehand, place points, or type a formula.
import type { Block, CurveShape } from '../model/blocks';
import { FORMULA_HELP, asDrawing, curveFunction, formulaProblem } from '../model/curve';
import { formatNumber } from '../model/decimal';
import { setShape } from '../model/patch';
import type { Store } from '../store';
import { button, h } from './inspector';
import { MONO, curvePath } from './symbols';
import type { Colors } from './symbols';

type Tool = CurveShape['kind'];
const TOOLS: [Tool, string][] = [['drawn', 'Draw'], ['points', 'Points'], ['formula', 'Formula']];
const PAD = 14; // around the plot, so points on its edge can be reached
const REACH = 24;

const tidy = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1e5) / 1e5;

export class CurveEditor {
  private id = 0;
  private tool: Tool = 'points';
  private picked = -1; // selected point
  private plot = document.createElement('canvas');
  private help = h('div', 'help');

  constructor(private el: HTMLElement, private store: Store, private colors: () => Colors) {
    store.subscribe((e) => {
      if (!this.id) return;
      if (!this.block()) this.close(); else if (e === 'commit') this.render(); else this.draw();
    });
    this.plot.addEventListener('pointerdown', (e) => this.down(e));
    addEventListener('resize', () => this.draw());
  }

  private block(): Block | null {
    const b = this.store.patch.blocks[this.id];
    return b?.type === 'curve' ? b : null;
  }

  toggle(id: number) {
    if (this.id === id) { this.close(); return; }
    this.id = id;
    this.picked = -1;
    const b = this.block();
    if (!b) { this.close(); return; }
    this.tool = b.shape!.kind;
    this.el.hidden = false;
    this.render();
  }

  close() { this.id = 0; this.el.hidden = true; this.el.replaceChildren(); }

  private commit(shape: CurveShape) { this.store.commit(setShape(this.store.base, this.id, shape)); }

  private say(text: string, loud = false) {
    this.help.textContent = text;
    this.help.className = loud ? 'help loud' : 'help';
  }

  private render() {
    const b = this.block()!;
    const shape = b.shape!;
    // Rebuilding would close the iPad's keyboard, so leave a field that is being typed in alone.
    if (this.el.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) { this.draw(); return; }
    const tools = h('div', 'choices', ...TOOLS.map(([kind, label]) => {
      const t = button(label, () => { this.tool = kind; this.picked = -1; this.render(); }, kind === this.tool ? 'on' : '');
      t.setAttribute('aria-pressed', String(kind === this.tool));
      return t;
    }));
    const row = h('div', 'row', tools);
    if (this.tool === 'points' && shape.kind === 'points' && this.picked > 0 && this.picked < shape.points.length - 1) {
      row.append(button('Delete point', () => {
        const points = shape.points.filter((_, i) => i !== this.picked);
        this.picked = -1;
        this.commit({ kind: 'points', points });
      }, 'delete'));
    }
    row.append(button('Done', () => this.close()));
    this.el.replaceChildren(row);

    if (this.tool === 'formula') {
      const field = h('input', '');
      field.type = 'text';
      field.value = shape.kind === 'formula' ? shape.text : '';
      field.placeholder = 'y = ';
      field.setAttribute('aria-label', 'Formula');
      field.autocapitalize = 'off';
      field.autocomplete = 'off';
      field.spellcheck = false;
      const check = () => {
        const why = formulaProblem(field.value, this.block()!.numbers);
        this.say(why ?? FORMULA_HELP, !!why);
        return !why;
      };
      field.addEventListener('input', () => {
        // Heard while typing, but one undo step once finished.
        if (check()) this.store.preview(setShape(this.store.base, this.id, { kind: 'formula', text: field.value }));
      });
      field.addEventListener('change', () => {
        if (formulaProblem(field.value, this.block()!.numbers)) this.store.cancel(); else this.commit({ kind: 'formula', text: field.value });
      });
      field.addEventListener('keydown', (e) => { if (e.key === 'Enter') field.blur(); });
      this.el.append(field);
      this.say(FORMULA_HELP);
    } else if (this.tool === 'drawn') {
      this.say(shape.kind === 'drawn' ? 'Draw anywhere to change the shape.' : 'Draw over the curve to turn it into a drawing.');
    } else {
      this.say(shape.kind === 'points' ? 'Tap to add a point, drag to move it.' : `Tapping starts new points in place of the ${shape.kind === 'drawn' ? 'drawing' : 'formula'}.`);
    }
    this.el.append(this.help, this.plot);
    this.draw();
  }

  // --- The plot -------------------------------------------------------------

  private size() { return { w: this.plot.clientWidth - 2 * PAD, h: this.plot.clientHeight - 2 * PAD }; }

  draw() {
    const b = this.id ? this.block() : null;
    if (!b || !this.plot.isConnected) return;
    const dpr = devicePixelRatio;
    const c = this.colors();
    const { w, h: height } = this.size();
    this.plot.width = Math.round((w + 2 * PAD) * dpr);
    this.plot.height = Math.round((height + 2 * PAD) * dpr);
    const ctx = this.plot.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.translate(PAD, PAD);
    const n = b.numbers as { xmin: number; xmax: number; ymin: number; ymax: number };

    ctx.lineWidth = 1;
    ctx.strokeStyle = c.grid;
    ctx.beginPath();
    for (let i = 1; i < 8; i++) { ctx.moveTo(w * i / 8, 0); ctx.lineTo(w * i / 8, height); ctx.moveTo(0, height * i / 8); ctx.lineTo(w, height * i / 8); }
    ctx.stroke();
    // Where x and y are zero.
    ctx.strokeStyle = c.dim;
    ctx.beginPath();
    const zx = -n.xmin / (n.xmax - n.xmin);
    const zy = n.ymax / (n.ymax - n.ymin);
    if (zx >= 0 && zx <= 1) { ctx.moveTo(zx * w, 0); ctx.lineTo(zx * w, height); }
    if (zy >= 0 && zy <= 1) { ctx.moveTo(0, zy * height); ctx.lineTo(w, zy * height); }
    ctx.stroke();
    ctx.strokeStyle = c.line;
    ctx.strokeRect(0, 0, w, height);

    ctx.save();
    ctx.beginPath(); ctx.rect(0, -2, w, height + 4); ctx.clip();
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke(curvePath(b, w, height));
    ctx.restore();

    ctx.font = `11px ${MONO}`;
    ctx.fillStyle = c.dim;
    ctx.textBaseline = 'top';
    ctx.fillText(`y ${formatNumber(n.ymax)}`, 5, 5);
    ctx.textBaseline = 'bottom';
    ctx.fillText(`x ${formatNumber(n.xmin)}, y ${formatNumber(n.ymin)}`, 5, height - 5);
    ctx.textAlign = 'right';
    ctx.fillText(`x ${formatNumber(n.xmax)}`, w - 5, height - 5);

    if (this.tool === 'points' && b.shape!.kind === 'points') {
      b.shape!.points.forEach(([u, v], i) => {
        ctx.beginPath();
        ctx.arc(u * w, (1 - v) * height, 7, 0, Math.PI * 2);
        ctx.fillStyle = i === this.picked ? c.accent : c.bg;
        ctx.strokeStyle = i === this.picked ? c.accent : c.line;
        ctx.fill();
        ctx.stroke();
      });
    }
  }

  private at(e: PointerEvent): [number, number] {
    const r = this.plot.getBoundingClientRect();
    const { w, h: height } = this.size();
    return [(e.clientX - r.left - PAD) / w, 1 - (e.clientY - r.top - PAD) / height];
  }

  private down(e: PointerEvent) {
    const b = this.block();
    if (!b || !e.isPrimary || this.tool === 'formula') return;
    e.preventDefault();
    this.plot.setPointerCapture(e.pointerId);
    const move = this.tool === 'drawn' ? this.startDrawing(b, this.at(e)) : this.startPoint(b, this.at(e));
    const on = (m: PointerEvent) => {
      if (m.pointerId !== e.pointerId) return;
      // Every position since the last frame, so fast strokes keep their shape.
      const all = m.getCoalescedEvents?.() ?? [];
      for (const one of all.length ? all : [m]) move(this.at(one));
    };
    const end = (u: PointerEvent) => {
      if (u.pointerId !== e.pointerId) return;
      this.plot.removeEventListener('pointermove', on);
      this.plot.removeEventListener('pointerup', end);
      this.plot.removeEventListener('pointercancel', end);
      if (u.type === 'pointerup') this.store.commit(this.store.patch); else this.store.cancel();
    };
    this.plot.addEventListener('pointermove', on);
    this.plot.addEventListener('pointerup', end);
    this.plot.addEventListener('pointercancel', end);
  }

  private show(shape: CurveShape) { this.store.preview(setShape(this.store.base, this.id, shape)); }

  private startDrawing(b: Block, start: [number, number]) {
    let values = asDrawing(b);
    let last = start;
    const line = (to: [number, number]) => {
      // Set every table step the stroke passes over.
      const next = values.slice();
      const end = next.length - 1;
      const [a, z] = last[0] <= to[0] ? [last, to] : [to, last];
      for (let i = Math.max(0, Math.round(a[0] * end)); i <= Math.min(end, Math.round(z[0] * end)); i++) {
        const t = z[0] === a[0] ? 1 : Math.min(1, Math.max(0, (i / end - a[0]) / (z[0] - a[0])));
        next[i] = tidy(a[1] + (z[1] - a[1]) * t);
      }
      last = to;
      values = next;
      this.show({ kind: 'drawn', values });
    };
    line(start);
    return line;
  }

  private startPoint(b: Block, [u, v]: [number, number]) {
    const { w, h: height } = this.size();
    let points: [number, number][];
    if (b.shape!.kind === 'points') points = b.shape!.points;
    else {
      const f = curveFunction(b);
      const { ymin, ymax } = b.numbers as { ymin: number; ymax: number };
      const end = (x: number) => (ymax === ymin ? 0 : tidy((f(x) - ymin) / (ymax - ymin)));
      points = [[0, end(0)], [1, end(1)]];
    }
    let i = -1;
    let near = REACH;
    points.forEach(([pu, pv], k) => {
      const d = Math.hypot((pu - u) * w, (pv - v) * height);
      if (d < near) { near = d; i = k; }
    });
    if (i < 0) {
      const x = Math.min(1 - 1e-4, Math.max(1e-4, tidy(u)));
      i = points.findIndex(([pu]) => pu >= x);
      if (points[i]![0] !== x) points = [...points.slice(0, i), [x, tidy(v)], ...points.slice(i)];
      this.show({ kind: 'points', points });
    }
    this.picked = i;
    this.draw();
    const base = points;
    return ([mu, mv]: [number, number]) => {
      // The ends stay at the edges, and a point can't pass its neighbours.
      const x = i === 0 ? 0 : i === base.length - 1 ? 1
        : Math.min(base[i + 1]![0] - 1e-4, Math.max(base[i - 1]![0] + 1e-4, tidy(mu)));
      this.show({ kind: 'points', points: base.map((q, k) => (k === i ? [x, tidy(mv)] : q)) });
    };
  }
}
