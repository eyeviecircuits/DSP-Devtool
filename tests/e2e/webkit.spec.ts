// A smoke test in Safari's engine. It is desktop WebKit, not an iPad.
import { expect, test } from '@playwright/test';

test('place, connect and reopen', async ({ page }) => {
  await page.goto('./');
  await page.waitForSelector('body[data-ready]');
  await page.locator('#palette').getByRole('button', { name: 'Noise' }).tap();
  await page.locator('#palette').getByRole('button', { name: 'Add', exact: true }).tap();
  const [a, b] = await page.evaluate(() => {
    const { store, canvas } = (window as any).patcher;
    const { 1: n, 2: m } = store.patch.blocks;
    return [canvas.toScreen({ x: n.x + 160, y: n.y + 14 }), canvas.toScreen({ x: m.x, y: m.y + 36 })];
  });
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
  const read = () => page.evaluate(() => (window as any).patcher.store.patch);
  const p = await read();
  expect(Object.values<any>(p.cables)).toMatchObject([{ from: 1, to: 2, input: 'a' }]);
  await page.reload();
  await page.waitForSelector('body[data-ready]');
  expect(await read()).toEqual(p);
});
