// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { celebrate, confettiBurst } from './confetti';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.replaceChildren(); });

const reducedMotion = (matches: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: matches && query === '(prefers-reduced-motion: reduce)' }));
const addCanvas = () => { const canvas = document.createElement('canvas'); document.body.append(canvas); return canvas; };
/** Every canvas gets `ctx` (null: no 2D support), and frames are only recorded: a test runs one by calling it. */
const stubDrawing = (ctx: object | null) => {
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
  const raf = vi.fn((_frame: FrameRequestCallback) => 1);
  vi.stubGlobal('requestAnimationFrame', raf);
  return { getContext, raf };
};
const context = () => ({ setTransform: vi.fn(), clearRect: vi.fn(), save: vi.fn(), translate: vi.fn(), rotate: vi.fn(), fillRect: vi.fn(), restore: vi.fn() });

describe('confettiBurst', () => {
  it('draws nothing and removes its canvas with reduced motion', () => {
    reducedMotion(true);
    const { getContext, raf } = stubDrawing(context());
    const canvas = addCanvas();
    confettiBurst(canvas, 10, 10);
    expect(getContext).not.toHaveBeenCalled();
    expect(raf).not.toHaveBeenCalled();
    expect(canvas.isConnected).toBe(false);
  });
  it('leaves a kept canvas in the page and hidden with reduced motion', () => {
    reducedMotion(true);
    const { getContext, raf } = stubDrawing(context());
    const canvas = addCanvas();
    canvas.hidden = true;
    confettiBurst(canvas, 10, 10, true);
    expect(getContext).not.toHaveBeenCalled();
    expect(raf).not.toHaveBeenCalled();
    expect(canvas.isConnected).toBe(true);
    expect(canvas.hidden).toBe(true);
  });
  it('removes its canvas without throwing when there is no 2D context', () => {
    reducedMotion(false);
    const { getContext, raf } = stubDrawing(null);
    const canvas = addCanvas();
    expect(() => confettiBurst(canvas, 10, 10)).not.toThrow();
    expect(getContext).toHaveBeenCalledWith('2d');
    expect(raf).not.toHaveBeenCalled();
    expect(canvas.isConnected).toBe(false);
  });
  it.each([{ keep: false }, { keep: true }])('cleans up after its last frame (keep: $keep)', ({ keep }) => {
    reducedMotion(false);
    const { raf } = stubDrawing(context());
    const canvas = addCanvas();
    confettiBurst(canvas, 10, 10, keep);
    expect(canvas.isConnected).toBe(true);
    expect(canvas.hidden).toBe(false);
    raf.mock.calls[0]![0](performance.now() + 60_000); // long past the end of the burst
    expect(raf).toHaveBeenCalledTimes(1); // no further frame
    expect(canvas.isConnected).toBe(keep);
    expect(canvas.hidden).toBe(keep);
  });
});

describe('celebrate', () => {
  it('bursts from the top middle of the element, on one canvas that covers the viewport and ignores the pointer', () => {
    reducedMotion(false);
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // every piece goes straight up
    const ctx = context();
    const { raf } = stubDrawing(ctx);
    const from = document.createElement('button');
    document.body.append(from);
    vi.spyOn(from, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 200, width: 50, height: 20 } as DOMRect);
    celebrate(from);

    const canvases = document.querySelectorAll('canvas');
    expect(canvases).toHaveLength(1);
    expect(canvases[0]!.parentElement).toBe(document.body);
    const { position, inset, width, height, pointerEvents } = canvases[0]!.style;
    expect({ position, inset, width, height, pointerEvents }).toEqual({ position: 'fixed', inset: '0', width: '100vw', height: '100vh', pointerEvents: 'none' });

    expect(raf).toHaveBeenCalledTimes(1);
    raf.mock.calls[0]![0](performance.now()); // the first frame, one step up from the start
    const [x, y] = ctx.translate.mock.calls[0]!;
    expect(x).toBeCloseTo(125);
    expect(y).toBeGreaterThan(185);
    expect(y).toBeLessThan(200);
  });
});
