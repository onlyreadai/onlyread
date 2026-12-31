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
