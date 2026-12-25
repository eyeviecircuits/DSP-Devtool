// A smoke test in Safari's engine. It is desktop WebKit, not an iPad.
import { expect, test } from '@playwright/test';

test('place, connect and reopen', async ({ page }) => {
  await page.goto('./');
  await page.waitForSelector('body[data-ready]');
  await page.locator('#palette').getByRole('button', { name: 'parts' }).tap();
  await page.locator('#palette').getByRole('button', { name: 'Noise' }).tap();
  await page.locator('#palette').getByRole('button', { name: 'Add', exact: true }).tap();
  const [a, b] = await page.evaluate(() => { const { port } = (window as any).patcher; return [port(1, null), port(2, 0)]; });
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
