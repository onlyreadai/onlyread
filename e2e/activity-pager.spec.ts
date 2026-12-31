// The Activity list's pages: Newest/Previous/Next and the per-page choice, with the settings page's own refresh
// every 3 s overlapping the clicks. Each activity answer is held back here, as a large log makes it slow; an answer
// for the page the person just left must not put them back on it.
import { test, expect } from '@playwright/test';
import { Harness } from './helpers';

const h = new Harness(4263);
test.beforeAll(async () => {
  await h.start({ mode: 'enforce', reviewBand: 'block' });
  // Thirteen different changes (refusals of one change close together are one row, background/activity.ts).
  for (let i = 0; i < 13; i++) await h.pageFetch('POST', '/graphql', JSON.stringify({ operationName: `MakeItem${i}`, query: `mutation MakeItem${i} { make { id } }` }));
  await h.page.close(); // the fixture page keeps sending; the count holds still without it
});
test.afterAll(async () => { await h.stop(); });

test('Next and Previous hold while slow refreshes overlap them', async () => {
  const o = await h.ctx.newPage();
  await o.addInitScript(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime) as (m: unknown) => Promise<unknown>;
    // Gate for the Newest check below: hold one older-page answer until Newest has rendered, then let it land
    // while every other activity answer is frozen, so a late older render cannot be corrected away unobserved.
    let armed = false;
    let held = false;
    let frozen = false;
    let releaseOlder: () => void = () => {};
    let olderHeld: Promise<void> = Promise.resolve();
    let releaseFrozen: () => void = () => {};
    let frozenGate: Promise<void> = Promise.resolve();
    (window as unknown as {
      activityGate: { arm: () => void; freeze: () => void; releaseOlder: () => void; releaseFrozen: () => void; isHeld: () => boolean };
    }).activityGate = {
      arm: () => {
        olderHeld = new Promise<void>((resolve) => { releaseOlder = () => resolve(); });
        armed = true;
      },
      freeze: () => {
        frozenGate = new Promise<void>((resolve) => { releaseFrozen = () => resolve(); });
        frozen = true;
      },
      releaseOlder: () => releaseOlder(),
      releaseFrozen: () => releaseFrozen(),
      isHeld: () => held,
    };
    (chrome.runtime as unknown as { sendMessage: (m: { type?: string; offset?: number }) => Promise<unknown> }).sendMessage = async (m) => {
      const answer = await send(m);
      if (m?.type === 'activity:get') {
        if (armed && m.offset === 10 && !held) {
          held = true;
          await olderHeld;
        } else {
          await new Promise((r) => setTimeout(r, 2500));
          if (frozen) await frozenGate;
        }
      }
      return answer;
    };
  });
  await o.goto(`chrome-extension://${new URL(h.sw.url()).host}/options.html#activity`);
  const range = o.locator('#activity-range');
  const status = o.locator('#activity-range-status');
  await expect(range).toContainText(/^1–5 of \d+/, { timeout: 15_000 });
  await expect(status).toBeEmpty();
  await o.locator('#activity-next').click();
  await expect(range).toContainText(/^6–10 of/, { timeout: 15_000 });
  await expect(status).toHaveText((await range.textContent()) ?? '');
  await o.waitForTimeout(7000); // several overlapping refreshes, each answered late
  await expect(range).toContainText(/^6–10 of/);
  await o.locator('#activity-prev').click();
  await expect(range).toContainText(/^1–5 of/, { timeout: 15_000 });
  await o.locator('#activity-size').selectOption('10');
  await expect(range).toContainText(/^1–10 of/, { timeout: 15_000 });
  await o.waitForTimeout(7000);
  await expect(range).toContainText(/^1–10 of/);
  // Newest: disabled on the first page, enabled on an older one, and the jump keeps the chosen page size.
  await expect(o.locator('#activity-newest')).toBeDisabled();
  await o.locator('#activity-next').click();
  await expect(range).toContainText(/^11–\d+ of/, { timeout: 15_000 });
  await expect(o.locator('#activity-newest')).toBeEnabled();
  // Hold the next older-page answer (the periodic refresh asks for offset 10 while this page is shown) until
  // Newest has rendered, so its landing is observed below instead of guessed at with a wait.
  await o.evaluate(() => (window as unknown as { activityGate: { arm: () => void } }).activityGate.arm());
  await expect.poll(() => o.evaluate(() => (window as unknown as { activityGate: { isHeld: () => boolean } }).activityGate.isHeld()), { timeout: 15_000 }).toBe(true);
  // Jumping back goes through the same refresh path: a late answer for the page just left must not bounce it back.
  await o.locator('#activity-newest').click();
  await expect(range).toContainText(/^1–10 of/, { timeout: 15_000 });
  await expect(status).toHaveText((await range.textContent()) ?? '');
  await expect(o.locator('#activity-newest')).toBeDisabled();
  await expect(o.locator('#activity-size')).toHaveValue('10');
  const newestAnnouncement = await status.evaluateHandle((el) => el.firstChild);
  // Freeze every other activity answer, then release the held older one. This next read is a separate task, after
  // the released answer's refresh has run, and no newer answer can render in between to correct a bounce away.
  await o.evaluate(() => (window as unknown as { activityGate: { freeze: () => void } }).activityGate.freeze());
  await o.evaluate(() => (window as unknown as { activityGate: { releaseOlder: () => void } }).activityGate.releaseOlder());
  expect(await range.textContent()).toMatch(/^1–10 of /);
  expect(await status.evaluate((el, node) => el.firstChild === node, newestAnnouncement)).toBe(true);
  await o.evaluate(() => (window as unknown as { activityGate: { releaseFrozen: () => void } }).activityGate.releaseFrozen());
  await o.waitForTimeout(7000); // several overlapping refreshes, each answered late
  await expect(range).toContainText(/^1–10 of/);
  expect(await status.evaluate((el, node) => el.firstChild === node, newestAnnouncement)).toBe(true);
  await expect(o.locator('#activity-size')).toHaveValue('10');
  await o.close();
});

test('Newest works from the keyboard, keeps focus out of the rows, and the pager fits at 375px', async () => {
  const o = await h.ctx.newPage();
  await o.setViewportSize({ width: 375, height: 800 });
  await o.goto(`chrome-extension://${new URL(h.sw.url()).host}/options.html#activity`);
  const range = o.locator('#activity-range');
  await expect(range).toContainText(/^\d+–\d+ of/, { timeout: 15_000 });
  await o.locator('#activity-size').selectOption('5');
  await expect(range).toContainText(/^1–5 of/, { timeout: 15_000 });
  await expect(o.locator('#activity-newest')).toBeDisabled();
  await o.locator('#activity-next').click();
  await expect(range).toContainText(/^6–10 of/, { timeout: 15_000 });
  await expect(o.locator('#activity-newest')).toBeEnabled();
  await o.locator('#activity-foot').screenshot({ path: 'test-results/activity-pager-375-older.png' });
  // Keyboard activation: focus is placed on Newest before Enter. Once activation disables it on
  // page one, focus moves to BODY, never into an activity row.
  await o.locator('#activity-newest').focus();
  expect(await o.evaluate(() => document.activeElement?.id)).toBe('activity-newest');
  await o.keyboard.press('Enter');
  await expect(range).toContainText(/^1–5 of/, { timeout: 15_000 });
  await expect(o.locator('#activity-newest')).toBeDisabled();
  expect(await o.evaluate(() => document.activeElement?.closest('#activity-list') ?? null)).toBeNull();
  await o.locator('#activity-foot').screenshot({ path: 'test-results/activity-pager-375-newest.png' });
  // At 375px every pager control is on screen and reachable, none clipped or overflowing.
  for (const id of ['#activity-range', '#activity-size', '#activity-newest', '#activity-prev', '#activity-next']) {
    await o.locator(id).scrollIntoViewIfNeeded();
    const box = await o.locator(id).boundingBox();
    expect(box, id).not.toBeNull();
    expect(box!.x, id).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, id).toBeLessThanOrEqual(375);
  }
  expect(await o.locator('#activity-foot').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await o.close();
});

test('announces the range politely after explicit keyboard and page-size changes, without repeating on routine refreshes', async () => {
  const o = await h.ctx.newPage();
  await o.addInitScript(() => {
    try { localStorage.removeItem('onlyread.activityPageSize'); } catch { /* ignore */ }
    const send = chrome.runtime.sendMessage.bind(chrome.runtime) as (m: unknown) => Promise<unknown>;
    let calls = 0;
    let extraTotal = 0;
    (window as unknown as {
      activitySpy: { calls: () => number; setExtraTotal: (n: number) => void };
    }).activitySpy = {
      calls: () => calls,
      setExtraTotal: (n: number) => { extraTotal = n; },
    };
    (chrome.runtime as unknown as { sendMessage: (m: { type?: string }) => Promise<unknown> }).sendMessage = async (m) => {
      const answer = await send(m);
      if (m?.type === 'activity:get') {
        calls++;
        if (extraTotal && answer && typeof answer === 'object' && 'total' in answer) {
          return { ...(answer as Record<string, unknown>), total: (answer as { total: number }).total + extraTotal };
        }
      }
      return answer;
    };
  });
  await o.goto(`chrome-extension://${new URL(h.sw.url()).host}/options.html#activity`);
  const range = o.locator('#activity-range');
  const status = o.locator('#activity-range-status');
  const next = o.locator('#activity-next');
  const prev = o.locator('#activity-prev');
  const newest = o.locator('#activity-newest');
  const size = o.locator('#activity-size');

  await expect(range).toContainText(/^1–5 of \d+/, { timeout: 15_000 });
  await expect(status).toHaveAttribute('role', 'status');
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toHaveAttribute('aria-atomic', 'true');
  // Initial load must not announce a page change nobody asked for.
  await expect(status).toBeEmpty();

  const waitNextPoll = async () => {
    const before = await o.evaluate(() => (window as unknown as { activitySpy: { calls: () => number } }).activitySpy.calls());
    await expect.poll(() => o.evaluate(() => (window as unknown as { activitySpy: { calls: () => number } }).activitySpy.calls()), { timeout: 10_000 }).toBeGreaterThan(before);
  };

  // Routine 3 s refresh before any explicit page change leaves the live region empty.
  await waitNextPoll();
  await expect(status).toBeEmpty();

  // Keyboard paging forward: focus stays on Next, and the live region announces the exact final range.
  await next.focus();
  await expect(next).toBeFocused();
  await o.keyboard.press('Enter');
  await expect(range).toContainText(/^6–10 of \d+/, { timeout: 15_000 });
  const page2Range = (await range.textContent()) ?? '';
  await expect(status).toHaveText(page2Range);
  await expect(next).toBeFocused();

  // An unchanged routine 3 s refresh must not replace the live region's text node or move focus.
  const page2Node = await status.evaluateHandle((el) => el.firstChild);
  await waitNextPoll();
  expect(await status.evaluate((el, node) => el.firstChild === node, page2Node)).toBe(true);
  await expect(status).toHaveText(page2Range);
  await expect(next).toBeFocused();

  // Keyboard paging to the last page, then back with Previous (Previous stays enabled and keeps focus).
  await o.keyboard.press('Enter');
  await expect(range).toContainText(/^11–\d+ of \d+/, { timeout: 15_000 });
  await expect(status).toHaveText((await range.textContent()) ?? '');
  expect(await o.evaluate(() => document.activeElement?.closest('#activity-list') ?? null)).toBeNull();

  await prev.focus();
  await expect(prev).toBeFocused();
  await o.keyboard.press('Enter');
  await expect(range).toContainText(/^6–10 of \d+/, { timeout: 15_000 });
  await expect(status).toHaveText((await range.textContent()) ?? '');
  await expect(prev).toBeFocused();

  // Keyboard jump to Newest announces the page-one range without moving focus into rows.
  await newest.focus();
  await expect(newest).toBeFocused();
  await o.keyboard.press('Enter');
  await expect(range).toContainText(/^1–5 of \d+/, { timeout: 15_000 });
  await expect(status).toHaveText((await range.textContent()) ?? '');
  expect(await o.evaluate(() => document.activeElement?.closest('#activity-list') ?? null)).toBeNull();

  // Explicit page-size change from the keyboard keeps focus on the select and announces the new range.
  await size.focus();
  await expect(size).toBeFocused();
  await o.keyboard.press('ArrowDown');
  await expect(size).toHaveValue('10', { timeout: 15_000 });
  await expect(range).toContainText(/^1–10 of \d+/, { timeout: 15_000 });
  await expect(status).toHaveText((await range.textContent()) ?? '');
  await expect(size).toBeFocused();

  // Two consecutive page-size changes producing identical range text (25 -> 50 with 13 rows): the second
  // explicit change still clears and re-announces the range without moving focus.
  await o.keyboard.press('ArrowDown');
  await expect(size).toHaveValue('25', { timeout: 15_000 });
  await expect(range).toContainText(/^1–(\d+) of \1$/, { timeout: 15_000 });
  const allRowsRange = (await range.textContent()) ?? '';
  await expect(status).toHaveText(allRowsRange);
  await expect(size).toBeFocused();

  const size25Node = await status.evaluateHandle((el) => el.firstChild);
  await status.evaluate((el) => {
    const log: string[] = [];
    (window as unknown as { rangeLog: string[] }).rangeLog = log;
    new MutationObserver(() => log.push(el.textContent ?? '')).observe(el, { childList: true, characterData: true, subtree: true });
  });
  await o.keyboard.press('ArrowDown');
  await expect(size).toHaveValue('50', { timeout: 15_000 });
  await expect(range).toHaveText(allRowsRange);
  await expect.poll(
    () => status.evaluate((el, prev) => el.textContent === prev.text && el.firstChild !== prev.node, { node: size25Node, text: allRowsRange }),
    { timeout: 15_000 },
  ).toBe(true);
  expect(await o.evaluate(() => (window as unknown as { rangeLog: string[] }).rangeLog)).toEqual(['', allRowsRange]);
  await expect(size).toBeFocused();

  // A routine refresh that changes the visual total in the background must update #activity-range
  // without announcing a range the person did not ask for.
  const size50Node = await status.evaluateHandle((el) => el.firstChild);
  await o.evaluate(() => (window as unknown as { activitySpy: { setExtraTotal: (n: number) => void } }).activitySpy.setExtraTotal(1));
  await waitNextPoll();
  await expect(range).not.toHaveText(allRowsRange);
  expect(await status.evaluate((el, node) => el.firstChild === node, size50Node)).toBe(true);
  await expect(status).toHaveText(allRowsRange);
  await expect(size).toBeFocused();
  await o.close();
});

test('each row shows its exact date and time on hover', async () => {
  const o = await h.ctx.newPage();
  await o.goto(`chrome-extension://${new URL(h.sw.url()).host}/options.html#activity`);
  const when = o.locator('time.when-ago').first();
  await expect(when).toBeVisible({ timeout: 15_000 });
  const iso = await when.getAttribute('datetime');
  expect(Number.isNaN(Date.parse(iso ?? ''))).toBe(false);
  expect(await when.getAttribute('title')).toBe(await o.evaluate((iso) => new Date(iso).toLocaleString(), iso as string));
  await o.close();
});

test('announces a new refusal once without moving focus, and stays silent on unchanged refreshes and page changes', async () => {
  const o = await h.ctx.newPage();
  await o.addInitScript(() => {
    localStorage.removeItem('onlyread.activityPageSize');
    const spy = {
      polls: 0,
      extra: null as null | { key: string; what: string; siteName: string },
      setRefusal(key: string, what: string, siteName: string) {
        this.extra = { key, what, siteName };
      },
    };
    (window as unknown as { refusalSpy: typeof spy }).refusalSpy = spy;
    const real = chrome.runtime.sendMessage.bind(chrome.runtime) as (m: unknown) => Promise<unknown>;
    (chrome.runtime as unknown as { sendMessage: (m: { type?: string }) => Promise<unknown> }).sendMessage = async (m) => {
      const answer = await real(m);
      if (m?.type === 'activity:get' && answer && typeof answer === 'object' && 'recent' in answer) {
        spy.polls++;
        const a = answer as { recent: Record<string, unknown>[]; total: number; offset: number };
        if (spy.extra && a.offset === 0) {
          const base = a.recent[0] ?? {};
          return {
            ...a,
            recent: [
              { ...base, key: spy.extra.key, what: spy.extra.what, siteName: spy.extra.siteName, socket: false },
              ...a.recent,
            ],
            total: a.total + 1,
          };
        }
      }
      return answer;
    };
  });

  await o.goto(`chrome-extension://${new URL(h.sw.url()).host}/options.html#activity`);
  const refusalStatus = o.locator('#activity-refusal-status');
  const rangeStatus = o.locator('#activity-range-status');
  const next = o.locator('#activity-next');
  const prev = o.locator('#activity-prev');

  await expect(refusalStatus).toHaveAttribute('role', 'status');
  await expect(refusalStatus).toHaveAttribute('aria-live', 'polite');
  await expect(refusalStatus).not.toHaveCSS('display', 'none');
  // First render stays silent.
  await expect(o.locator('#activity-list .row').first()).toBeVisible({ timeout: 15_000 });
  await expect(refusalStatus).toBeEmpty();

  const waitNextPoll = async () => {
    const before = await o.evaluate(() => (window as unknown as { refusalSpy: { polls: number } }).refusalSpy.polls);
    await expect.poll(
      () => o.evaluate(() => (window as unknown as { refusalSpy: { polls: number } }).refusalSpy.polls),
      { timeout: 10_000 },
    ).toBeGreaterThan(before);
  };

  // Focus a control and verify a newly arriving refusal announces once without moving focus.
  await next.focus();
  await expect(next).toBeFocused();
  await o.evaluate(() => (window as unknown as { refusalSpy: { setRefusal: (k: string, w: string, s: string) => void } }).refusalSpy.setRefusal('refusal-new-1', 'Send message', 'Example Mail'));
  await waitNextPoll();
  await expect(refusalStatus).toHaveText('New refusal: Send message on Example Mail');
  await expect(next).toBeFocused();

  // An unchanged three-second refresh must not replace the text node or re-announce.
  const nodeAfterNew = await refusalStatus.evaluateHandle((el) => el.firstChild);
  await waitNextPoll();
  expect(await refusalStatus.evaluate((el, node) => el.firstChild === node, nodeAfterNew)).toBe(true);
  await expect(refusalStatus).toHaveText('New refusal: Send message on Example Mail');

  // A page change announces the range and not a refusal.
  await next.click();
  await expect(rangeStatus).toContainText(/^6–/, { timeout: 15_000 });
  expect(await refusalStatus.evaluate((el, node) => el.firstChild === node, nodeAfterNew)).toBe(true);
  await expect(refusalStatus).toHaveText('New refusal: Send message on Example Mail');

  // A refusal arriving while on page 2 must not announce an older shifted row as new.
  await o.evaluate(() => (window as unknown as { refusalSpy: { setRefusal: (k: string, w: string, s: string) => void } }).refusalSpy.setRefusal('refusal-new-2', 'Delete draft', 'Example Mail'));
  await waitNextPoll();
  expect(await refusalStatus.evaluate((el, node) => el.firstChild === node, nodeAfterNew)).toBe(true);
  await expect(refusalStatus).toHaveText('New refusal: Send message on Example Mail');

  await prev.click();
  await expect(rangeStatus).toContainText(/^1–6 of \d+/, { timeout: 15_000 });
  await o.close();
});