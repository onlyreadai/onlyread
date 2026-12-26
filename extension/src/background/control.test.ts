import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function createChromeStorageMock(initial: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { ...initial };
  const get = vi.fn(async (key: string) => ({ [key]: store[key] }));
  const set = vi.fn(async (items: Record<string, unknown>) => {
    Object.assign(store, items);
  });
  return { store, get, set, chrome: { storage: { local: { get, set } } } };
}

describe('dev control channel', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let storage: ReturnType<typeof createChromeStorageMock>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    fetchMock = vi.fn();
    storage = createChromeStorageMock();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('chrome', storage.chrome);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.resetModules();
  });

  it('refuses remote hosts, file URLs, malformed strings, null, and undefined without starting the timer', async () => {
    const control = await import('./control');
    control.init(async () => 'ok');

    for (const bad of ['https://example.com/sink', 'http://evil.localhost.example', 'file:///tmp/sink', 'not a url', null, undefined]) {
      control.configure(bad);
      await vi.advanceTimersByTimeAsync(6000);
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts localhost and 127.0.0.1 devSink URLs', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
    const control = await import('./control');
    control.init(async () => 'ok');

    control.configure('http://localhost:4321/some/path');
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/^http:\/\/localhost:4321\/__control\/next\?/);

    control.configure('http://127.0.0.1:9876/sink');
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toMatch(/^http:\/\/127\.0\.0\.1:9876\/__control\/next\?/);
  });

  it('does not fetch when no handler is registered', async () => {
    const control = await import('./control');
    control.configure('http://localhost:4000');

    await vi.advanceTimersByTimeAsync(6000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows only one poll in flight at a time on the 2-second interval', async () => {
    let resolvePoll!: (res: Response) => void;
    fetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => { resolvePoll = resolve; }),
    );
    fetchMock.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));

    const control = await import('./control');
    control.init(async () => 'ok');
    control.configure('http://127.0.0.1:4000');

    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Still in flight after two more ticks — must not start another poll.
    await vi.advanceTimersByTimeAsync(4000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolvePoll(new Response(JSON.stringify({}), { status: 200 }));
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('posts successful command results back to /__control/result with the same id and instance', async () => {
    storage = createChromeStorageMock({ controlInstanceId: 'inst42' });
    vi.stubGlobal('chrome', storage.chrome);

    const handler = vi.fn(async (cmd: { type: string; value?: number }) => ({ applied: cmd.type, value: cmd.value }));
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 7, command: { type: 'setMode', value: 2 } }), { status: 200 }))
      .mockResolvedValueOnce(new Response('', { status: 200 }));

    const control = await import('./control');
    control.init(handler);
    control.configure('http://localhost:4000');

    await vi.advanceTimersByTimeAsync(2000);

    expect(handler).toHaveBeenCalledWith({ type: 'setMode', value: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [resultUrl, resultInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(resultUrl).toBe('http://localhost:4000/__control/result');
    expect(resultInit.method).toBe('POST');
    expect(JSON.parse(String(resultInit.body))).toEqual({
      id: 7,
      instance: 'inst42',
      ok: true,
      result: { applied: 'setMode', value: 2 },
    });
  });

  it('posts { ok: false, error } when the handler throws instead of propagating', async () => {
    storage = createChromeStorageMock({ controlInstanceId: 'inst99' });
    vi.stubGlobal('chrome', storage.chrome);

    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 12, command: { type: 'boom' } }), { status: 200 }))
      .mockResolvedValueOnce(new Response('', { status: 200 }));

    const control = await import('./control');
    control.init(async () => { throw new Error('handler exploded'); });
    control.configure('http://127.0.0.1:4000');

    await vi.advanceTimersByTimeAsync(2000);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, resultInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(JSON.parse(String(resultInit.body))).toEqual({
      id: 12,
      instance: 'inst99',
      ok: false,
      error: 'handler exploded',
    });
  });

  it('reads existing instance id, generates and stores one when missing, reuses it, and URL-encodes the label', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));

    const control = await import('./control');
    control.init(async () => 'ok', async () => 'profile A & B/1');
    control.configure('http://localhost:4000');

    await vi.advanceTimersByTimeAsync(2000);
    expect(storage.set).toHaveBeenCalledTimes(1);
    const generated = storage.store.controlInstanceId as string;
    expect(typeof generated).toBe('string');
    expect(generated.length).toBeGreaterThan(0);

    const firstUrl = new URL(String(fetchMock.mock.calls[0][0]));
    expect(firstUrl.searchParams.get('instance')).toBe(generated);
    expect(firstUrl.searchParams.get('label')).toBe('profile A & B/1');
    expect(String(fetchMock.mock.calls[0][0])).toContain('label=profile%20A%20%26%20B%2F1');

    // Second tick reuses the same instance id without calling storage.set again.
    await vi.advanceTimersByTimeAsync(2000);
    expect(storage.set).toHaveBeenCalledTimes(1);
    const secondUrl = new URL(String(fetchMock.mock.calls[1][0]));
    expect(secondUrl.searchParams.get('instance')).toBe(generated);
  });

  it('swallows a failing fetch and keeps polling on the next tick', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));

    const control = await import('./control');
    control.init(async () => 'ok');
    control.configure('http://localhost:4000');

    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
