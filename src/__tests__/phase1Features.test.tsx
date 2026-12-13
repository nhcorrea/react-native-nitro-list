import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {Text} from 'react-native';

import {clearWarnDevOnceForTests} from '../devWarnings';
import {itemKey, makeItems, renderNitroList, type NitroListHarness} from './helpers/harness';

describe('Phase 1 features: dataKey, viewPositionFallback, 120Hz budget warning', () => {
  let harness: NitroListHarness;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    harness?.unmount();
    jest.useRealTimers();
    jest.restoreAllMocks();
    clearWarnDevOnceForTests();
  });

  it('resets measurements and scroll position cleanly when dataKey changes without unmounting', () => {
    const feedA = Array.from({length: 80}, (_, i) => `a-${i}`);
    const feedB = Array.from({length: 60}, (_, i) => `b-${i}`);
    const renderedIds: string[] = [];

    harness = renderNitroList({
      data: feedA,
      dataKey: 'feed-a',
      renderItem: ({item}) => {
        renderedIds.push(item);
        return <Text>{item}</Text>;
      },
      estimatedItemSize: 100,
      keyExtractor: itemKey,
      recycleItems: true,
    });
    harness.layout(400, 600);
    harness.frame();
    harness.measureAllCells(() => 150);
    harness.frame();
    expect(harness.handle.getItemSize(0)).toBe(150);

    harness.scroll(2400);
    harness.frame();
    expect(harness.lastScrollTop()).toBe(2400);

    renderedIds.length = 0;
    harness.update({
      data: feedB,
      dataKey: 'feed-b',
    });
    harness.frame();

    // Switching dataKey resets scroll to top (0) and discards old measurements from feedA.
    expect(harness.lastScrollTop()).toBe(0);
    expect(harness.handle.getItemSize(0)).toBe(100);
    expect(renderedIds.some((id) => id.startsWith('b-'))).toBe(true);
  });

  it('applies initialScrollIndex when switching dataKey to a new dataset', async () => {
    const feedA = Array.from({length: 50}, (_, i) => `a-${i}`);
    const feedB = Array.from({length: 100}, (_, i) => `b-${i}`);

    harness = renderNitroList({
      data: feedA,
      dataKey: 'conv-1',
      renderItem: () => null,
      estimatedItemSize: 100,
      keyExtractor: itemKey,
      getFixedItemSize: () => 100,
    });
    harness.layout(400, 600);
    await harness.settle(50);
    expect(harness.lastScrollTop()).toBe(0);

    harness.update({
      data: feedB,
      dataKey: 'conv-2',
      initialScrollIndex: 25,
    });
    await harness.settle(500);

    expect(harness.lastScrollTop()).toBe(2500);
  });

  it('honors viewPositionFallback for oversized items while preserving viewPosition for fitting items', async () => {
    const items = makeItems(30);
    const heights = (index: number) => (index === 10 ? 1200 : 100);

    harness = renderNitroList({
      data: items,
      renderItem: () => null,
      estimatedItemSize: 100,
      keyExtractor: itemKey,
      getFixedItemSize: (_item, index) => heights(index),
    });
    harness.layout(400, 600);
    await harness.settle(50);

    // Oversized item 10: offset = 1000, height = 1200, viewport = 600.
    // With viewPosition = 0.5 and fallback = 'start', aligns to top (1000) instead of 1300.
    const startJump = harness.handle.scrollToIndex({
      index: 10,
      animated: false,
      viewPosition: 0.5,
      viewPositionFallback: 'start',
    });
    await harness.settle(500);
    await startJump;
    expect(harness.lastScrollTop()).toBe(1000);

    // With viewPosition = 0.5 and fallback = 'end', aligns bottom of item (2200) with bottom of viewport -> 1600.
    const endJump = harness.handle.scrollToIndex({
      index: 10,
      animated: false,
      viewPosition: 0.5,
      viewPositionFallback: 'end',
    });
    await harness.settle(500);
    await endJump;
    expect(harness.lastScrollTop()).toBe(1600);

    // Fitting item 15 (height 100 <= viewport 600): uses viewPosition = 0.5 -> offset - 0.5*(600-100).
    // Offset of item 15 = 10*100 + 1200 + 4*100 = 2600; target = 2600 - 250 = 2350.
    const fitJump = harness.handle.scrollToIndex({
      index: 15,
      animated: false,
      viewPosition: 0.5,
      viewPositionFallback: 'start',
    });
    await harness.settle(500);
    await fitJump;
    expect(harness.lastScrollTop()).toBe(2350);
  });

  it('emits a one-time 120Hz frame budget warning in __DEV__ when renderItem exceeds 8.3ms', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    let fakeNow = 1000;
    const perfSpy = jest.spyOn(globalThis.performance, 'now').mockImplementation(() => fakeNow);

    harness = renderNitroList({
      data: makeItems(10),
      renderItem: ({index}) => {
        // Simulate a 14.5ms render on every cell
        fakeNow += 14.5;
        return <Text>{index}</Text>;
      },
      estimatedItemSize: 100,
      keyExtractor: itemKey,
      getFixedItemSize: () => 100,
    });
    harness.layout(400, 600);
    harness.frame();

    const slowWarnings = warnSpy.mock.calls
      .map((args) => String(args[0]))
      .filter((msg) => msg.includes('120 Hz frame budget'));
    expect(slowWarnings.length).toBe(1);
    expect(slowWarnings[0]).toContain('14.5 ms');
    perfSpy.mockRestore();
  });
});
