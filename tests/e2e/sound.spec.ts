// Plays real audio through the built app and listens to what comes out.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

/** A 16-bit WAV. */
function wav(rate: number, channels: number, frames: number, f: (i: number, ch: number) => number): Buffer {
  const b = Buffer.alloc(44 + frames * channels * 2);
  b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(channels, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * channels * 2, 28); b.writeUInt16LE(channels * 2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(b.length - 44, 40);
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) b.writeInt16LE(Math.round(f(i, c) * 32767), 44 + (i * channels + c) * 2);
  return b;
}
const steady = (v: number) => wav(48000, 1, 4800, () => v);

const load = (page: Page, name: string, buffer: Buffer) => page.locator('#wav-picker').setInputFiles({ name, mimeType: 'audio/wav', buffer });
/** Build a patch directly: this file tests sound, touch.spec.ts tests touch. */
async function setPatch(page: Page, blocks: [string, Record<string, number>?][], cables: [number, number, string, boolean?][]) {
  await page.locator('#palette').getByRole('button', { name: 'parts' }).tap();
  for (const [type] of blocks) await page.locator('#palette').getByRole('button', { name: type, exact: true }).tap();
  await page.evaluate(([bs, cs]) => {
    const { store } = (window as any).patcher;
    const p = structuredClone(store.patch);
    bs.forEach(([, n], i) => Object.assign(p.blocks[i + 1].numbers, n));
    cs.forEach(([from, to, input, loopDelay], i) => { p.cables[i + 1] = { id: i + 1, from, to, input, loopDelay: !!loopDelay }; });
    store.commit(p);
  }, [blocks, cables] as const);
}
/** The latest 2048 output samples. */
async function listen(page: Page): Promise<{ min: number; max: number }> {
  await page.waitForFunction(() => !!(window as any).patcher.player.node);
  return page.evaluate(async () => {
    const { player } = (window as any).patcher;
    const w = window as any;
    w.tap ??= (() => { const a = player.node.context.createAnalyser(); a.fftSize = 2048; player.node.connect(a); return a; })();
    await new Promise((r) => setTimeout(r, 150));
    const x = new Float32Array(2048);
    w.tap.getFloatTimeDomainData(x);
    return { min: Math.min(...x), max: Math.max(...x) };
  });
}
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).tap();
async function hear(page: Page, v: number) {
  await expect.poll(async () => { const { min, max } = await listen(page); return Math.max(Math.abs(min - v), Math.abs(max - v)); }).toBeLessThan(1e-4);
}

test.beforeEach(async ({ page }) => {
  await page.goto('./');
  await page.waitForSelector('body[data-ready]');
});

test('plays the loop, follows edits live, pauses and resumes', async ({ page }) => {
  await load(page, 'half.wav', steady(0.5));
  await expect(page.locator('#state')).toContainText('half.wav, 0.10 s');
  await setPatch(page, [['In'], ['Multiply', { b: 1 }], ['Out']], [[1, 2, 'a'], [2, 3, 'signal']]);
  await press(page, 'Play');
  await hear(page, 0.5);
  await page.evaluate(() => { const { store } = (window as any).patcher; const p = structuredClone(store.patch); p.blocks[2].numbers.b = -0.5; store.commit(p); });
  await hear(page, -0.25);
  await press(page, 'Undo');
  await hear(page, 0.5);
  await press(page, 'Pause');
  expect(await page.evaluate(() => (window as any).patcher.player.ctx.state)).toBe('suspended');
  await press(page, 'Undo'); // removes the cables while paused
  await press(page, 'Play');
  await hear(page, 0);
});

test('stereo at another rate is averaged and converted, and is remembered', async ({ page }) => {
  await load(page, 'st.wav', wav(44100, 2, 4410, (_, c) => (c ? 0.2 : 0.6)));
  const text = 'st.wav, 0.10 s, 2 channels averaged to mono, 44100 Hz converted to 48000';
  await expect(page.locator('#state')).toContainText(text);
  await setPatch(page, [['In'], ['Out']], [[1, 2, 'signal']]);
  await page.reload();
  await page.waitForSelector('body[data-ready]');
  await expect(page.locator('#state')).toContainText(text);
  await press(page, 'Play');
  // The converter ripples at the loop's edges, so look at the middle of the range.
  await expect.poll(async () => { const { min, max } = await listen(page); return Math.abs((min + max) / 2 - 0.4); }).toBeLessThan(0.05);
  await load(page, 'bad.wav', Buffer.from('not a wav at all'));
  await expect(page.locator('#messages')).toContainText('not a WAV');
});

test('the limiter holds -1 dBFS and says so', async ({ page }) => {
  await load(page, 'half.wav', steady(0.5));
  await setPatch(page, [['In'], ['Multiply', { b: 4 }], ['Out']], [[1, 2, 'a'], [2, 3, 'signal']]);
  await expect(page.locator('#limiter')).toBeHidden();
  await press(page, 'Play');
  await hear(page, 0.89125);
  await expect(page.locator('#limiter')).toHaveText('LIMITING +7.0 dB');
  await page.evaluate(() => { const { store } = (window as any).patcher; const p = structuredClone(store.patch); p.blocks[2].numbers.b = 1; store.commit(p); });
  await expect(page.locator('#limiter')).toBeHidden();
});

test('runaway feedback mutes, names the block, and resets', async ({ page }) => {
  await load(page, 'half.wav', steady(0.5));
  await setPatch(page, [['In'], ['Add'], ['Multiply', { b: 1.5 }], ['Out']],
    [[1, 2, 'a'], [2, 3, 'a'], [3, 2, 'b', true], [2, 4, 'signal']]);
  await press(page, 'Play');
  const bar = page.locator('#fault');
  await expect(bar).toContainText('MUTED: Multiply #3 went to NaN or infinity');
  await hear(page, 0);
  await page.evaluate(() => { const { store } = (window as any).patcher; const p = structuredClone(store.patch); p.blocks[3].numbers.b = -0.5; store.commit(p); });
  await bar.getByRole('button', { name: 'Reset' }).tap();
  await expect(bar).toBeHidden();
  await hear(page, 0.5 / 1.5);
});

test('pots move the sound, and the cables show it', async ({ page }) => {
  await load(page, 'half.wav', steady(0.5));
  await setPatch(page, [['In'], ['Multiply'], ['Out'], ['Pot'], ['Noise']], [[1, 2, 'a'], [4, 2, 'b'], [2, 3, 'signal']]);
  await press(page, 'Play');
  await hear(page, 0);
  await page.evaluate(() => { const { store, canvas } = (window as any).patcher; canvas.select({ kind: 'block', id: 4 }); void store; });
  await page.locator('.slider').scrollIntoViewIfNeeded();
  const s = (await page.locator('.slider').boundingBox())!;
  await page.touchscreen.tap(s.x + s.width - 0.5, s.y + 20);
  const pot = await page.evaluate(() => (window as any).patcher.store.patch.pots[0]);
  expect(pot).toBeGreaterThan(0.98);
  await hear(page, 0.5 * pot);
  const latest = (id: number) => page.evaluate((i) => {
    const { player } = (window as any).patcher;
    const rows = player.scope.get(i);
    const at = (player.scopeHead + 2047) % 2048;
    return [rows[at * 2], rows[at * 2 + 1]];
  }, id);
  const input = (await latest(1))[0];
  expect(input).toBeCloseTo(0.5, 4);
  await expect.poll(async () => (await latest(2))[0]).toBeCloseTo(input * pot, 6);
  const [low, high] = await latest(5);
  expect(low).toBeLessThan(-0.5);
  expect(high).toBeGreaterThan(0.5);
});

test('sound works with the server gone', async ({ page, context }) => {
  // A real server that really stops, since WebKit's simulated offline mode fails by itself.
  const types: Record<string, string> = { html: 'text/html', js: 'text/javascript', css: 'text/css', wasm: 'application/wasm', png: 'image/png' };
  const server = createServer(async (req, res) => {
    const path = new URL(req.url!, 'http://x').pathname.replace(/^\/sub\//, '') || 'index.html';
    try {
      const body = await readFile(join('dist', path));
      res.writeHead(200, { 'content-type': types[path.split('.').at(-1)!] ?? 'application/octet-stream' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/sub/`;
  await page.goto(url);
  await page.waitForSelector('body[data-ready]');
  await expect(page.locator('#state')).toContainText('offline ready');
  await load(page, 'half.wav', steady(0.5));
  await setPatch(page, [['In'], ['Out']], [[1, 2, 'signal']]);
  await page.close();
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  await expect(fetch(url)).rejects.toThrow(); // it is gone

  const again = await context.newPage();
  await again.goto(url);
  await again.waitForSelector('body[data-ready]');
  await press(again, 'Play');
  await hear(again, 0.5);
});
