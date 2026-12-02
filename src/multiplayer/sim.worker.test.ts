import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  game: { tick: 0 },
  step: vi.fn(),
  next: vi.fn(() => ({ kind: 'snapshot', seq: 1, base: 0, state: { tick: 0 }, patches: {} })),
}));
vi.mock('@/game/config', () => ({ CONFIG: { ticksPerSec: 10 } }));
vi.mock('./rules', () => ({ startWorld: vi.fn() }));
vi.mock('./snapshots', () => ({ SnapshotWriter: class { next = mocks.next; } }));
vi.mock('./sync', () => ({
  AuthoritativeHost: class {
    game = mocks.game;
    init() {}
    emitKeyframe() { return new Uint8Array([1]); }
    stats() { return {}; }
    step = mocks.step;
  },
  AuthoritativeGuest: class {},
}));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); vi.clearAllMocks(); });

describe('multiplayer worker pacing', () => {
  it('batches 2x ticks, reuses host diffs, and sends orders immediately', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    let seq = 1;
    mocks.game.tick = 0;
    mocks.step.mockImplementation((ticks: number) => {
      mocks.game.tick += ticks;
      const snapshot = { kind: 'snapshot', seq: ++seq, base: seq - 1, state: { tick: mocks.game.tick }, patches: {} };
      return { bytes: new Uint8Array([seq]), packet: { snapshot }, notices: [] };
    });
    const worker = { postMessage: vi.fn(), onmessage: undefined as ((event: MessageEvent) => void) | undefined };
    vi.stubGlobal('self', worker);
    await import('./sim.worker');
    const send = (data: unknown) => worker.onmessage?.({ data } as MessageEvent);
    send({ kind: 'init' });
    send({ kind: 'play', playing: true, speed: 2 });
    vi.advanceTimersByTime(1000);
    expect(mocks.step).toHaveBeenCalledTimes(15);
    expect(mocks.game.tick).toBe(19);
    expect(mocks.next).toHaveBeenCalledTimes(1);

    const calls = mocks.step.mock.calls.length;
    send({ kind: 'action', countryId: 0, action: { type: 'attack', cell: 1 } });
    expect(mocks.step).toHaveBeenCalledTimes(calls + 1);
    expect(mocks.step).toHaveBeenLastCalledWith(0, [{ c: 0, a: { type: 'attack', cell: 1 } }], 2);

    send({ kind: 'refresh' });
    vi.advanceTimersByTime(200);
    const frames = worker.postMessage.mock.calls.map(call => call[0]).filter(message => message.kind === 'frame');
    expect(frames.length).toBeGreaterThan(3);
    for (let i = 1; i < frames.length; i++) {
      const frame = frames[i], previous = frames[i - 1];
      if (!frame || !previous) throw new Error('Missing screen frame');
      expect(frame.snapshot.seq).toBe(previous.snapshot.seq + 1);
      expect(frame.snapshot.base).toBe(frame.snapshot.base === 0 ? 0 : previous.snapshot.seq);
    }
    expect(mocks.next).toHaveBeenCalledTimes(2);
    vi.clearAllTimers();
  });
});