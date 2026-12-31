// The Activity list's copy button: a refusal's details as plain text, and a message when the clipboard is refused.
import { test, expect } from '@playwright/test';
import { Harness } from './helpers';

const h = new Harness(4297);
test.beforeAll(async () => {
  await h.start({ mode: 'enforce', reviewBand: 'block' });
  await h.pageFetch('POST', '/graphql', JSON.stringify({ operationName: 'MakeItem', query: 'mutation MakeItem { make { id } }' }));
  await h.page.close(); // the fixture page keeps sending; the rows hold still without it
});
test.afterAll(async () => { await h.stop(); });

test('"Copied" stays through a redraw of the rows, and goes when the next copy fails', async () => {
  const o = await h.ctx.newPage();
  await o.addInitScript(() => {
    const clipboard = { denied: false };
    (window as unknown as { clipboard: typeof clipboard }).clipboard = clipboard;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async () => { if (clipboard.denied) throw new Error('denied'); },
    } });
  });
  await o.goto(`chrome-extension://${new URL(h.sw.url()).host}/options.html#activity`);
  await expect(o.locator('#activity-list .copy-btn').first()).toBeVisible({ timeout: 15_000 });
  // The page's clock stands just before a 30 s step: once past it, the next refresh draws every row again.
  await o.evaluate(() => {
    const w = window as unknown as { step: number; redrawn: boolean };
    w.step = (Math.floor(Date.now() / 30_000) + 1) * 30_000;
    w.redrawn = false;
    Date.now = () => w.step - 100;
  });
  const button = o.locator('#activity-list .copy-btn').first();
  const idle = (await button.getAttribute('aria-label')) ?? '';
  expect(idle).toMatch(/^Copy details: /);
  await button.click();
  await expect(button).toHaveAttribute('aria-label', 'Copied');
  await o.evaluate(() => {
    const w = window as unknown as { step: number; redrawn: boolean };
    new MutationObserver(() => { w.redrawn = true; }).observe(document.getElementById('activity-list')!, { childList: true });
    Date.now = () => w.step;
  });
  await expect.poll(() => o.evaluate(() => (window as unknown as { redrawn: boolean }).redrawn), { timeout: 10_000 }).toBe(true);
  expect(await button.getAttribute('aria-label')).toBe('Copied');
  await o.evaluate(() => { (window as unknown as { clipboard: { denied: boolean } }).clipboard.denied = true; });
  await button.click();
  await expect(o.locator('#activity-save-status')).toContainText('Could not copy');
  expect(await button.getAttribute('aria-label')).toBe(idle);
  await o.close();
});

for (const denied of [false, true]) {
  test(`copy a refusal's details with ${denied ? 'refused' : 'allowed'} clipboard access`, async () => {
    const o = await h.ctx.newPage();
    await o.addInitScript((reject) => {
      const copied: string[] = [];
      (window as unknown as { copied: string[] }).copied = copied;
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async (text: string) => {
          if (reject) throw new Error('denied');
          copied.push(text);
        },
      } });
    }, denied);
    await o.goto(`chrome-extension://${new URL(h.sw.url()).host}/options.html#activity`);
    const row = o.locator('#activity-list .row:not(.socket)').filter({ hasText: /Make ?item/i }).first();
    const button = row.locator('.copy-btn');
    const status = o.locator('#activity-save-status');
    await expect(button).toBeVisible({ timeout: 15_000 });
    const what = (await row.locator('.name').textContent()) ?? '';
    const time = (await row.locator('time').getAttribute('title')) ?? '';
    const codes = (await row.getAttribute('title')) ?? '';
    expect(time).not.toBe('');
    expect(codes).not.toBe('');
    const label = `Copy details: ${what} on fixture`;
    await expect(button).toHaveAttribute('aria-label', label);

    await button.click();
    if (denied) {
      await expect(status).toHaveText('Could not copy the details. Allow clipboard access and try again.');
      await expect(button).toHaveAttribute('aria-label', label);
    } else {
      await expect(button).toHaveAttribute('aria-label', 'Copied');
      expect(await o.evaluate(() => (window as unknown as { copied: string[] }).copied))
        .toEqual([`Site: fixture\nRefused: ${what}\nTime: ${time}\nCodes: ${codes}`]);
      await expect(button).toHaveAttribute('aria-label', label);
      await expect(status).toBeEmpty();
    }
    await o.close();
  });
}
