import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The lock's own copy of the PIN and the wrong-PIN count, with storage replaced: `store` is what a read returns and
// `failGet` makes the next read reject. Every read takes the stricter of the copy and storage, so an outside write the
// copy has not seen can raise protection at once and never lower it. Made-up PINs and counts only.
let store: Record<string, unknown>;
let failGet = false;
let writes = 0;
let lock: typeof import('./lock-state');

const PIN = { salt: 'made-up-salt', hash: 'made-up-hash', iterations: 1 };
const keysOf = (k: string | string[]) => (Array.isArray(k) ? k : [k]);

beforeEach(async () => {
  vi.resetModules(); // a fresh worker: the copy starts empty and storage is read once more
  store = {}; failGet = false; writes = 0;
  vi.stubGlobal('chrome', { storage: { local: {
    get: async (k: string | string[]) => {
      if (failGet) throw new Error('IO error');
      return Object.fromEntries(keysOf(k).filter((x) => x in store).map((x) => [x, structuredClone(store[x])]));
    },
    set: async (o: Record<string, unknown>) => { writes++; Object.assign(store, structuredClone(o)); },
    remove: async (k: string | string[]) => { writes++; for (const x of keysOf(k)) delete store[x]; },
  } } });
  lock = await import('./lock-state');
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('the PIN the lock checks against', () => {
  // A page can write settingsPin and send a settings message before the write's change event reaches the worker, so
  // storage may hold a PIN the copy has not seen. It must count.
  it('reports a PIN storage holds when the copy has none', async () => {
    store.settingsPin = PIN;
    expect(await lock.lockPin()).toEqual(PIN);
  });

  // Storage only, with the copy loaded empty: a page writes a PIN straight to storage and the change event has not
  // reached the worker, so the copy never saw it. The read has to come from storage, not from a copy that took the PIN
  // in at startup.
  it('reports a PIN written to storage after an empty startup read', async () => {
    await lock.loadLockState();
    store.settingsPin = PIN;
    expect(await lock.lockPin()).toEqual(PIN);
  });

  // The other way round: storage losing the PIN must not hand the lock back.
  it('keeps reporting a PIN the copy holds after storage loses it', async () => {
    store.settingsPin = PIN;
    await lock.loadLockState();
    delete store.settingsPin;
    expect(await lock.lockPin()).toEqual(PIN);
  });

  it('reports no PIN when neither place holds one', async () => {
    expect(await lock.lockPin()).toBeUndefined();
  });
});

describe('the wrong-PIN count and its wait', () => {
  // Each field is the larger of the two on its own: a count raised in storage with an older wait still counts.
  it('takes the larger count from storage and the later wait from the copy', async () => {
    store.pinFailures = { count: 9, retryAt: 1_000 };
    await lock.loadLockState();
    lock.noteLockValue('pinFailures', { count: 5, retryAt: 2_000 });
    expect(await lock.lockFailures()).toEqual({ count: 9, retryAt: 2_000 });
  });

  it('takes the larger count from the copy and the later wait from storage', async () => {
    store.pinFailures = { count: 1, retryAt: 9_000 };
    await lock.loadLockState();
    lock.noteLockValue('pinFailures', { count: 6, retryAt: 1_000 });
    expect(await lock.lockFailures()).toEqual({ count: 6, retryAt: 9_000 });
  });

  it('counts what storage holds when the copy has none', async () => {
    store.pinFailures = { count: 4, retryAt: 0 };
    expect(await lock.lockFailures()).toEqual({ count: 4, retryAt: 0 });
  });

  // Raising the wait is not a lowering, so an outside retryAt of 1e15 is let stand; without the cap it would keep the
  // person from ever entering their PIN.
  it('caps a stored wait far in the future at the longest the background sets', async () => {
    const now = 1_000_000;
    store.pinFailures = { count: 9, retryAt: 1e15 };
    expect(await lock.lockFailures(now)).toEqual({ count: 9, retryAt: now + lock.MAX_PIN_WAIT_MS });
  });

  it('leaves a wait inside the cap as it is', async () => {
    const now = 1_000_000;
    store.pinFailures = { count: 5, retryAt: now + 30_000 };
    expect((await lock.lockFailures(now)).retryAt).toBe(now + 30_000);
  });

  it('reads a record that is missing or not a record as no failures', async () => {
    store.pinFailures = 42;
    expect(await lock.lockFailures(1_000)).toEqual({ count: 0, retryAt: 0 });
  });
});

// Storage failing must cost the lock nothing but the second opinion: the copy alone decides, and nothing throws.
describe('a storage read that fails', () => {
  it('falls back to the copy for the PIN instead of throwing', async () => {
    await lock.loadLockState();
    lock.noteLockValue('settingsPin', PIN);
    failGet = true;
    expect(await lock.lockPin()).toEqual(PIN);
  });

  it('falls back to the copy for the count instead of throwing', async () => {
    await lock.loadLockState();
    lock.noteLockValue('pinFailures', { count: 3, retryAt: 4_000 });
    failGet = true;
    expect(await lock.lockFailures(1_000)).toEqual({ count: 3, retryAt: 4_000 });
  });

  it('reports nothing rather than throwing when there is no copy either', async () => {
    failGet = true;
    expect(await lock.lockPin()).toBeUndefined();
    expect(await lock.lockFailures(0)).toEqual({ count: 0, retryAt: 0 });
  });

  // A failed startup read is tried again, not cached: the worker that woke to a broken storage read is not blind after.
  // The load itself has to resolve, not just the fallback read behind it.
  it('reads storage again after a failed startup read', async () => {
    failGet = true;
    expect(await lock.lockPin()).toBeUndefined();
    failGet = false;
    store.settingsPin = PIN;
    await expect(lock.loadLockState()).resolves.toBeUndefined();
    expect(await lock.lockPin()).toEqual(PIN);
  });
});

// The background's own writes (writePin, setPinFailures) and the outside writes its check lets stand reach the copy
// through noteLockValue.
describe('the copy the background keeps', () => {
  it('takes the value the background writes, for either key', async () => {
    await lock.loadLockState();
    lock.noteLockValue('settingsPin', PIN);
    lock.noteLockValue('pinFailures', { count: 2, retryAt: 3_000 });
    expect(await lock.lockPin()).toEqual(PIN);
    expect(await lock.lockFailures(1_000)).toEqual({ count: 2, retryAt: 3_000 });
  });

  it('clears the PIN when the background removes it', async () => {
    await lock.loadLockState();
    lock.noteLockValue('settingsPin', PIN);
    lock.noteLockValue('settingsPin', undefined);
    expect(await lock.lockPin()).toBeUndefined();
  });

  it('reads a value that is not a record as no PIN and no failures', async () => {
    await lock.loadLockState();
    lock.noteLockValue('settingsPin', 'not-a-pin');
    lock.noteLockValue('pinFailures', 'not-failures');
    expect(await lock.lockPin()).toBeUndefined();
    expect(await lock.lockFailures(0)).toEqual({ count: 0, retryAt: 0 });
  });

  // Memory only: reading the lock never writes storage.
  it('writes nothing to storage', async () => {
    await lock.loadLockState();
    lock.noteLockValue('settingsPin', PIN);
    await lock.lockPin();
    await lock.lockFailures();
    expect(writes).toBe(0);
  });
});
