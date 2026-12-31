// Sites from the Pro account (background/cloud-sync.ts), against the fixture's mock Pro service. The account's list
// is guarded together with this browser's own: a site the account lists is guarded
// here with no local toggle and the local sites stay guarded; the settings page lists the two apart ("Managed by your
// Pro account", "Managed by this browser") and adds a site to every browser on the account; a list that
// drops a site only the account guarded waits while an agent (Playwright's CDP session) works, and so does a removal
// from the account made here.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Harness } from './helpers';

test.describe.configure({ mode: 'serial' });

const h = new Harness(4231);
// A custom site in the account's list is a host name of at least two labels (policy.ts normalizeManaged),
// which `localhost` is not: the fixture tab is opened at 127.0.0.1 and the list guards that.
const FIXTURE = { id: '127.0.0.1', name: 'fixture', domains: ['127.0.0.1'], enabled: true };
const OTHER = { id: 'other.example', name: 'Other', domains: ['other.example'], enabled: true };

test.beforeAll(async () => {
  // The browser's own settings guard some other site, not the fixture.
  await h.start({ mode: 'enforce', reviewBand: 'block', customSites: [OTHER] });
  await h.signInToMock();
  await h.page.goto(`http://127.0.0.1:${h.port}/`);
});
test.afterAll(async () => { await h.stop(); });

test('activity empty state with reduced motion', async () => {
  const options = await optionsPage('reduce');
  await expect(options.locator('.activity-empty .words b')).toHaveText('Nothing refused yet');
  const refuseDemo = options.locator('.refuse-demo');
  await expect(refuseDemo).toHaveAttribute('aria-hidden', 'true');
  await expect(refuseDemo.locator('.rd-chip')).toBeVisible();
  await expect(refuseDemo.locator('.rd-chip')).toHaveText('Refused');
  await expect(refuseDemo.locator('.rd-chip')).toHaveCSS('opacity', '1');
  await expect(refuseDemo.locator('.rd-chip')).toHaveCSS('animation-name', 'none');
  await expect(refuseDemo.locator('.rd-cursor')).not.toBeVisible();
  const rdSend = refuseDemo.locator('.rd-send');
  await expect(rdSend).toHaveCSS('animation-name', 'none');
  const rdLock = refuseDemo.locator('.rd-lock');
  await expect(rdLock).toHaveCSS('animation-name', 'none');
  const rdLockSvg = rdLock.locator('svg');
  await expect(rdLockSvg).toHaveCSS('animation-name', 'none');
  // Nothing to save yet: the Save button stays hidden, and the result line is a polite live region.
  await expect(options.locator('#activity-save')).toBeHidden();
  await expect(options.locator('#activity-save-status')).toHaveAttribute('role', 'status');
  await expect(options.locator('#activity-save-status')).toHaveAttribute('aria-live', 'polite');
});

const mockList = async () => ((await (await fetch(`${h.base}/cloud/__mock`)).json()) as { state: { managed: { enabled: boolean; version: number; customSites: { id: string; name: string }[] } } }).state.managed;
const optionsPage = async (reducedMotion?: 'reduce' | 'no-preference') => {
  const options = await h.ctx.newPage();
  if (reducedMotion) await options.emulateMedia({ reducedMotion });
  await options.goto(`chrome-extension://${new URL(h.sw.url()).host}/options.html`);
  return options;
};

test('a site the Pro account guards is guarded here, with no local toggle, and the local sites stay guarded', async () => {
  expect((await h.status()).targetDomains).not.toContain('127.0.0.1');
  expect(await h.pageFetch('POST', '/api/items', '{"name":"before"}')).toBe('status:201');
  // Playwright's CDP session is an agent to OnlyRead from the start; adding a site raises protection, so it applies.
  expect((await h.status()).agentSession).toBe(true);
  await h.mock({ managed: { enabled: true, sites: {}, customSites: [FIXTURE] } });
  await h.syncManaged();
  await h.waitFor(async () => (await h.status()).targetDomains.includes('127.0.0.1'), 'the account list in force');
  const st = await h.status();
  expect(st.managed?.version).toBe(1);
  expect(st.targetDomains).toContain('other.example'); // the union: this browser's own site is still guarded
  expect(await h.pageFetch('POST', '/api/items', '{"name":"managed-blocked"}')).toMatch(/^error:/);
  expect((await h.serverLog()).filter((e) => e.method === 'POST' && e.path === '/api/items' && e.body?.includes('managed-blocked'))).toEqual([]);
  // The in-page notice names the site in plain words, with no internal code in view.
  const notice = h.page.locator('[data-onlyread="notice"]');
  await expect(notice.locator('.title')).toHaveText('OnlyRead kept fixture read-only');
  await expect(notice.locator('.codes')).toBeHidden();
  await expect(notice.locator('.box')).not.toContainText('Nice try');
  await notice.locator('button.dismiss').click();
  await expect(notice.locator('.box')).toBeHidden();
  // The local settings are untouched underneath.
  const { policy } = await h.sw.evaluate(() => chrome.storage.local.get('policy'));
  expect((policy as { customSites: { id: string }[] }).customSites.map((c) => c.id)).toEqual(['other.example']);
});

test('the settings page lists the account\'s sites and this browser\'s apart, shows no version, and changes the account only on its page', async () => {
  const options = await optionsPage();
  // A built-in site is listed once it is switched on in this browser; one never added waits like any other site.
  await options.evaluate(() => chrome.runtime.sendMessage({ type: 'site:set', id: 'gmail', enabled: true }));
  // Two sections: the fixture under "Managed by your Pro account", with nothing to change it here (the account page
  // does); this browser's own sites under "Managed by this browser", each with its trash button. No chips, no version.
  const fixture = options.locator('#account-sites .site-row[data-id="127.0.0.1"]');
  await expect(fixture).toBeVisible();
  await expect(fixture.locator('button, input')).toHaveCount(0);
  await expect(options.locator('#sites .site-row[data-id="127.0.0.1"]')).toHaveCount(0);
  const other = options.locator('#sites .site-row[data-id="other.example"]');
  // Its trash button: removing lowers protection, so it is disabled while an agent (this CDP session) works.
  await expect(other.locator('.icon-btn.danger')).toHaveAttribute('aria-label', 'Remove Other');
  await expect(other.locator('.icon-btn.danger')).toBeDisabled();
  await expect(other.locator('input[type="checkbox"]')).toHaveCount(0); // the switch lives in the popup only
  // Tested sites say so quietly on the right; the search box filters the rows.
  await expect(options.locator('#sites .site-row[data-id="gmail"] .tested')).toHaveCount(0); // no tested numbers beside a site
  await options.locator('#site-search').fill('other');
  await expect(options.locator('#sites .site-row[data-id="gmail"]')).toBeHidden();
  await expect(other).toBeVisible();
  await options.locator('#site-search').fill('');
  await expect(options.locator('#account-sites .site-row[data-id="other.example"]')).toHaveCount(0);
  await expect(options.locator('#sites .site-row[data-id="gmail"]')).toBeVisible(); // a built-in the account does not list
  // The built-in sites not listed yet are offered under "Add any site" as popular ones, one click to add (as on the Pro
  // account page); a listed one is not among them.
  await expect(options.locator('#popular')).toBeVisible();
  await expect(options.locator('#popular-chips .chip[aria-label="Add Linear"]')).toBeVisible();
  await expect(options.locator('#popular-chips .chip[aria-label="Add Gmail"]')).toHaveCount(0);
  await expect(options.locator('#sites .site-row[data-id="linear"]')).toHaveCount(0);
  await expect(options.locator('.badge.scope')).toHaveCount(0);
  // GET /v1/me told the service about this browser (x-onlyread-browser): platform, the sites guarded now, the version.
  const seenBrowser = async () => ((await (await fetch(`${h.base}/cloud/__mock`)).json()) as { browser: { platform: string; sites: number; version: string } | null }).browser;
  await h.waitFor(async () => Boolean(await seenBrowser()), 'the browser header on GET /v1/me');
  // (The count is the one at the last GET /v1/me, which may predate the account's list.)
  const told = await seenBrowser();
  expect(told).toEqual({ platform: expect.stringMatching(/^(mac|windows|linux|chromeos|other)$/), sites: expect.any(Number), version: await h.sw.evaluate(() => chrome.runtime.getManifest().version) });
  expect(told!.sites).toBeGreaterThanOrEqual(1);
  // The refusal from the first test is in Activity, under the site it was made on; today's count says so too.
  await expect(options.locator('#activity-list .row').first()).toContainText('Refused on fixture');
  await expect(options.locator('#t-refused')).not.toHaveText('0');
  await expect(options.locator('#managed-text')).toContainText('Last applied');
  await expect(options.locator('#managed-text')).not.toContainText(/version/i);
  // The account's list is not changed from here: an edit of it is refused, and the account keeps its list.
  expect(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'site:set', id: 'other.example', enabled: true, scope: 'account' }))).toEqual({ ok: false, error: "Your Pro account's sites are changed on your account page." });
  expect((await mockList()).customSites.map((c) => c.id)).toEqual(['127.0.0.1']);
  // No add box and no Sync now for the account here: its list is edited on the account page and fetched on its own;
  // this browser's add box stays.
  await expect(options.locator('#account-add-host')).toHaveCount(0);
  await expect(options.locator('#managed-sync')).toHaveCount(0);
  await expect(options.locator('#add-row')).toBeVisible();
  await options.screenshot({ path: 'test-results/ui/options-sections.png', fullPage: true });
  await options.emulateMedia({ colorScheme: 'dark' });
  await options.waitForTimeout(300);
  await options.screenshot({ path: 'test-results/ui/options-sections-dark.png', fullPage: true });
  await options.close();
});

test('Sites search reports visible guarded sites and suggestions separately', async () => {
  await h.mock({ managed: { enabled: true, sites: {}, customSites: [FIXTURE] } });
  await h.syncManaged();
  const options = await optionsPage();
  await options.setViewportSize({ width: 360, height: 740 });
  const search = options.locator('#site-search');
  const summary = options.locator('#site-search-summary');
  await expect(options.locator('#account-sites .site-row')).toBeVisible();
  await expect(summary).toHaveAttribute('role', 'status');
  await expect(summary).toHaveAttribute('aria-live', 'polite');
  await expect(summary).toBeEmpty();

  const initialWidth = await options.evaluate(() => document.documentElement.scrollWidth);
  await search.fill('  OtHeR.Example  ');
  await expect(summary).toHaveText('1 guarded site, 0 suggestions');
  await expect(search).toBeFocused();
  await expect(options.locator('#account-sites .nomatch')).toHaveText('No site here matches your search.');
  const original = await summary.evaluateHandle((el) => el.firstChild);
  // An unrelated change refreshes the list without moving focus or repeating the announcement.
  await options.evaluate(() => chrome.runtime.sendMessage({ type: 'site:set', id: 'reddit', enabled: true }));
  await expect(options.locator('#sites .site-row[data-id="reddit"]')).toHaveCount(1);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('  OtHeR.Example  ');
  expect(await summary.evaluate((el, node) => el.firstChild === node, original)).toBe(true);

  // A different query with the same counts must leave the live region alone.
  await search.fill('127.0.0.1');
  await expect(options.locator('#account-sites .site-row')).toBeVisible();
  expect(await summary.evaluate((el, node) => el.firstChild === node, original)).toBe(true);

  await options.locator('#account-section').evaluate((el) => { el.setAttribute('hidden', ''); });
  await search.fill('127.0.0');
  await expect(summary).toHaveText('No matching sites or suggestions.');
  await options.locator('#account-section').evaluate((el) => { el.removeAttribute('hidden'); });
  await search.fill('nothing.invalid'.repeat(12));
  await expect(summary).toHaveText('No matching sites or suggestions.');
  await expect(options.locator('.nomatch')).toHaveCount(2);
  expect(await options.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(initialWidth);
  expect(await options.locator('#guarded-sites').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(options.locator('#popular')).toBeHidden();
  await search.fill('   ');
  await expect(summary).toBeEmpty();
  await expect(options.locator('.nomatch')).toHaveCount(0);

  await search.fill('.');
  const chips = await options.locator('#popular-chips .chip:visible').count();
  expect(chips).toBeGreaterThan(1);
  const rows = await options.locator('.site-row:visible').count();
  expect(rows).toBeGreaterThan(1);
  await expect(summary).toHaveText(`${rows} guarded sites, ${chips} suggestions`);

  await search.fill('linear');
  await expect(summary).toHaveText('0 guarded sites, 1 suggestion');
  await expect(summary).toBeVisible();
  expect(await summary.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth;
  })).toBe(true);
  await options.locator('#popular-chips [aria-label="Add Linear"]').click();
  await expect(options.locator('#sites .site-row[data-id="linear"]')).toBeVisible();
  await expect(search).toHaveValue('linear');
  await expect(summary).toHaveText('1 guarded site, 0 suggestions');
  await search.fill('');
  await expect(summary).toBeEmpty();
  await options.close();
});

test('Escape closes each Security panel and returns focus to its toggle', async () => {
  const options = await optionsPage();
  for (const which of ['when', 'pin']) {
    const toggle = options.locator(`#${which}-toggle`);
    const panel = options.locator(`#${which}-panel`);
    await expect(toggle).toBeVisible();
    await toggle.focus();
    await options.keyboard.press('Enter');
    await expect(panel).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    if (which === 'pin') await expect(options.locator('#pin-new')).toBeFocused();
    await options.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();
  }
  await options.close();
});

test('Escape in the Sites search box clears the query and brings back the rows and suggestions, and the field keeps focus', async () => {
  const options = await optionsPage();
  // A built-in site switched on is a guarded row to hide; Telegram is not listed yet, so it is one of the popular sites.
  await options.evaluate(() => chrome.runtime.sendMessage({ type: 'site:set', id: 'gmail', enabled: true }));
  const search = options.locator('#site-search');
  const gmail = options.locator('#sites .site-row[data-id="gmail"]');
  const telegram = options.locator('#popular-chips .chip[aria-label="Add Telegram"]');
  await expect(gmail).toBeVisible();
  await expect(telegram).toBeVisible();
  // A query that matches neither hides the row and every suggestion (so the Popular sites block goes too).
  await search.fill('other');
  await expect(search).toHaveValue('other');
  await expect(gmail).toBeHidden();
  await expect(telegram).toBeHidden();
  await expect(options.locator('#popular')).toBeHidden();
  // Escape is the browser's own clearing of a search field; the page adds no key handler. The field is empty and
  // still focused, and the filter lifts.
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(gmail).toBeVisible();
  await expect(telegram).toBeVisible();
  await expect(options.locator('#popular')).toBeVisible();
  await options.close();
});

test('pressing / on Settings focuses the Sites search without inserting a slash, and typing / inside an input keeps the slash', async () => {
  const options = await optionsPage();
  await options.evaluate(() => chrome.runtime.sendMessage({ type: 'site:set', id: 'gmail', enabled: true }));
  const search = options.locator('#site-search');
  const gmail = options.locator('#sites .site-row[data-id="gmail"]');
  await expect(gmail).toBeVisible();

  // Press `/` with the page focused: cursor lands in #site-search and the slash is kept out of the field.
  await options.locator('#status-heading').click();
  await expect(search).not.toBeFocused();
  await options.keyboard.press('/');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');

  // Typing immediately filters rows; typing `/` inside the box is preserved rather than swallowed.
  await options.keyboard.type('other');
  await expect(search).toHaveValue('other');
  await expect(gmail).toBeHidden();
  await options.keyboard.press('/');
  await expect(search).toHaveValue('other/');

  // Inside another input, `/` stays in that input instead of stealing focus to #site-search.
  const addInput = options.locator('#add-host');
  await addInput.click();
  await options.keyboard.press('/');
  await expect(addInput).toBeFocused();
  await expect(addInput).toHaveValue('/');
  await expect(search).not.toBeFocused();

  await options.close();
});

test('a list that drops a site waits while an agent works; the account is not changed from here', async () => {
  const options = await optionsPage();
  const fixture = options.locator('#account-sites .site-row[data-id="127.0.0.1"]');
  expect(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'site:remove', id: '127.0.0.1', scope: 'account' }))).toEqual({ ok: false, error: "Your Pro account's sites are changed on your account page." });
  expect((await mockList()).customSites.map((c) => c.id)).toEqual(['127.0.0.1']);

  // The same from the account page: the list is fetched and kept pending.
  await h.mock({ managed: { enabled: true, sites: {}, customSites: [{ id: 'new.example.org', name: 'new.example.org', domains: ['new.example.org'], enabled: true }] } });
  await h.syncManaged();
  await h.waitFor(async () => Boolean((await h.status()).managedPending), 'pending change');
  const st = await h.status();
  expect(st.managedPending).toBe('Your Pro account asks to remove 127.0.0.1; this applies when the agent session ends');
  expect(st.targetDomains).toContain('127.0.0.1');
  expect(await h.pageFetch('POST', '/api/items', '{"name":"still-blocked"}')).toMatch(/^error:/);

  await expect(options.locator('#managed-pending')).toContainText('remove 127.0.0.1');
  await expect(fixture).toBeVisible();
  // The backstop: a site the account guards is not switched off in this browser.
  expect(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'site:set', id: '127.0.0.1', enabled: false }))).toMatchObject({ ok: false, error: expect.stringContaining('Your Pro account guards this site') });
  await options.close();
});

test('a save on the account page reaches this browser on its own: the page pings the background, which fetches the list', async () => {
  // The browser is signed in to the mock at this origin, so a top-frame page there at /account?sites=saved is the
  // account page's "Saved" redirect, and the content script's ping is taken (background/messages.ts accountPageSaved).
  // The list only adds (the fixture back, a new site), so it applies at once, agent session or not; nothing here calls
  // Sync now or the test hook.
  const before = (await h.status()).managed?.version ?? 0;
  await h.mock({ managed: { enabled: true, sites: {}, customSites: [FIXTURE, { id: 'pinged.example', name: 'pinged', domains: ['pinged.example'], enabled: true }] } });
  const page = await h.ctx.newPage();
  await page.goto(`${h.base}/cloud/account?sites=saved`);
  await h.waitFor(async () => (await h.status()).targetDomains.includes('pinged.example'), 'the list fetched on the account page\'s ping');
  expect((await h.status()).managed?.version).toBeGreaterThan(before);
  await page.close();
  // The same ping from a page on another origin is nothing (the service is at localhost; 127.0.0.1 is another origin).
  await h.mock({ managed: { enabled: true, sites: {}, customSites: [FIXTURE, { id: 'pinged.example', name: 'pinged', domains: ['pinged.example'], enabled: true }, { id: 'unpinged.example', name: 'unpinged', domains: ['unpinged.example'], enabled: true }] } });
  const elsewhere = await h.ctx.newPage();
  await elsewhere.goto(`http://127.0.0.1:${h.port}/account?sites=saved`);
  await elsewhere.waitForTimeout(1500);
  expect((await h.status()).targetDomains).not.toContain('unpinged.example');
  await elsewhere.close();
});

test('the add box says a host is already guarded when it was already in this browser\'s list', async () => {
  const options = await optionsPage();
  const addInput = options.locator('#add-host');
  const addButton = options.locator('#add');
  const result = options.locator('#add-result');
  const row = options.locator('#sites .site-row[data-id="repeat.example.com"]');

  await addInput.fill('repeat.example.com');
  await addButton.click();
  await expect(result).toHaveText('repeat.example.com added. It is guarded by the AI judge alone.');
  await expect(row).toHaveCount(1);

  await addInput.fill('repeat.example.com');
  await addButton.click();
  await expect(result).toHaveText('repeat.example.com is already guarded. Nothing changed.');
  await expect(row).toHaveCount(1);

  await options.close();
});

test('a host the add box refuses is announced and marks the box, until it is edited or a host is added', async () => {
  await h.mock({ managed: { enabled: true, sites: {}, customSites: [FIXTURE] } });
  await h.syncManaged();
  const options = await optionsPage();
  const addInput = options.locator('#add-host');
  const addButton = options.locator('#add');
  const result = options.locator('#add-result');
  await expect(options.locator('#account-section')).toBeVisible();
  for (const line of [result, options.locator('#account-result')]) {
    await expect(line).toHaveAttribute('role', 'status');
    await expect(line).toHaveAttribute('aria-live', 'polite');
    // Rendered while empty: a live region that appears together with its text may not be announced.
    await expect(line).toBeEmpty();
    await expect(line).not.toHaveCSS('display', 'none');
  }
  await expect(addInput).not.toHaveAttribute('aria-invalid', 'true');

  await addInput.fill('a..b');
  await addButton.click();
  await expect(result).toHaveText('not a host: a..b');
  await expect(addInput).toHaveAttribute('aria-invalid', 'true');
  await addInput.press('End');
  await addInput.press('Backspace');
  await expect(addInput).not.toHaveAttribute('aria-invalid', 'true');

  await addButton.click();
  await expect(addInput).toHaveAttribute('aria-invalid', 'true');
  // Set without an input event, so only the answer can clear the mark.
  await addInput.evaluate((el: HTMLInputElement) => { el.value = 'accepted.example.com'; });
  await addButton.click();
  await expect(result).toHaveText('accepted.example.com added. It is guarded by the AI judge alone.');
  await expect(addInput).not.toHaveAttribute('aria-invalid', 'true');

  // Edited while the refusal is on its way: it is about the old text, so the new one is not marked.
  await addInput.fill('c..d');
  await addInput.evaluate((el: HTMLInputElement) => {
    document.getElementById('add')!.click();
    el.value = 'edited.example.com';
    el.dispatchEvent(new Event('input'));
  });
  await expect(result).toHaveText('not a host: c..d');
  await expect(addInput).not.toHaveAttribute('aria-invalid', 'true');
  await options.close();
});

test('a change the Pro account refused is announced once, not again each time the page is redrawn', async () => {
  const options = await optionsPage();
  const result = options.locator('#account-result');
  await options.evaluate(() => {
    const real = chrome.runtime.sendMessage.bind(chrome.runtime) as (m: unknown) => Promise<unknown>;
    chrome.runtime.sendMessage = (async (m: { type: string }) => {
      const answer = await real(m);
      return m.type === 'status:get' ? { ...(answer as object), accountRefused: 'Its list is full.' } : answer;
    }) as typeof chrome.runtime.sendMessage;
  });
  const add = async (host: string) => {
    await options.locator('#add-host').fill(host);
    await options.locator('#add').click();
    await expect(options.locator(`#sites .site-row[data-id="${host}"]`)).toHaveCount(1);
  };
  await add('first.example.com');
  await expect(result).toHaveText('Its list is full.');
  const original = await result.evaluateHandle((el) => el.firstChild);
  await add('second.example.com');
  expect(await result.evaluate((el, node) => el.firstChild === node, original)).toBe(true);
  await options.close();
});

test('Activity Save downloads the whole log as a dated JSON file without changing the page', async () => {
  // Distinct operation names so each is its own row, enough for a second page.
  for (let i = 0; i < 6; i++) {
    await h.pageFetch('POST', '/graphql', JSON.stringify({ operationName: `SaveLogProbe${i}`, query: `mutation SaveLogProbe${i} { make { id } }` }));
  }
  const options = await optionsPage();
  const range = options.locator('#activity-range');
  await expect(range).toContainText(/^\d+–\d+ of \d+/, { timeout: 15_000 });
  await options.locator('#activity-size').selectOption('5');
  await expect(range).toContainText(/^1–5 of \d+/, { timeout: 15_000 });
  await options.locator('#activity-next').click();
  await expect(range).toContainText(/^6–\d+ of \d+/, { timeout: 15_000 });
  const before = await range.textContent();

  const save = options.locator('#activity-save');
  await expect(save).toBeVisible();
  await expect(save).toHaveText('Save');
  await expect(save).toHaveClass('btn small');
  const status = options.locator('#activity-save-status');
  await expect(status).toHaveAttribute('role', 'status');
  await expect(status).toHaveAttribute('aria-live', 'polite');

  // The whole log as the background holds it, not only the page on screen.
  const expected = await options.evaluate(async () => {
    const r = await chrome.runtime.sendMessage({ type: 'activity:get', limit: 10_000, offset: 0 }) as { recent: Array<Record<string, unknown>> };
    return r.recent;
  });
  const [download] = await Promise.all([
    options.waitForEvent('download'),
    save.click(),
  ]);
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const filename = `onlyread-activity-${day}.json`;
  expect(download.suggestedFilename()).toBe(filename);
  const file = JSON.parse(await readFile((await download.path())!, 'utf8')) as {
    exportedAt: string;
    extensionVersion: string;
    activity: Array<Record<string, unknown>>;
  };
  expect(Number.isNaN(Date.parse(file.exportedAt))).toBe(false);
  expect(file.extensionVersion).toBe(await options.evaluate(() => chrome.runtime.getManifest().version));
  expect(file.activity).toHaveLength(expected.length);
  expect(file.activity.length).toBeGreaterThan(5);
  expect(file.activity).toEqual(expected.map((r) => ({
    ts: new Date(r.ts as number).toISOString(),
    host: r.host,
    siteName: r.siteName,
    what: r.what,
    by: r.by,
    code: r.code,
    ...(r.socket ? { socket: true } : {}),
  })));
  expect(file.activity).toContainEqual(expect.objectContaining({
    host: '127.0.0.1', siteName: 'fixture', what: 'Save log probe0', by: 'No AI judge set up',
  }));
  const allowed = new Set(['ts', 'host', 'siteName', 'what', 'by', 'code', 'socket']);
  for (const row of file.activity) {
    for (const key of Object.keys(row)) expect(allowed.has(key), key).toBe(true);
    expect(Number.isNaN(Date.parse(String(row.ts)))).toBe(false);
  }

  await expect(status).toHaveText(`Saved ${expected.length} refusals to ${filename}.`);
  // Saving leaves the page the person was on, and the page size, alone.
  await expect(range).toHaveText(before!);
  await expect(options.locator('#activity-size')).toHaveValue('5');

  // At phone width every pager control and Save stay on screen.
  await options.setViewportSize({ width: 375, height: 800 });
  await save.scrollIntoViewIfNeeded();
  for (const id of ['#activity-range', '#activity-size', '#activity-newest', '#activity-prev', '#activity-next', '#activity-save']) {
    const box = await options.locator(id).boundingBox();
    expect(box, id).not.toBeNull();
    expect(box!.x, id).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, id).toBeLessThanOrEqual(375);
  }
  await options.locator('#activity-foot').screenshot({ path: 'test-results/activity-save-375.png' });
  await options.close();
});

test('settings reopens on the section last looked at, and a section named in the address wins', async () => {
  const stored = () => h.sw.evaluate(async () => (await chrome.storage.local.get('settingsSection')).settingsSection);
  const link = (page: Awaited<ReturnType<typeof optionsPage>>, name: string) => page.locator(`#side a[href="#${name}"]`);
  const first = await optionsPage('reduce');
  await expect(first.locator('#status-heading')).toBeVisible();
  await link(first, 'activity').click();
  await expect.poll(stored).toBe('activity');
  await first.close();

  const again = await optionsPage('reduce');
  await expect(link(again, 'activity')).toHaveAttribute('aria-current', 'true');
  await expect.poll(() => again.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await again.close();

  const linked = await h.ctx.newPage();
  await linked.emulateMedia({ reducedMotion: 'reduce' });
  await linked.goto(`chrome-extension://${new URL(h.sw.url()).host}/options.html#guarded-sites`);
  await expect(link(linked, 'guarded-sites')).toHaveAttribute('aria-current', 'true');
  await linked.close();
});
