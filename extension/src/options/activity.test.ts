// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityItem } from '../shared/types';
import { activityEmpty, activityRangeLabel, activityRow, ACTIVITY_SIZES, readPageSize, SIZE_KEY } from './activity';

function item(overrides: Partial<ActivityItem> = {}): ActivityItem {
  return {
    key: 'k1',
    ts: 1_700_000_000_000,
    host: 'mail.example.com',
    siteName: 'Example Mail',
    builtin: false,
    what: 'Send message',
    by: 'Stopped by rule',
    judge: false,
    code: 'POST /send',
    ...overrides,
  };
}

describe('activityRangeLabel', () => {
  it('returns an empty string when there are no refusals', () => {
    expect(activityRangeLabel({ offset: 0, total: 0, recent: [] })).toBe('');
  });

  it('formats the first page range', () => {
    expect(activityRangeLabel({ offset: 0, total: 37, recent: [item(), item(), item(), item(), item()] })).toBe('1–5 of 37');
  });

  it('formats a later partial page range', () => {
    expect(activityRangeLabel({ offset: 35, total: 37, recent: [item(), item()] })).toBe('36–37 of 37');
  });
});

describe('readPageSize', () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('returns each allowed size stored under SIZE_KEY', () => {
    for (const size of ACTIVITY_SIZES) {
      localStorage.setItem(SIZE_KEY, String(size));
      expect(readPageSize()).toBe(size);
    }
  });

  it('falls back to 5 when unset, invalid, or non-allowed', () => {
    expect(readPageSize()).toBe(5);
    for (const bad of ['', 'abc', '0', '7', '100', '-5']) {
      localStorage.setItem(SIZE_KEY, bad);
      expect(readPageSize()).toBe(5);
    }
  });

  it('falls back to 5 when storage throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('storage blocked');
      },
    };
    expect(readPageSize(broken)).toBe(5);
  });
});

describe('activityRow', () => {
  const now = 1_700_000_060_000;

  beforeEach(() => {
    vi.stubGlobal('chrome', {
      runtime: {
        getURL: (path: string) => `chrome-extension://test${path}`,
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders a refusal row with site text, code title, count badge, and report button', () => {
    const onReport = vi.fn();
    const row = activityRow(item({ count: 3 }), now, new Map(), onReport);

    expect(row.className).toBe('row');
    expect(row.title).toBe('POST /send');
    expect(row.querySelector('.name')?.textContent).toBe('Send message ×3');
    expect(row.querySelector('.times')?.textContent).toBe('×3');
    expect(row.querySelector('.line')?.textContent).toBe('Refused on Example Mail');

    const btn = row.querySelector<HTMLButtonElement>('.report-btn');
    expect(btn).not.toBeNull();
    expect(btn?.getAttribute('aria-label')).toBe('Report a mistake: Send message on Example Mail');
    btn?.click();
    expect(onReport).toHaveBeenCalledTimes(1);
    expect(onReport).toHaveBeenCalledWith('k1');
  });

  it('omits the count badge when count is missing or 1', () => {
    expect(activityRow(item({ count: undefined }), now).querySelector('.times')).toBeNull();
    expect(activityRow(item({ count: 1 }), now).querySelector('.times')).toBeNull();
  });

  it('renders a live-connection row with socket class, explanatory text, and no report button', () => {
    const row = activityRow(item({ socket: true, what: 'Live connection', code: 'WS wss://mail.example.com' }), now);

    expect(row.className).toBe('row socket');
    expect(row.title).toBe('WS wss://mail.example.com');
    expect(row.querySelector('.name')?.textContent).toBe('Live connection');
    expect(row.querySelector('.line')?.textContent).toBe('Not a write: OnlyRead can’t see inside them, so they stay closed');
    expect(row.querySelector('.report-btn')).toBeNull();
  });

  it('uses siteIcons when an entry carries no iconUrl', () => {
    const icons = new Map([['example', 'https://cdn.example.com/icon.png']]);
    const row = activityRow(item({ siteId: 'example', iconUrl: undefined }), now, icons);
    const img = row.querySelector<HTMLImageElement>('img');
    expect(img?.getAttribute('src')).toBe('https://cdn.example.com/icon.png');
  });

  it('sets relative time text and ISO datetime attribute', () => {
    const ts = 1_700_000_000_000;
    const row = activityRow(item({ ts }), now);
    const time = row.querySelector('time.when-ago');
    expect(time?.getAttribute('datetime')).toBe(new Date(ts).toISOString());
    expect(time?.textContent).toBe('1 min ago');
  });
});

describe('activityEmpty', () => {
  it('renders the empty state message', () => {
    const empty = activityEmpty();
    expect(empty.className).toBe('activity-empty');
    expect(empty.textContent).toContain('Nothing refused yet');
  });
});
