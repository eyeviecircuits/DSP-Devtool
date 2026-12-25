// Draws the blocks as signal-flow symbols.
import { mainInput } from '../model/blocks';
import type { Block } from '../model/blocks';
import { curveFunction } from '../model/curve';
import { formatNumber } from '../model/decimal';
import { cableInto } from '../model/patch';
import type { Patch } from '../model/patch';
import { PIECE, bodyBox, fitsInside, labelsOf, portsOf, slidersOf } from './geometry';
import type { Point, Port } from './geometry';

export interface Colors { bg: string; grid: string; line: string; dim: string; accent: string; wave: string; fill: string; dark: string }
type Ctx = CanvasRenderingContext2D;

export const MONO = 'ui-monospace, Menlo, monospace';
const MATH = '"STIX Two Text", "Times New Roman", "Liberation Serif", serif';

type Run = [text: string, style?: 'italic' | 'sup' | 'sub'];
/** Math lettering, centred on x. Shrinks to fit maxWidth. */
export function math(ctx: Ctx, runs: Run[], x: number, y: number, size: number, maxWidth = Infinity) {
  const font = (s?: string) => `${s === 'italic' ? 'italic ' : ''}${s === 'sup' || s === 'sub' ? size * 0.66 : size}px ${MATH}`;
  const widths = runs.map(([t, s]) => { ctx.font = font(s); return ctx.measureText(t).width; });
  const total = widths.reduce((a, b) => a + b, 0);
  if (total > maxWidth) { math(ctx, runs, x, y, size * maxWidth / total); return; }
  let at = x - total / 2;
  ctx.textAlign = 'left';
  runs.forEach(([t, s], i) => {
    ctx.font = font(s);
    ctx.fillText(t, at, y + (s === 'sup' ? -size * 0.34 : s === 'sub' ? size * 0.26 : 0));
    at += widths[i]!;
  });
}

export function arrow(ctx: Ctx, from: Point, tip: Point) {
  const l = Math.hypot(tip.x - from.x, tip.y - from.y) || 1;
  const x = (tip.x - from.x) / l;
  const y = (tip.y - from.y) / l;
  ctx.beginPath();
  ctx.moveTo(tip.x, tip.y);
  ctx.lineTo(tip.x - x * 9 - y * 3.6, tip.y - y * 9 + x * 3.6);
  ctx.lineTo(tip.x - x * 9 + y * 3.6, tip.y - y * 9 - x * 3.6);
  ctx.fill();
}

const minus = (s: string) => s.replace(/-/g, '\u2212');

const paths = new WeakMap<object, { key: string; path: Path2D }>();
/** The curve drawn into a w by h box whose edges are the block's x and y range. */
export function curvePath(b: Block, w: number, h: number): Path2D {
  const n = b.numbers;
  const key = [w, h, n.xmin, n.xmax, n.ymin, n.ymax, b.switches.join].join();
  const old = paths.get(b.shape!);
  if (old?.key === key) return old.path;
  const f = curveFunction(b);
  const path = new Path2D();
  const span = n.ymax! - n.ymin!;
  const steps = Math.max(2, Math.round(w * 1.5));
  for (let i = 0; i <= steps; i++) {
    const v = span ? (f(i / steps) - n.ymin!) / span : 0.5;
    path.lineTo(i / steps * w, Math.max(-9 * h, Math.min(10 * h, h * (1 - v))));
  }
  paths.set(b.shape!, { key, path });
  return path;
}

function delayRuns(p: Patch, b: Block): Run[] {
  if (cableInto(p, b.id, 'time')) return [['z', 'italic'], ['\u2212M', 'sup']];
  const t = b.numbers.time!;
  const text = minus(formatNumber(t));
  return [['z', 'italic'], [`\u2212${t < 0 ? `(${text})` : text}${b.switches.unit === 'ms' ? ' ms' : ''}`, 'sup']];
}

/** The symbol alone, without stubs or text beside it. */
export function drawSymbol(ctx: Ctx, p: Patch, b: Block, c: Colors, width: number, color = c.line) {
  const { x, y } = b;
  const d = b.flip ? -1 : 1;
  const k = bodyBox(b);
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.fillStyle = c.bg;
  ctx.textBaseline = 'middle';
  const path = (pts: number[][], fill = false, close = false) => {
    ctx.beginPath();
    for (const [u, v] of pts) ctx.lineTo(x + d * u!, y + v!);
    if (close) ctx.closePath();
    if (fill) ctx.fill();
    ctx.stroke();
  };
  const circle = (u: number, v: number, r: number, fill = c.bg) => {
    ctx.beginPath(); ctx.arc(x + d * u, y + v, r, 0, Math.PI * 2);
    ctx.fillStyle = fill; ctx.fill(); ctx.stroke(); ctx.fillStyle = c.bg;
  };
  const box = () => { ctx.fillRect(k.x0, k.y0, k.x1 - k.x0, k.y1 - k.y0); ctx.strokeRect(k.x0, k.y0, k.x1 - k.x0, k.y1 - k.y0); };
  const ink = () => { ctx.fillStyle = color; };
  const over = y - (k.y1 - k.y0) / 2 - 12;

  switch (b.type) {
    case 'in': circle(0, 0, 5); ink(); math(ctx, [['x', 'italic'], ['['], ['n', 'italic'], [']']], x, y - 22, 20); break;
    case 'out': circle(0, 0, 5); ink(); math(ctx, [['y', 'italic'], ['['], ['n', 'italic'], [']']], x, y - 22, 20); break;
    case 'gin': circle(0, 0, 5); ink(); math(ctx, [[b.title!, 'italic']], x, y - 21, 17); break;
    case 'gout': circle(0, 0, 5); ink(); math(ctx, [['out', 'italic']], x, y - 21, 17); break;
    case 'group': drawPiece(ctx, b, c, width, color, {}); break;
    case 'delay': box(); ink(); math(ctx, delayRuns(p, b), x, y + 3, 23, 118); break;
    case 'add': circle(0, 0, 22); path([[-9, 0], [9, 0]]); path([[0, -9], [0, 9]]); break;
    case 'multiply':
      if (cableInto(p, b.id, 'b')) { circle(0, 0, 22); path([[-7, -7], [7, 7]]); path([[7, -7], [-7, 7]]); } else {
        path([[-22, -24], [22, 0], [-22, 24]], true, true);
        const text = formatNumber(b.numbers.b!);
        if (fitsInside(text)) { ink(); ctx.font = `11px ${MONO}`; ctx.textAlign = 'center'; ctx.fillText(text, x - d * 9, y + 1); }
      }
      break;
    case 'curve': {
      box();
      ctx.save();
      ctx.lineWidth = width * 0.6; ctx.strokeStyle = c.dim;
      ctx.beginPath(); ctx.moveTo(k.x0 + 6, y); ctx.lineTo(k.x1 - 6, y); ctx.moveTo(x, k.y0 + 5); ctx.lineTo(x, k.y1 - 5); ctx.stroke();
      ctx.restore();
      ctx.save();
      ctx.beginPath(); ctx.rect(k.x0 + 3, k.y0 + 3, k.x1 - k.x0 - 6, k.y1 - k.y0 - 6); ctx.clip();
      ctx.translate(k.x0 + 6, k.y0 + 5);
      ctx.stroke(curvePath(b, k.x1 - k.x0 - 12, k.y1 - k.y0 - 10));
      ctx.restore();
      ink(); math(ctx, [['f', 'italic'], ['('], ['x', 'italic'], [')']], x, over, 17);
      break;
    }
    case 'smooth':
      box();
      ctx.beginPath(); ctx.moveTo(x - 32, y - 10); ctx.lineTo(x - 8, y - 10); ctx.bezierCurveTo(x + 8, y - 10, x + 10, y + 13, x + 30, y + 13); ctx.stroke();
      break;
    case 'ramp': box(); ctx.beginPath(); [[-26, 11], [-3, -11], [-3, 11], [20, -11], [20, 11]].forEach(([u, v]) => ctx.lineTo(x + u!, y + v!)); ctx.stroke(); break;
    case 'noise':
      circle(0, 0, 22);
      ctx.beginPath(); [[-14, 0], [-11, -7], [-7, 5], [-3, -10], [1, 8], [5, -4], [8, 4], [12, -1]].forEach(([u, v]) => ctx.lineTo(x + u!, y + v!)); ctx.stroke();
      ink(); math(ctx, [['w', 'italic'], ['['], ['n', 'italic'], [']']], x, over, 18);
      break;
    case 'compare':
      path([[-22, -38], [44, 0], [-22, 38]], true, true); ink();
      math(ctx, [['a', 'italic'], [' > '], ['b', 'italic']], x + d * 2, y, 15);
      break;
    case 'hold':
      box(); path([[-44, 0], [-18, 0], [4, -13]]); path([[8, 0], [44, 0]]);
      path([[24, 0], [24, 6]]); path([[17, 6], [31, 6]]); path([[17, 10], [31, 10]]); path([[24, 10], [24, 16]]);
      break;
    case 'pot':
      circle(0, 0, 22);
      ctx.beginPath(); ctx.moveTo(x - 15, y + 15); ctx.lineTo(x + 15, y - 15); ctx.stroke();
      ink(); arrow(ctx, { x, y }, { x: x + 20, y: y - 20 });
      math(ctx, [['p', 'italic'], [b.switches.index!, 'sub']], x, over - 3, 20);
      break;
    case 'toggle': {
      const at = -(p.toggles[Number(b.switches.index) - 1] ?? 0);
      path([[12, 0], [22, 0]]); path([[8, 0], [at ? -12 : -17, at * 15]]);
      circle(-14, -16, 3.5); circle(-19, 0, 3.5); circle(-14, 16, 3.5); circle(8, 0, 3.5, color);
      ink(); math(ctx, [['t', 'italic'], [b.switches.index!, 'sub']], x, over - 3, 20);
    }
  }
}

/** What a big block shows of itself. */
export interface Live {
  /** Its recent output, as in canvas.ts. */
  rows?: Float32Array;
  head?: number;
  /** The present value of a slider something else is turning, or undefined if nothing is. */
  turned?: (key: string) => number | undefined;
  /** Measured by faces.worker.ts. */
  face?: { kind: 'shape' | 'response' | 'echo'; points: Float32Array } | null;
  text?: (key: string, v: number) => string;
  legible?: boolean;
  tint?: number;
}

/** A family's colour, right for light or dark paper. */
export function tints(hue: number, dark: boolean) {
  return dark
    ? { ink: `hsl(${hue} 78% 68%)`, wash: `hsl(${hue} 45% 27%)`, faint: `hsl(${hue} 40% 15%)` }
    : { ink: `hsl(${hue} 72% 40%)`, wash: `hsl(${hue} 68% 84%)`, faint: `hsl(${hue} 60% 96%)` };
}

export function drawPiece(ctx: Ctx, b: Block, c: Colors, width: number, color: string, live: Live) {
  const k = bodyBox(b);
  const t = tints(live.tint ?? 211, c.dark === '1');
  ctx.fillStyle = c.bg;
  ctx.fillRect(k.x0, k.y0, k.x1 - k.x0, k.y1 - k.y0);
  ctx.globalAlpha = b.off ? 0.4 : 1;

  // Name, and on or off in the corner.
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  math(ctx, [[b.title!, 'italic']], b.x, k.y0 + 17, 25, k.x1 - k.x0 - 84);
  ctx.beginPath();
  ctx.arc(k.x1 - 18, k.y0 + 17, 6, 0, Math.PI * 2);
  ctx.strokeStyle = b.off ? c.dim : t.ink;
  ctx.lineWidth = width;
  ctx.fillStyle = b.off ? c.bg : t.ink;
  ctx.fill();
  ctx.stroke();

  // The display.
  const [x0, x1, y0, y1] = [k.x0 + 1, k.x1 - 1, b.y + PIECE.face.top, b.y + PIECE.face.bottom];
  ctx.save();
  ctx.beginPath(); ctx.rect(x0, y0, x1 - x0, y1 - y0); ctx.clip();
  ctx.fillStyle = t.faint;
  ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  const meter = 7;
  const wide = x1 - x0 - meter;
  if (live.face) drawFace(ctx, live.face, x0, y0, wide, y1 - y0, t, width);
  else if (live.rows) drawTrace(ctx, live, !mainInput(b), !!b.off, x0, y0, wide, y1 - y0, t);
  if (live.rows) {
    // How loud it is right now, with the top quarter in the warning colour.
    let top = 0;
    const count = live.rows.length / 2;
    for (let q = 1; q <= 40; q++) { const r = (((live.head ?? 0) - q + count) % count) * 2; top = Math.max(top, Math.abs(live.rows[r]!), Math.abs(live.rows[r + 1]!)); }
    const up = Math.min(1, Math.max(0, 1 + 20 * Math.log10(Math.max(1e-4, top)) / 48));
    ctx.fillStyle = top > 0.891 ? c.accent : t.ink;
    ctx.fillRect(x1 - meter + 2, y1 - up * (y1 - y0), meter - 2, up * (y1 - y0));
  }
  ctx.restore();

  ctx.textAlign = 'left';
  for (const { key, label, box } of slidersOf(b)) {
    const turned = live.turned?.(key);
    const v = Math.min(1, Math.max(0, turned ?? b.numbers[key]!));
    const at = box.x0 + (box.x1 - box.x0) * v;
    ctx.fillStyle = t.wash;
    ctx.fillRect(box.x0, box.y0, at - box.x0, box.y1 - box.y0);
    ctx.lineWidth = width * 0.6;
    ctx.strokeStyle = turned === undefined ? c.dim : t.ink;
    ctx.strokeRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
    ctx.fillStyle = t.ink;
    ctx.fillRect(Math.min(box.x1 - 3, Math.max(box.x0, at - 1.5)), box.y0, 3, box.y1 - box.y0);
    if (live.legible === false) continue;
    ctx.fillStyle = c.line;
    ctx.font = `13px ${MONO}`;
    ctx.fillText(label, box.x0 + 10, (box.y0 + box.y1) / 2 + 1);
    if (live.text) {
      ctx.textAlign = 'right';
      ctx.fillStyle = c.dim;
      ctx.font = `12px ${MONO}`;
      ctx.fillText(live.text(key, v), box.x1 - 9, (box.y0 + box.y1) / 2 + 1);
      ctx.textAlign = 'left';
    }
  }
  // Other cable inputs, by name.
  ctx.font = `13px ${MONO}`;
  for (const q of portsOf(b)) {
    const n = b.ports!.find((r) => r.key === q.input);
    if (!n || n.slider || q.tip.y === b.y) continue;
    ctx.fillStyle = c.line;
    ctx.textAlign = b.flip ? 'right' : 'left';
    ctx.fillText(n.label, q.tip.x + (b.flip ? -14 : 14), q.tip.y);
  }
  ctx.textAlign = 'left';
  ctx.globalAlpha = 1;
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.strokeRect(k.x0, k.y0, k.x1 - k.x0, k.y1 - k.y0);
}

type Tints = ReturnType<typeof tints>;

function drawFace(ctx: Ctx, face: NonNullable<Live['face']>, x: number, y: number, w: number, h: number, t: Tints, width: number) {
  const { kind, points } = face;
  const n = points.length;
  const at = (i: number) => x + i / (n - 1) * w;
  ctx.lineWidth = width * 0.5;
  ctx.strokeStyle = t.wash;
  if (kind === 'echo') {
    // Bars either side of the middle, 60 dB from silence to full.
    const step = w / n;
    ctx.fillStyle = t.ink;
    points.forEach((v, i) => {
      const a = Math.max(0.6, Math.min(1, (v + 60) / 60) ** 1.4 * h * 0.46);
      ctx.fillRect(x + i * step, y + h / 2 - a, step * 0.62, a * 2);
    });
    return;
  }
  const height = kind === 'shape' ? (v: number) => y + h / 2 - v * h * 0.4 : (v: number) => y + h * (0.36 - v / 66);
  ctx.beginPath();
  if (kind === 'response') for (const hz of [100, 1000, 10000]) { const u = x + Math.log(hz / 40) / Math.log(400) * w; ctx.moveTo(u, y); ctx.lineTo(u, y + h); }
  ctx.moveTo(x, height(0)); ctx.lineTo(x + w, height(0));
  ctx.stroke();
  if (kind === 'shape') {
    // The clean wave it started as, behind.
    ctx.beginPath();
    for (let i = 0; i < n; i++) ctx.lineTo(at(i), height(Math.sin(4 * Math.PI * i / (n - 1))));
    ctx.stroke();
  }
  ctx.beginPath();
  points.forEach((v, i) => ctx.lineTo(at(i), Math.min(y + h + 4, Math.max(y - 4, height(v)))));
  ctx.lineWidth = width * 1.5;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = t.ink;
  ctx.stroke();
  // Shaded down to the middle line, or to the floor.
  ctx.lineTo(x + w, kind === 'shape' ? height(0) : y + h);
  ctx.lineTo(x, kind === 'shape' ? height(0) : y + h);
  ctx.closePath();
  const alpha = ctx.globalAlpha;
  ctx.globalAlpha = alpha * 0.16;
  ctx.fillStyle = t.ink;
  ctx.fill();
  ctx.globalAlpha = alpha;
  ctx.lineJoin = 'miter';
}

/** The last couple of seconds of real output, newest at the right. */
function drawTrace(ctx: Ctx, live: Live, mover: boolean, off: boolean, x: number, y: number, w: number, h: number, t: Tints) {
  const rows = live.rows!;
  const count = rows.length / 2;
  const each = 7;
  const step = 1.5;
  const newest = Math.floor(((live.head ?? 0) - 1) / each) * each;
  // A mover's 0 to 1 fills the space; sound is drawn around the middle, on one scale everywhere.
  const height = (v: number) => (mover ? y + h * (0.94 - 0.88 * Math.min(1, Math.max(0, v))) : y + h / 2 - Math.min(0.48, Math.max(-0.48, v * 0.75)) * h);
  ctx.fillStyle = t.ink;
  let [below, above] = [-Infinity, Infinity];
  for (let s = 0; s * step < w; s++) {
    let [low, high] = [Infinity, -Infinity];
    for (let q = 0; q < each; q++) {
      const r = (((newest - s * each - q) % count) + count) % count * 2;
      low = Math.min(low, rows[r]!); high = Math.max(high, rows[r + 1]!);
    }
    if (off) low = high = 0;
    const [a, b] = [height(Math.max(high, below)), height(Math.min(low, above))];
    [below, above] = [low, high];
    ctx.fillRect(x + w - (s + 1) * step, a - 0.7, step, b - a + 1.4);
  }
}

/** Lines out to the ports nothing is plugged into, and the text beside the symbol. */
export function drawExtras(ctx: Ctx, p: Patch, b: Block, c: Colors, width: number, used: (port: Port) => boolean, text: boolean) {
  ctx.lineWidth = width;
  for (const port of portsOf(b)) {
    if (used(port)) continue;
    ctx.strokeStyle = ctx.fillStyle = c.line;
    // The gain triangle's lower edge is higher than the multiplier circle's.
    const tip = b.type === 'multiply' && port.below ? { x: port.tip.x, y: b.y + 13 } : port.tip;
    ctx.beginPath(); ctx.moveTo(tip.x, tip.y); ctx.lineTo(port.tail.x, port.tail.y); ctx.stroke();
    if (port.input !== null) arrow(ctx, port.tail, tip);
  }
  if (!text) return;
  ctx.font = `11px ${MONO}`;
  ctx.textBaseline = 'middle';
  for (const l of labelsOf(p, b)) {
    ctx.textAlign = l.align === 'center' ? 'center' : (l.align === 'left') !== b.flip ? 'left' : 'right';
    ctx.fillStyle = l.tone === 'warn' ? c.accent : l.tone === 'dim' ? c.dim : c.line;
    ctx.fillText(l.text, b.x + (b.flip ? -l.x : l.x), b.y + l.y);
  }
  ctx.textAlign = 'left';
}
