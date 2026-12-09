import { test, expect, type Page } from '@playwright/test';
import { Harness } from './helpers';

const h = new Harness(4289);
const radio = (page: Page, name: string) => page.getByRole('radiogroup', { name: 'Appearance' }).getByRole('radio', { name });

async function expectTheme(page: Page, selected: string): Promise<void> {
  for (const name of ['System', 'Light', 'Dark']) {
    const option = radio(page, name);
    await expect(option).toHaveAttribute('aria-checked', String(name === selected));
    await expect(option).toHaveAttribute('tabindex', name === selected ? '0' : '-1');
  }
  await expect(radio(page, selected)).toHaveClass('on');
}

test.beforeAll(async () => { await h.start({}); });
test.afterAll(async () => { await h.stop(); });

async function openOptions(): Promise<Page> {
  const page = await h.ctx.newPage();
  await page.goto(`chrome-extension://${new URL(h.sw.url()).host}/options.html`);
  return page;
}

test('Tab enters on the selected theme, arrows wrap in both directions, and the choice survives reload', async () => {
  await h.sw.evaluate(() => chrome.storage.local.remove('theme'));
  const page = await openOptions();
  try {
    await expectTheme(page, 'System');
    const beforePicker = page.locator('#side').getByRole('link', { name: 'Security' });
    await beforePicker.focus();
    await page.keyboard.press('Tab');
    await expect(radio(page, 'System')).toBeFocused();

    for (const [key, name] of [
      ['ArrowLeft', 'Dark'], ['ArrowRight', 'System'], ['ArrowDown', 'Light'], ['ArrowUp', 'System'],
      ['ArrowUp', 'Dark'], ['ArrowDown', 'System'], ['ArrowRight', 'Light'],
    ] as const) {
      await page.keyboard.press(key);
      await expectTheme(page, name);
      await expect(radio(page, name)).toBeFocused();
      if (name === 'System') await expect(page.locator('html[data-theme]')).toHaveCount(0);
    }

    await page.keyboard.press('Tab');
    await expect(page.locator('#theme-seg :focus')).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await expect(radio(page, 'Light')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(beforePicker).toBeFocused();

    await expect.poll(() => page.evaluate(async () => (await chrome.storage.local.get('theme')).theme)).toBe('light');
    await page.reload();
    await expectTheme(page, 'Light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await beforePicker.focus();
    await page.keyboard.press('Tab');
    await expect(radio(page, 'Light')).toBeFocused();
  } finally {
    await page.close();
  }
});

test('mouse and Space select themes and other settings pages update without moving focus', async () => {
  const page = await openOptions();
  const other = await openOptions();
  try {
    await radio(page, 'System').click();
    const focused = page.locator('#side').getByRole('link', { name: 'Security' });
    await focused.focus();
    await radio(other, 'Dark').click();
    await expectTheme(other, 'Dark');
    await expectTheme(page, 'Dark');
    await expect(focused).toBeFocused();

    await radio(page, 'Light').focus();
    await page.keyboard.press('Space');
    await expectTheme(page, 'Light');
    await expectTheme(other, 'Light');
  } finally {
    await other.close();
    await page.close();
  }
});
