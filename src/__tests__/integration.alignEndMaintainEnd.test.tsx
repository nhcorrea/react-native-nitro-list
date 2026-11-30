import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {Text} from 'react-native';
import {act} from 'react-test-renderer';

import {clearWarnDevOnceForTests} from '../devWarnings';
import {MVCP_ANCHOR_BASE} from '../mvcp';
import {resetNativeHostCacheForTests} from '../nativeHost';
import {itemKey, makeItems, renderNitroList, type NitroListHarness} from './helpers/harness';
import {
  getMockNativeHostSessionsForTests,
  resetMockNativeHostForTests,
  setNativeHostMockEnabledForTests,
} from './helpers/mockNitroModules';

const VIEWPORT_W = 400;
const VIEWPORT_H = 600;

describe('alignItemsAtEnd + maintainScrollAtEnd stability', () => {
  let harness: NitroListHarness;
  let warnSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    jest.useFakeTimers();
    setNativeHostMockEnabledForTests(false);
    resetNativeHostCacheForTests();
    resetMockNativeHostForTests();
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    harness?.unmount();
    jest.useRealTimers();
    clearWarnDevOnceForTests();
    setNativeHostMockEnabledForTests(false);
    resetNativeHostCacheForTests();
    resetMockNativeHostForTests();
    warnSpy.mockRestore();
  });

  async function drive(sizeFor: (index: number) => number, steps = 8): Promise<void> {
    for (let s = 0; s < steps; s++) {
      harness.measureAllCells(sizeFor);
      await harness.settle(20);
    }
  }

  function mvcpAnchorTop(): number {
    const anchors = harness.renderer.root.findAll(
      (node) => typeof node.props?.top === 'number' && node.props.top >= MVCP_ANCHOR_BASE / 2,
    );
    if (anchors.length === 0) throw new Error('MVCP anchor is not rendered');
    return anchors[0].props.top as number;
  }

  it('keeps short lists pinned to the bottom without spurious scroll when a row resizes below viewport', async () => {
    const items = makeItems(4);
    harness = renderNitroList({
      data: items,
      renderItem: () => null,
      estimatedItemSize: 100,
      keyExtractor: itemKey,
      alignItemsAtEnd: true,
      maintainScrollAtEnd: true,
    });
    harness.layout(VIEWPORT_W, VIEWPORT_H);
    await drive(() => 100, 4);

    expect(harness.handle.getFirstItemOffset()).toBe(200);
    expect(harness.lastScrollTop()).toBe(0);
    const commandsBefore = harness.scrollCommands.length;

    // Resize row 1 from 100 -> 180 (totalSize 400 -> 480, still < 600).
    harness.measureCell(1, 180);
    await harness.settle(40);

    expect(harness.handle.getFirstItemOffset()).toBe(120);
    expect(harness.lastScrollTop()).toBe(0);
    expect(harness.scrollCommands.length).toBe(commandsBefore);
    // Newest row (index 3) remains visually pinned at y = 500..600.
    const visualLastTop = harness.handle.getFirstItemOffset() + harness.handle.getItemOffset(3) - harness.lastScrollTop();
    expect(visualLastTop).toBe(500);
  });

  it('sticks to the exact bottom without overshoot when a short list grows past the viewport on append', async () => {
    const items = makeItems(4);
    harness = renderNitroList({
      data: items,
      renderItem: () => null,
      estimatedItemSize: 100,
      getFixedItemSize: () => 100,
      keyExtractor: itemKey,
      alignItemsAtEnd: true,
      maintainScrollAtEnd: true,
    });
    harness.layout(VIEWPORT_W, VIEWPORT_H);
    await harness.settle(40);

    expect(harness.handle.getFirstItemOffset()).toBe(200);
    expect(harness.lastScrollTop()).toBe(0);

    // Append 3 messages: totalSize 400 -> 700, alignPad 200 -> 0, exact maxScroll = 100.
    harness.update({data: makeItems(7)});
    await harness.settle(40);

    expect(harness.handle.getFirstItemOffset()).toBe(0);
    expect(harness.lastScrollTop()).toBe(100);
    expect(Math.max(...harness.scrollCommands.map((c) => c.y))).toBeLessThanOrEqual(100);
    const visualLastTop = harness.handle.getFirstItemOffset() + harness.handle.getItemOffset(6) - harness.lastScrollTop();
    expect(visualLastTop).toBe(500);
  });

  it('keeps the newest row in place without overshoot when a short list prepends older messages (with and without mvcp.data)', async () => {
    for (const mvcpData of [false, true]) {
      const initial = makeItems(4, 100);
      harness = renderNitroList({
        data: initial,
        renderItem: () => null,
        estimatedItemSize: 100,
        getFixedItemSize: () => 100,
        keyExtractor: itemKey,
        alignItemsAtEnd: true,
        maintainScrollAtEnd: true,
        maintainVisibleContentPosition: {data: mvcpData, size: true},
      });
      harness.layout(VIEWPORT_W, VIEWPORT_H);
      await harness.settle(40);

      expect(harness.handle.getFirstItemOffset()).toBe(200);
      const visualLastBefore =
        harness.handle.getFirstItemOffset() + harness.handle.getItemOffset(3) - harness.lastScrollTop();
      expect(visualLastBefore).toBe(500);

      // Prepend 5 older messages: totalSize 400 -> 900, alignPad 200 -> 0, target scroll = 300.
      const prepended = [...makeItems(5, 0), ...initial];
      harness.update({data: prepended});
      await harness.settle(40);

      expect(harness.handle.getFirstItemOffset()).toBe(0);
      expect(harness.lastScrollTop()).toBeCloseTo(300, 1);
      if (harness.scrollCommands.length > 0) {
        expect(Math.max(...harness.scrollCommands.map((c) => c.y))).toBeLessThanOrEqual(300.5);
      }
      const visualLastAfter =
        harness.handle.getFirstItemOffset() + harness.handle.getItemOffset(8) - harness.lastScrollTop();
      expect(visualLastAfter).toBeCloseTo(visualLastBefore, 1);

      harness.unmount();
    }
  });

  it('keeps the last visible row anchored when loading older messages on a tall list with mvcp.data and does not yank', async () => {
    const initial = makeItems(20, 100);
    harness = renderNitroList({
      data: initial,
      renderItem: () => null,
      estimatedItemSize: 100,
      keyExtractor: itemKey,
      alignItemsAtEnd: true,
      maintainScrollAtEnd: true,
      maintainVisibleContentPosition: {data: true, size: true},
    });
    harness.layout(VIEWPORT_W, VIEWPORT_H);
    await drive(() => 100, 4);

    // Scroll near the end (within default threshold 0.1 * 600 = 60dp, so wasAtEnd = true).
    harness.scroll(1360);
    await drive(() => 100, 3);
    const anchorBefore = mvcpAnchorTop();
    const commandsBefore = harness.scrollCommands.length;
    const visualLastBefore =
      harness.handle.getFirstItemOffset() + harness.handle.getItemOffset(19) - harness.lastScrollTop();

    // Load 5 older messages (+500dp): MVCP must keep exact visual offset (1860), without yanking to 1900.
    harness.update({data: [...makeItems(5, 0), ...initial]});
    await harness.settle(50);

    expect(harness.lastScrollTop()).toBeCloseTo(1860, 1);
    expect(mvcpAnchorTop()).toBeCloseTo(anchorBefore + 500, 1);
    expect(harness.scrollCommands.length).toBe(commandsBefore);
    const visualLastAfter =
      harness.handle.getFirstItemOffset() + harness.handle.getItemOffset(24) - harness.lastScrollTop();
    expect(visualLastAfter).toBeCloseTo(visualLastBefore, 1);
  });

  it('keeps the newest row pinned when loading older messages on a tall list without mvcp.data', async () => {
    const initial = makeItems(20, 100);
    harness = renderNitroList({
      data: initial,
      renderItem: () => null,
      estimatedItemSize: 100,
      keyExtractor: itemKey,
      alignItemsAtEnd: true,
      maintainScrollAtEnd: true,
    });
    harness.layout(VIEWPORT_W, VIEWPORT_H);
    await drive(() => 100, 4);

    harness.scroll(1400);
    await drive(() => 100, 3);

    harness.update({data: [...makeItems(5, 0), ...initial]});
    await drive(() => 100, 6);

    expect(harness.lastScrollTop()).toBeCloseTo(1900, 1);
    const visualLastAfter =
      harness.handle.getFirstItemOffset() + harness.handle.getItemOffset(24) - harness.lastScrollTop();
    expect(visualLastAfter).toBeCloseTo(500, 1);
  });

  it('keeps the last visible row in place when rows above or at the bottom resize', async () => {
    const items = makeItems(20);
    harness = renderNitroList({
      data: items,
      renderItem: () => null,
      estimatedItemSize: 100,
      keyExtractor: itemKey,
      alignItemsAtEnd: true,
      maintainScrollAtEnd: true,
    });
    harness.layout(VIEWPORT_W, VIEWPORT_H);
    await drive(() => 100, 4);

    harness.scroll(1400);
    await drive(() => 100, 3);
    const commandsBeforeAbove = harness.scrollCommands.length;
    const anchorBefore = mvcpAnchorTop();

    // Row 12 (above viewport) grows 100 -> 180 (+80): handled atomically by MVCP without extra scrollTo.
    harness.measureCell(12, 180);
    await harness.settle(50);

    expect(harness.lastScrollTop()).toBeCloseTo(1480, 1);
    expect(mvcpAnchorTop()).toBeCloseTo(anchorBefore + 80, 1);
    expect(harness.scrollCommands.length).toBe(commandsBeforeAbove);

    // Last row (index 19) grows 100 -> 180 (+80): maintainScrollAtEnd scrolls to keep its bottom pinned.
    harness.measureCell(19, 180);
    await harness.settle(60);

    expect(harness.lastScrollTop()).toBeCloseTo(1560, 1);
    const lastBottomVisual =
      harness.handle.getFirstItemOffset() +
      harness.handle.getItemOffset(19) +
      harness.handle.getItemSize(19) -
      harness.lastScrollTop();
    expect(lastBottomVisual).toBeCloseTo(VIEWPORT_H, 1);
  });

  it('triggers maintainScrollAtEnd and updates alignPad when Native Host reports row resize via onContentSize', async () => {
    setNativeHostMockEnabledForTests(true);
    resetNativeHostCacheForTests();
    const items = makeItems(5);
    harness = renderNitroList({
      data: items,
      recycleItems: true,
      estimatedItemSize: 100,
      keyExtractor: itemKey,
      alignItemsAtEnd: true,
      maintainScrollAtEnd: true,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    harness.layout(VIEWPORT_W, VIEWPORT_H);
    await harness.settle(40);

    expect(harness.handle.getFirstItemOffset()).toBe(100);
    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    expect(session).toBeDefined();

    // Initial visible rows measured at 100dp on the UI thread (totalSize = 500, alignPad = 100).
    for (let i = 0; i < 5; i++) harness.mirror.core.setItemSize(i, 100);
    harness.mirror.core.getTotalSize();
    await act(async () => {
      session.onContentSize(500, harness.mirror.core.getLayoutVersion());
    });
    await harness.settle(40);
    expect(harness.handle.getFirstItemOffset()).toBe(100);

    // Simulate Native Host measuring row 4 growing from 100 -> 250 (totalSize 500 -> 650) on UI thread.
    harness.mirror.core.setItemSize(4, 250);
    harness.mirror.core.getTotalSize();
    await act(async () => {
      session.onContentSize(650, harness.mirror.core.getLayoutVersion());
    });
    await harness.settle(60);

    expect(harness.handle.getFirstItemOffset()).toBe(0);
    expect(harness.lastScrollTop()).toBeCloseTo(50, 1);
  });

  it('keeps the newest row visible when the viewport shrinks (e.g. keyboard opens) and keeps sticking on subsequent appends', async () => {
    const items = makeItems(20);
    harness = renderNitroList({
      data: items,
      renderItem: () => null,
      estimatedItemSize: 100,
      getFixedItemSize: () => 100,
      keyExtractor: itemKey,
      alignItemsAtEnd: true,
      maintainScrollAtEnd: true,
    });
    harness.layout(VIEWPORT_W, VIEWPORT_H);
    await harness.settle(40);

    // Move to bottom: totalSize=2000, viewport=600, maxScroll=1400.
    harness.scroll(1400);
    await harness.settle(40);

    // Keyboard opens, shrinking viewport from 600 -> 320: must stick to 2000 - 320 = 1680.
    harness.layout(VIEWPORT_W, 320);
    await harness.settle(60);
    expect(harness.lastScrollTop()).toBeCloseTo(1680, 1);

    // Appending a new message while keyboard is open must still stick to 2100 - 320 = 1780!
    harness.update({data: makeItems(21)});
    await harness.settle(60);
    expect(harness.lastScrollTop()).toBeCloseTo(1780, 1);
  });
});
