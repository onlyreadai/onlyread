// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { normalizeTheme, themeAttribute, applyTheme, initTheme, setTheme } from './theme';

describe('theme choice', () => {
  it('normalizes anything but light/dark to system', () => {
    expect(normalizeTheme('light')).toBe('light');
    expect(normalizeTheme('dark')).toBe('dark');
    for (const v of ['system', 'auto', '', undefined, null, 1, {}]) expect(normalizeTheme(v)).toBe('system');
  });
  it('system stamps no attribute so prefers-color-scheme decides; light/dark stamp themselves', () => {
    expect(themeAttribute('system')).toBeUndefined();
    expect(themeAttribute('light')).toBe('light');
    expect(themeAttribute('dark')).toBe('dark');
  });
  it('applyTheme sets and removes data-theme on the given root', () => {
    const root = { dataset: {} as Record<string, string> } as unknown as HTMLElement;
    applyTheme('dark', root); expect(root.dataset.theme).toBe('dark');
    applyTheme('light', root); expect(root.dataset.theme).toBe('light');
    applyTheme('system', root); expect(root.dataset.theme).toBeUndefined();
  });
});

// The stored choice, driven directly: a mock chrome.storage.local stands in for extension storage, and the
// onChanged listeners initTheme installs are captured so a test can fire a storage change itself. Each test starts
// with a fresh <html> (no data-theme), fresh mocks and no captured listeners.
type StorageListener = Parameters<typeof chrome.storage.onChanged.addListener>[0];

describe('stored theme', () => {
  let listeners: StorageListener[];
  let get: ReturnType<typeof vi.fn>;
  let set: ReturnType<typeof vi.fn>;
  const root = (): HTMLElement => document.documentElement;
  /** Fire a storage change at every listener initTheme installed. */
  const change = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    for (const l of listeners) l(changes, area as chrome.storage.AreaName);
  };

  beforeEach(() => {
    root().removeAttribute('data-theme');
    listeners = [];
    get = vi.fn(async () => ({}));
    set = vi.fn(async () => {});
    vi.stubGlobal('chrome', { storage: {
      local: { get, set },
      onChanged: { addListener: (l: StorageListener) => { listeners.push(l); } },
    } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    root().removeAttribute('data-theme');
  });

  describe('initTheme', () => {
    it.each(['light', 'dark'] as const)('reads a stored %s, returns it and stamps it on <html>', async (t) => {
      get.mockResolvedValue({ theme: t });
      await expect(initTheme()).resolves.toBe(t);
      expect(get).toHaveBeenCalledWith('theme');
      expect(root().getAttribute('data-theme')).toBe(t);
    });
    it.each([
      ['missing', {}],
      ['system', { theme: 'system' }],
      ['an unknown string', { theme: 'blue' }],
      ['null', { theme: null }],
      ['a number', { theme: 1 }],
    ])('falls back to system and stamps no data-theme when the stored value is %s', async (_, stored) => {
      root().setAttribute('data-theme', 'dark'); // left over from before: System must clear it
      get.mockResolvedValue(stored);
      await expect(initTheme()).resolves.toBe('system');
      expect(root().hasAttribute('data-theme')).toBe(false);
    });
    it('falls back to system when the storage read is rejected, and still follows later changes', async () => {
      get.mockRejectedValue(new Error('storage unavailable'));
      await expect(initTheme()).resolves.toBe('system');
      expect(root().hasAttribute('data-theme')).toBe(false);
      expect(listeners).toHaveLength(1);
      change({ theme: { newValue: 'dark' } }, 'local');
      expect(root().getAttribute('data-theme')).toBe('dark');
    });
    it('installs exactly one change listener', async () => {
      get.mockResolvedValue({ theme: 'light' });
      await initTheme();
      expect(listeners).toHaveLength(1);
    });
  });

  describe('later storage changes', () => {
    beforeEach(async () => {
      get.mockResolvedValue({ theme: 'light' });
      await initTheme();
      expect(root().getAttribute('data-theme')).toBe('light');
    });
    it('applies a new local choice', () => {
      change({ theme: { oldValue: 'light', newValue: 'dark' } }, 'local');
      expect(root().getAttribute('data-theme')).toBe('dark');
      change({ theme: { oldValue: 'dark', newValue: 'light' } }, 'local');
      expect(root().getAttribute('data-theme')).toBe('light');
    });
    it.each([
      ['System', 'system'],
      ['an invalid value', 'blue'],
      ['a removed key', undefined],
    ])('removes data-theme for %s', (_, newValue) => {
      change({ theme: { oldValue: 'light', newValue } }, 'local');
      expect(root().hasAttribute('data-theme')).toBe(false);
    });
    it('ignores a local change to other keys', () => {
      change({ other: { newValue: 'dark' } }, 'local');
      expect(root().getAttribute('data-theme')).toBe('light');
    });
    it.each(['sync', 'session', 'managed'])('ignores a theme change in %s storage', (area) => {
      change({ theme: { oldValue: 'light', newValue: 'dark' } }, area);
      expect(root().getAttribute('data-theme')).toBe('light');
    });
  });

  describe('setTheme', () => {
    it.each(['light', 'dark'] as const)('stamps %s and saves it', async (t) => {
      await setTheme(t);
      expect(root().getAttribute('data-theme')).toBe(t);
      expect(set).toHaveBeenCalledTimes(1);
      expect(set).toHaveBeenCalledWith({ theme: t });
    });
    it('removes data-theme for system and saves it', async () => {
      root().setAttribute('data-theme', 'dark');
      await setTheme('system');
      expect(root().hasAttribute('data-theme')).toBe(false);
      expect(set).toHaveBeenCalledTimes(1);
      expect(set).toHaveBeenCalledWith({ theme: 'system' });
    });
    it('applies the choice before the save settles', async () => {
      let seen: string | null = null;
      set.mockImplementation(async () => { seen = root().getAttribute('data-theme'); });
      await setTheme('dark');
      expect(seen).toBe('dark');
    });
    it('rejects when the save fails', async () => {
      set.mockRejectedValue(new Error('quota exceeded'));
      await expect(setTheme('dark')).rejects.toThrow('quota exceeded');
      expect(set).toHaveBeenCalledWith({ theme: 'dark' });
    });
  });
});
