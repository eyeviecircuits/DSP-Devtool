// Drives the built app with real touch events, the way a finger would.
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { CDPSession, Page } from '@playwright/test';

type XY = { x: number; y: number };
const W = 208;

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
/** Screen position of an input (by row) or, with row null, the output. */
async function port(page: Page, id: number, row: number | null): Promise<XY> {
  const [p, v] = [await patch(page), await view(page)];
  const b = p.blocks[id];
  const at = row === null ? { x: b.x + W, y: b.y + 22 } : { x: b.x, y: b.y + 44 + 44 * row + 22 };
  return { x: at.x * v.z + v.x, y: at.y * v.z + v.y };
}
async function open(page: Page) {
  await page.goto('./');
  await page.waitForSelector('body[data-ready]');
}

let finger: Finger;
test.beforeEach(async ({ page, context }) => {
  finger = new Finger(await context.newCDPSession(page));
  await open(page);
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
  const p1 = await port(page, 2, null);
  await finger.drag({ x: p1.x - 100, y: p1.y }, { x: p1.x - 60, y: p1.y + 50 });
  const moved = await patch(page);
  expect(moved.blocks[2].x - before.blocks[2].x).toBe(40);
  expect(moved.blocks[2].y - before.blocks[2].y).toBe(50);
  const cables = async () => Object.values<any>((await patch(page)).cables).map((c) => `${c.from}>${c.input}`);
  await finger.drag(await port(page, 1, null), await port(page, 2, 0));
  expect(await cables()).toEqual(['1>a']);
  await finger.drag(await port(page, 2, 0), await port(page, 2, 1)); // move its end from a to b
  expect(await cables()).toEqual(['1>b']);
  await finger.drag(await port(page, 2, 1), { x: 300, y: 740 }); // drop it on nothing
  expect(await cables()).toEqual([]);
  const tap = async (at: XY) => page.touchscreen.tap(at.x, at.y);
  await tap(await port(page, 1, null));
  await tap(await port(page, 2, 0));
  expect(await cables()).toEqual(['1>a']);
  await finger.drag(await port(page, 3, null), await port(page, 2, 0));
  expect(await cables()).toEqual(['3>a']);
  const head = await port(page, 2, null);
  await tap({ x: head.x - 100, y: head.y });
  await page.getByRole('button', { name: 'Delete block' }).tap();
  expect(Object.keys((await patch(page)).blocks)).toEqual(['1', '3']);
  expect(await cables()).toEqual([]);
});

test('drag a block in from the palette', async ({ page }) => {
  const box = (await page.locator('#palette').getByRole('button', { name: 'Hold' }).boundingBox())!;
  await finger.drag({ x: box.x + 40, y: box.y + 20 }, { x: 600, y: 400 });
  const p = await patch(page);
  expect(Object.values<any>(p.blocks).map((b) => b.type)).toEqual(['hold']);
  expect(await port(page, 1, null)).toEqual({ x: 600 + W / 2, y: 400 });
});

test('two fingers pan and zoom, and never move a block', async ({ page }) => {
  await add(page, 'Add');
  const p = await patch(page);
  const at = await port(page, 1, null);
  const c = { x: at.x - 100, y: at.y };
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
  const a = await port(page, 1, 1);
  await page.touchscreen.tap(a.x + 100, a.y); // the time row
  for (const k of ['2', '4', '0', '.', '5', 'ok']) await page.locator('.keypad').getByRole('button', { name: k, exact: true }).tap();
  const num = async (k: string) => (await patch(page)).blocks[1].numbers[k];
  expect(await num('time')).toBe(240.5);
  const drag = async (place: number, up: number) => {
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
  await page.locator('.keypad').getByRole('button', { name: '0', exact: true }).tap();
  await page.locator('.keypad').getByRole('button', { name: 'ok' }).tap();
  await expect(page.locator('#panel')).toContainText('whole number');
  expect(await num('max')).toBe(8000);
  await page.getByRole('button', { name: 'Undo' }).tap();
  expect(await num('max')).toBe(48000);
});

test('pots, toggles and switches', async ({ page }) => {
  await add(page, 'Pot');
  const at = await port(page, 1, null);
  await page.touchscreen.tap(at.x - 100, at.y);
  const s = (await page.locator('.slider').boundingBox())!;
  await finger.drag({ x: s.x + 5, y: s.y + 20 }, { x: s.x + s.width / 2, y: s.y + 20 });
  expect((await patch(page)).pots[0]).toBeCloseTo(0.5, 2);
  await page.locator('.choices').getByRole('button', { name: '3' }).tap();
  expect((await patch(page)).blocks[1].switches.index).toBe('3');
});

test('every control is at least 44 pt', async ({ page }) => {
  for (const type of ['Delay', 'Pot', 'Curve']) {
    await add(page, type);
    await page.evaluate(() => { const c = (window as any).patcher; const ids = Object.keys(c.store.patch.blocks); c.canvas.select({ kind: 'block', id: Number(ids.at(-1)) }); });
    const row = page.locator('.number-row').first();
    await row.tap();
    const small = await page.evaluate(() => [...document.querySelectorAll('button, .column, .slider, #name')]
      .map((e) => ({ t: e.textContent, r: e.getBoundingClientRect() }))
      .filter(({ r }) => r.width && (r.width < 44 || r.height < 44)).map(({ t, r }) => `${t} ${r.width}x${r.height}`));
    expect(small).toEqual([]);
    await page.getByRole('button', { name: 'close' }).tap();
  }
});

test('autosave survives closing, with undo history; files round-trip', async ({ page, context }) => {
  await add(page, 'Add');
  await add(page, 'Delay');
  await finger.drag(await port(page, 1, null), await port(page, 2, 0));
  const p = await patch(page);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save' }).tap();
  const file = await (await download).path();
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ format: 'dsp-patcher', version: 1 });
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
  await add(other, 'Add');
  await other.close();
  await page.reload();
  await page.waitForSelector('body[data-ready]');
  expect(await patch(page)).toEqual(p);
});
