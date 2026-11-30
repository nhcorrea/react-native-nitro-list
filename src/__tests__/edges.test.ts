import {describe, expect, it, jest} from '@jest/globals';

import {createEdgeCallbacks, type EdgeCallbacksCtx} from '../edges';

function makeHarness(options?: {
  totalSize?: number;
  viewport?: number;
  itemCount?: number;
  startThreshold?: number;
  endThreshold?: number;
  maintain?: {threshold: number; animated: boolean} | null;
}) {
  let totalSize = options?.totalSize ?? 5000;
  const onEndReached = jest.fn();
  const onStartReached = jest.fn();
  const scheduleStickToEnd = jest.fn();
  const readTotalSize = jest.fn(() => totalSize);
  const ctx: EdgeCallbacksCtx = {
    onEndReached,
    onStartReached,
    onEndReachedThreshold: options?.endThreshold ?? 0.5,
    onStartReachedThreshold: options?.startThreshold ?? 0.5,
    footerSize: 0,
    paddingEnd: 0,
    suppressEdgeRearmRef: {current: false},
    anchoredEndSpaceRef: {current: undefined},
    maintainAtEndRef: {current: options?.maintain ?? null},
    itemCountRef: {current: options?.itemCount ?? 50},
    mainViewportRef: {current: options?.viewport ?? 600},
    effectivePaddingStartRef: {current: 0},
    endSpaceRef: {current: 0},
    lastScrollOffsetRef: {current: 0},
    stickToEndRef: {
      current: {
        pending: false,
        regrow: false,
        wasAtEnd: false,
        lastContent: 0,
        lastScroll: 0,
        lastViewport: 0,
      },
    },
    scrollActivityRef: {current: {dragging: false, momentum: false}},
    endEdgeStateRef: {current: {isReached: false, contentSize: 0, dataLength: 0}},
    startEdgeStateRef: {current: {isReached: false, contentSize: 0, dataLength: 0}},
    readTotalSize,
    scheduleStickToEnd,
  };
  const check = createEdgeCallbacks(ctx);
  return {
    ctx,
    check,
    onEndReached,
    onStartReached,
    scheduleStickToEnd,
    readTotalSize,
    setTotalSize: (next: number) => {
      totalSize = next;
    },
  };
}

describe('createEdgeCallbacks safe-band fast path', () => {
  it('skips readTotalSize and threshold work while scrolling far from both edges', () => {
    const h = makeHarness({totalSize: 5000, viewport: 600, startThreshold: 0.5, endThreshold: 0.5});

    // Initial check at start fires onStartReached (startThreshold = 300, endThreshold = 300).
    h.check();
    expect(h.onStartReached).toHaveBeenCalledTimes(1);
    expect(h.ctx.startEdgeStateRef.current.isReached).toBe(true);

    // Move past hysteresis (300 * 1.3 = 390): re-arms start edge and establishes safe band (300, 4100).
    h.ctx.lastScrollOffsetRef.current = 450;
    h.check(true);
    expect(h.ctx.startEdgeStateRef.current.isReached).toBe(false);

    h.readTotalSize.mockClear();
    // Scroll through the interior: must skip full edge checks completely!
    for (const y of [500, 1000, 2000, 3000, 4099]) {
      h.ctx.lastScrollOffsetRef.current = y;
      h.check(true);
    }
    expect(h.readTotalSize).not.toHaveBeenCalled();
    expect(h.onEndReached).not.toHaveBeenCalled();
    expect(h.onStartReached).toHaveBeenCalledTimes(1);

    // Reaching exact end boundary (5000 - 600 - 300 = 4100) must exit safe band and fire onEndReached!
    h.ctx.lastScrollOffsetRef.current = 4100;
    h.check(true);
    expect(h.readTotalSize).toHaveBeenCalledTimes(1);
    expect(h.onEndReached).toHaveBeenCalledTimes(1);
    expect(h.onEndReached).toHaveBeenCalledWith({distanceFromEnd: 300});

    // Moving back to exact start boundary (300) after re-arming end edge must fire onStartReached!
    h.ctx.lastScrollOffsetRef.current = 3500;
    h.check(true);
    expect(h.ctx.endEdgeStateRef.current.isReached).toBe(false);
    h.readTotalSize.mockClear();
    h.ctx.lastScrollOffsetRef.current = 300;
    h.check(true);
    expect(h.readTotalSize).toHaveBeenCalledTimes(1);
    expect(h.onStartReached).toHaveBeenCalledTimes(2);
  });

  it('invalidates the safe band on non-scroll checks and tracks lastScroll for maintainScrollAtEnd', () => {
    const h = makeHarness({
      totalSize: 5000,
      viewport: 600,
      maintain: {threshold: 0.1, animated: false},
    });
    // Start in the middle: establishes safe band (300, 4100).
    h.ctx.lastScrollOffsetRef.current = 1000;
    h.check();
    expect(h.ctx.stickToEndRef.current.wasAtEnd).toBe(false);

    h.readTotalSize.mockClear();
    h.ctx.lastScrollOffsetRef.current = 2000;
    h.check(true);
    expect(h.readTotalSize).not.toHaveBeenCalled();
    expect(h.ctx.stickToEndRef.current.lastScroll).toBe(2000);

    // Content shrinks from 5000 -> 2600 via non-scroll check: invalidates safe band and detects at-end!
    h.setTotalSize(2600);
    h.check(false);
    expect(h.readTotalSize).toHaveBeenCalledTimes(1);
    expect(h.ctx.stickToEndRef.current.wasAtEnd).toBe(true);
    expect(h.onEndReached).toHaveBeenCalledTimes(1);
  });
});
