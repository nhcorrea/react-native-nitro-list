import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import {View} from 'react-native';
import {act} from 'react-test-renderer';

import {clearWarnDevOnceForTests} from '../devWarnings';
import {itemKey, makeItems, renderNitroList, type NitroListHarness} from './helpers/harness';

describe('hidden list 0x0 measurement protection', () => {
  let harness: NitroListHarness;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    harness?.unmount();
    jest.useRealTimers();
    clearWarnDevOnceForTests();
  });

  it('ignores 0x0 cell measurements while the list viewport is hidden and preserves sizes on reveal', () => {
    harness = renderNitroList({
      data: makeItems(40),
      renderItem: () => null,
      estimatedItemSize: 100,
      keyExtractor: itemKey,
      recycleItems: true,
    });
    harness.layout(400, 600);
    harness.frame();

    harness.measureAllCells(() => 140);
    harness.frame();
    expect(harness.handle.getItemSize(0)).toBe(140);
    expect(harness.handle.getItemSize(1)).toBe(140);
    const totalBeforeHide = harness.handle.getTotalSize();

    // Capture the onLayout callbacks of mounted cells before the container collapses to 0x0,
    // mirroring the native layout pass that delivers 0x0 to the scroller and mounted cells together.
    const cell0 = harness.cellInstances().get(0)!;
    const cell1 = harness.cellInstances().get(1)!;
    const onLayout0 = cell0.findAll((node) => node.type === View && node.props.onLayout != null)[0]
      .props.onLayout;
    const onLayout1 = cell1.findAll((node) => node.type === View && node.props.onLayout != null)[0]
      .props.onLayout;

    // Hide the list (e.g. inactive tab / display: none -> 0x0 layout)
    harness.layout(0, 0);
    // Cells report 0x0 while hidden; these must not overwrite known sizes
    act(() => {
      onLayout0({nativeEvent: {layout: {x: 0, y: 0, width: 0, height: 0}}});
      onLayout1({nativeEvent: {layout: {x: 0, y: 0, width: 0, height: 0}}});
    });
    harness.frame();

    expect(harness.handle.getItemSize(0)).toBe(140);
    expect(harness.handle.getItemSize(1)).toBe(140);
    expect(harness.handle.getTotalSize()).toBe(totalBeforeHide);

    // Reveal the list again and report updated measurements
    harness.layout(400, 600);
    harness.frame();
    harness.measureCell(0, 160);
    harness.frame();
    expect(harness.handle.getItemSize(0)).toBe(160);
    expect(harness.handle.getItemSize(1)).toBe(140);
  });

  it('still records genuine zero-height rows when the list viewport is visible', () => {
    harness = renderNitroList({
      data: makeItems(40),
      renderItem: () => null,
      estimatedItemSize: 100,
      keyExtractor: itemKey,
    });
    harness.layout(400, 600);
    harness.frame();

    harness.measureCell(0, 0);
    harness.frame();
    expect(harness.handle.getItemSize(0)).toBe(0);
    // Unmeasured rows stay at the positive estimate
    expect(harness.handle.getItemSize(20)).toBe(100);
  });

  it('still resets measured sizes when cross-axis width changes while hidden', () => {
    harness = renderNitroList({
      data: makeItems(30),
      renderItem: () => null,
      estimatedItemSize: 100,
      keyExtractor: itemKey,
    });
    harness.layout(400, 600);
    harness.frame();
    harness.measureAllCells(() => 150);
    harness.frame();
    expect(harness.handle.getItemSize(0)).toBe(150);

    // Collapse while hidden, then reveal at a rotated cross-axis width (600 != 400)
    harness.layout(0, 0);
    harness.layout(600, 400);
    harness.frame();
    // Cross-axis change invalidates old measurements back to estimate until remeasured
    expect(harness.handle.getItemSize(0)).toBe(100);
  });
});
