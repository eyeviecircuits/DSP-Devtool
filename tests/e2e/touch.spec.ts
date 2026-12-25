// Drives the built app with real touch events, the way a finger would.
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { CDPSession, Page } from '@playwright/test';

type XY = { x: number; y: number };

class Finger {
  constructor(private cdp: CDPSession) {}
  /** Come to rest before lifting. Chromium swallows a tap that follows a flick, before the page sees it. */
  private async lift(at: XY[]) {
    await new Promise((r) => setTimeout(r, 120));
    await this.touch('touchMove', at);
    await this.touch('touchEnd', []);
  }
  async touch(type: 'touchStart' | 'touchMove' | 'touchEnd', points: XY[]) {
    await this.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) });
  }
  async drag(a: XY, b: XY, steps = 6) {
    await this.touch('touchStart', [a]);
    for (let i = 1; i <= steps; i++) await this.touch('touchMove', [{ x: a.x + (b.x - a.x) * i / steps, y: a.y + (b.y - a.y) * i / steps }]);
    await this.lift([b]);
  }
  async pinch(a: [XY, XY], b: [XY, XY], steps = 6) {
    await this.touch('touchStart', [a[0]]);
    await this.touch('touchStart', a);
    const mix = (p: XY, q: XY, t: number) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    for (let i = 1; i <= steps; i++) await this.touch('touchMove', [mix(a[0], b[0], i / steps), mix(a[1], b[1], i / steps)]);
    await this.lift(b);
  }
}

const patch = (page: Page) => page.evaluate(() => (window as any).patcher.store.patch);
const view = (page: Page) => page.evaluate(() => (window as any).patcher.canvas.view);
const add = (page: Page, name: string) => page.locator('#palette').getByRole('button', { name, exact: true }).tap();
const port = (page: Page, id: number, row: number | null): Promise<XY> =>
  page.evaluate(([i, r]) => (window as any).patcher.port(i, r), [id, row] as const);
/** Screen position of a block's middle. */
const middle = (page: Page, id: number): Promise<XY> =>
  page.evaluate((i) => { const { store, canvas } = (window as any).patcher; return canvas.toScreen(store.patch.blocks[i]); }, id);
/** Put blocks at exact places, in grid steps, without counting on where new ones land. */
const place = (page: Page, at: Record<number, [number, number]>) => page.evaluate((where) => {
  const { store, canvas } = (window as any).patcher;
  const p = structuredClone(store.patch);
  for (const [id, [x, y]] of Object.entries(where)) Object.assign(p.blocks[id], { x: x * 22, y: y * 22 });
  store.commit(p);
  canvas.setView({ x: 100, y: 200, z: 1 });
}, at);
async function open(page: Page) {
  await page.goto('./');
  await page.waitForSelector('body[data-ready]');
}

let finger: Finger;
test.beforeEach(async ({ page, context }) => {
  finger = new Finger(await context.newCDPSession(page));
  await open(page);
  await page.locator('#palette').getByRole('button', { name: 'parts' }).tap();
});

test('20 blocks and a feedback loop by touch, then undo to empty and redo', async ({ page }) => {
  const types = ['In', 'Out', 'Delay', 'Add', 'Multiply', 'Curve', 'Smooth', 'Ramp', 'Noise', 'Compare', 'Hold', 'Pot', 'Toggle',
    'Add', 'Add', 'Multiply', 'Delay', 'Smooth', 'Pot', 'Add'];
  for (const [i, t] of types.entries()) {
    await add(page, t);
    if (i % 4 === 3) await page.getByRole('button', { name: 'Fit' }).tap();
  }
  await page.getByRole('button', { name: 'Fit' }).tap();
  const join = async (from: number, to: number, row: number) => finger.drag(await port(page, from, null), await port(page, to, row));
  await join(1, 4, 0); // In > Add a
  await join(4, 14, 0); // Add > Add
  await join(14, 4, 1); // closes a loop
  await join(4, 3, 0); // Add > Delay signal
  await join(3, 5, 0); // Delay > Multiply
  await join(5, 2, 0); // Multiply > Out
  const p = await patch(page);
  expect(Object.keys(p.blocks)).toHaveLength(20);
  expect(Object.values<any>(p.cables).map((c) => [c.from, c.to, c.input, c.loopDelay])).toEqual([
    [1, 4, 'a', false], [4, 14, 'a', false], [14, 4, 'b', true], [4, 3, 'signal', false], [3, 5, 'a', false], [5, 2, 'signal', false],
  ]);
  const undo = page.getByRole('button', { name: 'Undo' });
  for (let i = 0; i < 26; i++) await undo.tap();
  await expect(undo).toBeDisabled();
  expect(await patch(page)).toMatchObject({ blocks: {}, cables: {} });
  for (let i = 0; i < 26; i++) await page.getByRole('button', { name: 'Redo' }).tap();
  expect(await patch(page)).toEqual(p);
});

test('move, pick up a cable, replace a cable, tap-tap connect, delete', async ({ page }) => {
  await add(page, 'Noise');
  await add(page, 'Add');
  await add(page, 'Ramp');
  const before = await patch(page);
  const p1 = await middle(page, 2);
  await finger.drag(p1, { x: p1.x + 40, y: p1.y + 50 });
  const moved = await patch(page);
  expect(moved.blocks[2].x - before.blocks[2].x).toBe(44);
  expect(moved.blocks[2].y - before.blocks[2].y).toBe(44);
  await place(page, { 1: [2, 2], 2: [14, 6], 3: [2, 12] });
  const cables = async () => Object.values<any>((await patch(page)).cables).map((c) => `${c.from}>${c.input}`);
  await finger.drag(await port(page, 1, null), await port(page, 2, 0));
  expect(await cables()).toEqual(['1>a']);
  await finger.drag(await port(page, 2, 0), await port(page, 2, 1)); // move its end from a to b
  expect(await cables()).toEqual(['1>b']);
  await finger.drag(await port(page, 2, 1), { x: 1100, y: 120 }); // drop it on nothing
  expect(await cables()).toEqual([]);
  const tap = async (at: XY) => page.touchscreen.tap(at.x, at.y);
  await tap(await port(page, 1, null));
  await tap(await port(page, 2, 0));
  expect(await cables()).toEqual(['1>a']);
  await finger.drag(await port(page, 3, null), await port(page, 2, 0));
  expect(await cables()).toEqual(['3>a']);
  await tap(await middle(page, 2));
  await page.getByRole('button', { name: 'Delete block' }).tap();
  expect(Object.keys((await patch(page)).blocks)).toEqual(['1', '3']);
  expect(await cables()).toEqual([]);
});

test('drag a block in from the palette', async ({ page }) => {
  const box = (await page.locator('#palette').getByRole('button', { name: 'Hold' }).boundingBox())!;
  await finger.drag({ x: box.x + 40, y: box.y + 20 }, { x: 600, y: 400 });
  const p = await patch(page);
  expect(Object.values<any>(p.blocks).map((b) => b.type)).toEqual(['hold']);
  const at = await middle(page, 1);
  expect(Math.hypot(at.x - 600, at.y - 400)).toBeLessThan(16); // the nearest grid point
});

test('dropping a block on a wire puts it in series', async ({ page }) => {
  for (const t of ['In', 'Out', 'Multiply', 'Add']) await add(page, t);
  await place(page, { 1: [0, 0], 2: [30, 0], 3: [5, 10], 4: [12, 10] });
  await finger.drag(await port(page, 1, null), await port(page, 2, 0));
  const wires = async () => Object.values<any>((await patch(page)).cables).map((c) => `${c.from}>${c.to}.${c.input}`).sort();
  const [a, b] = [await port(page, 1, null), await port(page, 2, 0)];
  const on = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + 5 }); // a little off the line
  await finger.drag(await middle(page, 3), on(0.25)); // one already on the canvas
  expect(await wires()).toEqual(['1>3.a', '3>2.signal']);
  const box = (await page.locator('#palette').getByRole('button', { name: 'Delay' }).boundingBox())!;
  await finger.drag({ x: box.x + 20, y: box.y + 20 }, on(0.75)); // one straight from the palette
  expect(await wires()).toEqual(['1>3.a', '3>5.signal', '5>2.signal']);
  await page.getByRole('button', { name: 'Undo' }).tap(); // one step
  expect(await wires()).toEqual(['1>3.a', '3>2.signal']);
  await finger.drag(await middle(page, 3), { x: 400, y: 500 }); // a wired block only moves
  expect(await wires()).toEqual(['1>3.a', '3>2.signal']);
});

test('flip, and move a cable by hand', async ({ page }) => {
  await add(page, 'Noise');
  await add(page, 'Smooth');
  await place(page, { 1: [0, 0], 2: [20, 6] });
  await finger.drag(await port(page, 1, null), await port(page, 2, 0));
  const route = async () => page.evaluate(() => (window as any).patcher.canvas.routes.get(1).points);
  const auto = await route();
  const bend = await page.evaluate(() => { const { canvas } = (window as any).patcher; const [, q, r] = canvas.routes.get(1).points; return canvas.toScreen({ x: q.x, y: (q.y + r.y) / 2 }); });
  await finger.drag(bend, { x: bend.x + 66, y: bend.y });
  expect((await patch(page)).cables[1].route).toEqual([auto[1].x + 66]);
  await page.touchscreen.tap(bend.x + 66, bend.y);
  await page.getByRole('button', { name: 'Route automatically' }).tap();
  expect(await route()).toEqual(auto);
  const m = await middle(page, 2);
  await page.touchscreen.tap(m.x, m.y);
  const left = await port(page, 2, 0);
  await page.getByRole('button', { name: 'Flip' }).tap();
  expect((await patch(page)).blocks[2].flip).toBe(true);
  expect((await port(page, 2, 0)).x).toBeGreaterThan(left.x);
});

test('a version 1 autosave opens, and its undo history still works', async ({ page }) => {
  await page.evaluate(() => new Promise<void>((ok) => {
    const old = (id: number, x: number) => ({ id, type: 'add', x, y: 0, numbers: { a: 0, b: id }, switches: {} });
    const r = indexedDB.open('dsp-patcher', 1);
    r.onsuccess = () => {
      const t = r.result.transaction(['state', 'history'], 'readwrite');
      const none = { cables: [] };
      t.objectStore('history').put({ blocks: [[1, null, old(1, 0)]], ...none }, 0);
      t.objectStore('history').put({ blocks: [[1, old(1, 0), old(1, 300)]], ...none }, 1);
      t.objectStore('state').put({ cursor: 2, file: { format: 'dsp-patcher', version: 1, name: 'old', blocks: [old(1, 300)], cables: [], pots: Array(8).fill(0), toggles: Array(4).fill(0) } }, 'main');
      t.oncomplete = () => ok();
    };
  }));
  for (const visit of [1, 2]) { // the second time it is already version 2
    await page.reload();
    await page.waitForSelector('body[data-ready]');
    expect((await patch(page)).blocks[1], `visit ${visit}`).toMatchObject({ x: 374, y: 44, flip: false, numbers: { b: 1 } });
  }
  await page.getByRole('button', { name: 'Undo' }).tap();
  expect((await patch(page)).blocks[1]).toMatchObject({ x: 88, y: 44, flip: false });
  await page.getByRole('button', { name: 'Undo' }).tap();
  expect((await patch(page)).blocks).toEqual({});
});

test('swiping the bottom row scrolls it instead of picking something up', async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 820 });
  await page.locator('#palette').getByRole('button', { name: 'effects' }).tap();
  await finger.drag({ x: 500, y: 760 }, { x: 250, y: 750 });
  expect(await page.locator('.strip').evaluate((e) => e.scrollLeft)).toBeGreaterThan(200);
  expect((await patch(page)).blocks).toEqual({});
});

test('two fingers pan and zoom, and never move a block', async ({ page }) => {
  await add(page, 'Add');
  const p = await patch(page);
  const c = await middle(page, 1);
  const v0 = await view(page);
  await finger.pinch([c, { x: c.x + 100, y: c.y }], [{ x: c.x + 30, y: c.y + 40 }, { x: c.x + 130, y: c.y + 40 }]);
  const v1 = await view(page);
  expect(v1.z).toBeCloseTo(v0.z, 5);
  expect([v1.x - v0.x, v1.y - v0.y].map(Math.round)).toEqual([30, 40]);
  await finger.pinch([c, { x: c.x + 100, y: c.y }], [{ x: c.x - 50, y: c.y }, { x: c.x + 150, y: c.y }]);
  expect((await view(page)).z).toBeCloseTo(v0.z * 2, 5);
  expect(await patch(page)).toEqual(p);
});

test('numbers by keypad and by digit, stopping at real limits', async ({ page }) => {
  await add(page, 'Delay');
  const a = await middle(page, 1);
  await page.touchscreen.tap(a.x, a.y);
  await page.locator('[data-key="time"]').tap(); // opens the keypad
  for (const k of ['2', '4', '0', '.', '5', 'ok']) await page.locator('#keypad').getByRole('button', { name: k, exact: true }).tap();
  const num = async (k: string) => (await patch(page)).blocks[1].numbers[k];
  expect(await num('time')).toBe(240.5);
  const drag = async (place: number, up: number) => {
    await page.locator(`[data-place="${place}"]`).scrollIntoViewIfNeeded();
    const b = (await page.locator(`[data-place="${place}"]`).boundingBox())!;
    const m = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    await finger.drag(m, { x: m.x, y: m.y - up });
  };
  await drag(-1, 48);
  expect(await num('time')).toBe(240.8);
  await drag(2, -80);
  expect(await num('time')).toBe(-259.2); // inputs have no range limit
  await expect(page.locator('#panel')).toContainText('held at min 1 smp');
  await page.locator('[data-key="max"]').tap();
  await drag(4, -200);
  expect(await num('max')).toBe(8000);
  await expect(page.locator('#memory')).toHaveText('delay memory 31.25 KB of 512 KB, shared');
  await page.locator('#keypad').getByRole('button', { name: '0', exact: true }).tap();
  await page.locator('#keypad').getByRole('button', { name: 'ok' }).tap();
  await expect(page.locator('#keypad')).toContainText('whole number');
  expect(await num('max')).toBe(8000);
  await page.getByRole('button', { name: 'Undo' }).tap();
  expect(await num('max')).toBe(48000);
});

test('pots, toggles and switches', async ({ page }) => {
  await add(page, 'Pot');
  const at = await middle(page, 1);
  await page.touchscreen.tap(at.x, at.y);
  await page.locator('.slider').scrollIntoViewIfNeeded();
  const s = (await page.locator('.slider').boundingBox())!;
  await finger.drag({ x: s.x + 5, y: s.y + 20 }, { x: s.x + s.width / 2, y: s.y + 20 });
  expect((await patch(page)).pots[0]).toBeCloseTo(0.5, 2);
  await page.locator('.choices').getByRole('button', { name: '3' }).tap();
  expect((await patch(page)).blocks[1].switches.index).toBe('3');
});

test('the curve editor: draw, points, formula', async ({ page }) => {
  await add(page, 'Curve');
  const at = await middle(page, 1);
  await page.touchscreen.tap(at.x, at.y);
  await page.getByRole('button', { name: 'Edit shape' }).tap();
  const shape = async () => (await patch(page)).blocks[1].shape;
  const plot = (await page.locator('#curve canvas').boundingBox())!;
  const on = (u: number, v: number) => ({ x: plot.x + 14 + u * (plot.width - 28), y: plot.y + 14 + (1 - v) * (plot.height - 28) });
  const undo = () => page.getByRole('button', { name: 'Undo' }).tap();

  await finger.drag(on(0.5, 0.9), on(0.6, 0.8)); // adds a point and drags it
  expect((await shape()).points).toHaveLength(3);
  expect((await shape()).points[1][0]).toBeCloseTo(0.6, 2);
  expect((await shape()).points[1][1]).toBeCloseTo(0.8, 2);
  await finger.drag(on(1, 1), on(0.5, 0.2)); // an end only moves up and down
  expect((await shape()).points[2][0]).toBe(1);
  expect((await shape()).points[2][1]).toBeCloseTo(0.2, 2);
  await undo();
  const p = on(0.6, 0.8);
  await page.touchscreen.tap(p.x, p.y);
  await page.getByRole('button', { name: 'Delete point' }).tap();
  expect((await shape()).points).toEqual([[0, 0], [1, 1]]);

  await page.getByRole('button', { name: 'Draw' }).tap();
  await finger.drag(on(0.25, 0.75), on(0.75, 0.75), 10);
  const { values } = await shape();
  expect(values).toHaveLength(1024);
  expect([0, 0.2, 0.3, 0.7, 0.8, 1].map((u) => Math.round(values[Math.round(u * 1023)] * 100) / 100)).toEqual([0, 0.2, 0.75, 0.75, 0.8, 1]);
  await undo();
  expect((await shape()).kind).toBe('points'); // the stroke was one step

  await page.getByRole('button', { name: 'Formula' }).tap();
  await page.getByLabel('Formula').fill('sin(2*pi*x');
  await expect(page.locator('#curve')).toContainText('expected )');
  await page.getByLabel('Formula').fill('sin(2*pi*x)');
  await page.getByLabel('Formula').press('Enter');
  expect(await shape()).toEqual({ kind: 'formula', text: 'sin(2*pi*x)' });
  await undo();
  expect((await shape()).kind).toBe('points');
  await page.getByRole('button', { name: 'Done' }).tap();
  await expect(page.locator('#curve')).toBeHidden();
});

test('every control is at least 44 pt', async ({ page }) => {
  for (const type of ['Delay', 'Pot', 'Curve']) {
    await add(page, type);
    await page.evaluate(() => { const c = (window as any).patcher; const ids = Object.keys(c.store.patch.blocks); c.canvas.select({ kind: 'block', id: Number(ids.at(-1)) }); });
    await page.locator('.number').first().tap();
    if (type === 'Curve') await page.getByRole('button', { name: 'Edit shape' }).tap();
    const small = await page.evaluate(() => [...document.querySelectorAll('button, .column, .slider, #name')]
      .map((e) => ({ t: e.textContent, r: e.getBoundingClientRect() }))
      .filter(({ r }) => r.width && (r.width < 43.99 || r.height < 43.99)).map(({ t, r }) => `${t} ${r.width}x${r.height}`));
    expect(small).toEqual([]);
    await page.getByRole('button', { name: 'close' }).tap();
  }
});

test('groups: select, name, open, edit, reuse, undo', async ({ page }) => {
  for (const t of ['In', 'Delay', 'Multiply', 'Out']) await add(page, t);
  await place(page, { 1: [0, 0], 2: [10, 0], 3: [18, 0], 4: [28, 0] });
  await finger.drag(await port(page, 1, null), await port(page, 2, 0));
  await finger.drag(await port(page, 2, null), await port(page, 3, 0));
  await finger.drag(await port(page, 3, null), await port(page, 4, 0));
  const [a, b] = [await middle(page, 2), await middle(page, 3)];
  await finger.drag({ x: a.x - 40, y: a.y - 90 }, { x: b.x + 30, y: b.y + 60 }); // a box around both
  await page.getByRole('button', { name: 'Make group' }).tap();
  await page.getByLabel('Name this group').fill('later');
  await page.getByRole('button', { name: 'OK' }).tap();
  let p = await patch(page);
  expect(Object.values<any>(p.blocks).map((k) => k.type)).toEqual(['in', 'out', 'group']);
  expect(p.blocks[5].ports.map((n: any) => n.label)).toEqual(['in']);

  await page.getByRole('button', { name: 'Look inside' }).tap();
  await expect(page.locator('#crumbs')).toContainText('later');
  expect(Object.values<any>((await patch(page)).blocks).map((k) => k.type)).toEqual(['delay', 'multiply', 'gin', 'gout']);
  await page.waitForTimeout(100);
  const d = await middle(page, 2);
  await page.touchscreen.tap(d.x, d.y);
  await page.getByRole('button', { name: 'Make input' }).tap(); // Delay time
  await page.getByRole('button', { name: 'Back' }).tap();
  p = await patch(page);
  expect(p.blocks[5].ports.map((n: any) => n.label)).toEqual(['in', 'time']);

  await page.locator('#palette').getByRole('button', { name: 'effects' }).tap();
  await page.locator('#palette').getByRole('button', { name: 'later' }).tap(); // from the library
  p = await patch(page);
  expect(Object.values<any>(p.blocks).filter((k) => k.type === 'group')).toHaveLength(2);
  expect(Object.keys(p.groups)).toHaveLength(2); // the library still has it without the new input
  await page.reload();
  await page.waitForSelector('body[data-ready]');
  await expect(page.locator('#palette').getByRole('button', { name: 'later' })).toBeVisible();
  const undo = page.getByRole('button', { name: 'Undo' });
  while (await undo.isEnabled()) await undo.tap();
  expect(await patch(page)).toMatchObject({ blocks: {}, groups: {} });
});

test('effects: tap to build a line, slide, switch off, swap, look inside', async ({ page }) => {
  await page.locator('#palette').getByRole('button', { name: 'effects' }).tap();
  const tap = (name: string) => page.locator('#palette').getByRole('button', { name, exact: true }).tap();
  const line = async () => {
    const p = await patch(page);
    const names: string[] = [];
    let at = Object.values<any>(p.blocks).find((b) => b.type === 'out').id;
    for (let k = 0; k < 9; k++) {
      const b = p.blocks[at];
      names.unshift(b.title ?? b.type);
      const main = b.type === 'group' ? b.ports.find((n: any) => !n.slider)?.key : 'signal';
      const c = Object.values<any>(p.cables).find((q) => q.to === at && q.input === main);
      if (!c) break;
      at = c.from;
    }
    return names;
  };
  await tap('drive');
  await tap('delay');
  expect(await line()).toEqual(['in', 'drive', 'delay', 'out']);
  const id = async (title: string) => Object.values<any>((await patch(page)).blocks).find((b) => b.title === title)?.id;
  const slider = async (title: string, label: string) => page.evaluate(([t, l]) => {
    const { store, canvas } = (window as any).patcher;
    const b = Object.values<any>(store.patch.blocks).find((k) => k.title === t);
    const { box, key } = (window as any).patcher.sliders(b.id).find((s: any) => s.label === l);
    return { a: canvas.toScreen({ x: box.x0, y: (box.y0 + box.y1) / 2 }), z: canvas.toScreen({ x: box.x1, y: (box.y0 + box.y1) / 2 }), key };
  }, [title, label]);
  const time = await slider('delay', 'time');
  await finger.drag({ x: time.a.x + 30, y: time.a.y }, { x: time.a.x + (time.z.x - time.a.x) * 0.25, y: time.a.y });
  expect((await patch(page)).blocks[await id('delay')].numbers[time.key]).toBeCloseTo(0.25, 1);

  // Something that moves a slider: an lfo onto the drive's tone.
  await tap('lfo');
  await page.getByRole('button', { name: 'Fit' }).tap();
  const [lfo, drive] = [await id('lfo'), await id('drive')];
  await finger.drag(await port(page, lfo, null), await port(page, drive, 2));
  expect(Object.values<any>((await patch(page)).cables).find((c) => c.from === lfo)).toMatchObject({ to: drive });

  const m = await middle(page, drive);
  await page.touchscreen.tap(m.x, m.y);
  await page.getByRole('button', { name: 'Turn off' }).tap();
  expect((await patch(page)).blocks[drive].off).toBe(true);
  // Drag fold onto the drive to swap it. The lfo's cable has no matching slider there and goes.
  await page.locator('#palette').getByRole('button', { name: 'fold' }).scrollIntoViewIfNeeded();
  const f = (await page.locator('#palette').getByRole('button', { name: 'fold' }).boundingBox())!;
  await page.waitForTimeout(400);
  await finger.drag({ x: f.x + 20, y: f.y + 20 }, await middle(page, drive), 10);
  expect(await line()).toEqual(['in', 'fold', 'delay', 'out']);

  const d = await middle(page, await id('delay'));
  await page.touchscreen.tap(d.x, d.y);
  await page.getByRole('button', { name: 'Look inside' }).tap();
  expect(Object.values<any>((await patch(page)).blocks).map((b) => b.type)).toContain('delay');
  await page.getByRole('button', { name: 'Back' }).tap();
  await page.locator('#palette').getByRole('button', { name: '+ new' }).tap();
  await page.getByLabel('Name your block').fill('mine');
  await page.getByRole('button', { name: 'OK' }).tap();
  expect(Object.values<any>((await patch(page)).blocks).map((b) => b.type)).toEqual(['gin', 'gout']);
  await page.getByRole('button', { name: 'Back' }).tap();
  expect(await line()).toEqual(['in', 'fold', 'delay', 'mine', 'out']);
});

test('snapshots and mutate', async ({ page }) => {
  await add(page, 'Smooth');
  await page.evaluate(() => { const { store } = (window as any).patcher; const p = structuredClone(store.patch); p.blocks[1].numbers.amount = 100; store.commit(p); });
  const amount = async () => (await patch(page)).blocks[1].numbers.amount;
  await page.getByRole('button', { name: 'Keep' }).tap();
  const chip = page.locator('#deck .chip').first();
  await expect(chip).toHaveClass(/on/);
  await page.getByRole('button', { name: 'Mutate', exact: true }).tap();
  expect(await amount()).not.toBe(100);
  await expect(chip).not.toHaveClass(/on/);
  await chip.tap();
  expect(await amount()).toBe(100);
  await page.getByRole('button', { name: 'Undo' }).tap(); // back to the mutation
  expect(await amount()).not.toBe(100);
  await page.reload();
  await page.waitForSelector('body[data-ready]');
  await chip.tap();
  expect(await amount()).toBe(100);
  await page.getByRole('button', { name: 'Forget' }).tap();
  await expect(chip).toHaveCount(0);
});

test('two pots at once', async ({ page }) => {
  await add(page, 'Pot');
  await add(page, 'Pot');
  const [a, b] = [(await page.getByLabel('pot 1').boundingBox())!, (await page.getByLabel('pot 2').boundingBox())!];
  const at = (r: typeof a, k: number) => ({ x: r.x + r.width * k, y: r.y + 20 });
  await finger.touch('touchStart', [at(a, 0.1)]);
  await finger.touch('touchStart', [at(a, 0.1), at(b, 0.1)]);
  await finger.touch('touchMove', [at(a, 0.75), at(b, 0.25)]);
  await finger.touch('touchEnd', []);
  const { pots } = await patch(page);
  expect(pots[0]).toBeCloseTo(0.75, 1);
  expect(pots[1]).toBeCloseTo(0.25, 1);
});

test('autosave survives closing, with undo history; files round-trip', async ({ page, context }) => {
  await add(page, 'Add');
  await add(page, 'Delay');
  await finger.drag(await port(page, 1, null), await port(page, 2, 0));
  const p = await patch(page);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save' }).tap();
  const file = await (await download).path();
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ format: 'dsp-patcher', version: 6 });
  await page.close();

  const again = await context.newPage();
  await open(again);
  expect(await patch(again)).toEqual(p);
  for (let i = 0; i < 3; i++) await again.getByRole('button', { name: 'Undo' }).tap();
  expect((await patch(again)).blocks).toEqual({});
  await again.locator('#picker').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: await readFile(file) });
  await expect.poll(() => patch(again)).toEqual(p);
  await again.getByRole('button', { name: 'Undo' }).tap(); // opening is undoable too
  expect((await patch(again)).blocks).toEqual({});
  await again.locator('#picker').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await expect(again.locator('#messages')).toContainText("Couldn't open bad.json");
});

test('opens offline from a subfolder', async ({ page, context }) => {
  await expect(page.locator('#state')).toContainText('offline ready');
  await add(page, 'Hold');
  const p = await patch(page);
  await page.close();
  await context.setOffline(true);
  const again = await context.newPage();
  await open(again);
  await expect(again.locator('#state')).toContainText('autosave on');
  expect(await patch(again)).toEqual(p);
});

test('a second tab shows the patch but does not save over the first', async ({ page, context }) => {
  await add(page, 'Hold');
  const p = await patch(page);
  const other = await context.newPage();
  await open(other);
  expect(await patch(other)).toEqual(p);
  await expect(other.locator('#messages')).toContainText('open in another tab');
  await other.locator('#palette').getByRole('button', { name: 'parts' }).tap();
  await add(other, 'Add');
  await other.close();
  await page.reload();
  await page.waitForSelector('body[data-ready]');
  expect(await patch(page)).toEqual(p);
});
