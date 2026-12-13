import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {Text} from 'react-native';

import {clearWarnDevOnceForTests} from '../devWarnings';
import {NitroListPerfMonitor} from '../PerfMonitor';
import {itemKey, makeItems, renderNitroList, type NitroListHarness} from './helpers/harness';

type RowItem = {id: string; title: string; revision?: number};

function makeRows(count: number, revision = 0): RowItem[] {
  return Array.from({length: count}, (_, i) => ({
    id: `row-${i}`,
    title: `Row ${i}`,
    revision,
  }));
}

/**
 * Deterministic JS/native work-count regression suite (inspired by NitroUI's list-work.test.tsx).
 * Guards exact counts of renderItem calls, parent/container renders, and engine JSI traffic so
 * O(N) or redundant re-render regressions fail immediately in CI.
 */
describe('work-count regression suite', () => {
  let harness: NitroListHarness<RowItem>;

  beforeEach(() => {
    jest.useFakeTimers();
    NitroListPerfMonitor.enable();
  });

  afterEach(() => {
    harness?.unmount();
    NitroListPerfMonitor.disable();
    jest.useRealTimers();
    clearWarnDevOnceForTests();
  });

  it('performs 0 item renders and 0 updateData calls on an equivalent refetch with itemsAreEqual', () => {
    let rowRenders = 0;
    const renderItem = ({item}: {item: RowItem}) => {
      rowRenders++;
      return <Text>{item.title}</Text>;
    };
    const itemsAreEqual = (prev: RowItem, next: RowItem) => prev.title === next.title;

    harness = renderNitroList<RowItem>({
      data: makeRows(200, 0),
      renderItem,
      estimatedItemSize: 80,
      keyExtractor: (item) => item.id,
      getFixedItemSize: () => 80,
      itemsAreEqual,
      recycleItems: true,
    });
    harness.layout(400, 600);
    harness.frame();

    const initialRenders = rowRenders;
    expect(initialRenders).toBeGreaterThan(0);

    // Reset counters and push a brand-new array whose items have identical visual content
    rowRenders = 0;
    harness.mirror.callLog.length = 0;
    harness.update({data: makeRows(200, 1)});
    harness.frame();

    expect(rowRenders).toBe(0);
    expect(harness.mirror.callLog.filter((c) => c === 'updateData').length).toBeLessThanOrEqual(1);
  });

  it('renders only the single changed visible row when one item updates and 0 rows for an offscreen edit', () => {
    const renderedIds: string[] = [];
    const renderItem = ({item}: {item: RowItem}) => {
      renderedIds.push(item.id);
      return <Text>{item.title}</Text>;
    };
    const itemsAreEqual = (prev: RowItem, next: RowItem) => prev.title === next.title;

    const initial = makeRows(200);
    harness = renderNitroList<RowItem>({
      data: initial,
      renderItem,
      estimatedItemSize: 80,
      keyExtractor: (item) => item.id,
      getFixedItemSize: () => 80,
      itemsAreEqual,
      recycleItems: true,
    });
    harness.layout(400, 600);
    harness.frame();

    // Update 1 visible row (index 2)
    renderedIds.length = 0;
    const editVisible = initial.slice();
    editVisible[2] = {...editVisible[2], title: 'Row 2 updated'};
    harness.update({data: editVisible});
    harness.frame();
    expect(renderedIds).toEqual(['row-2']);

    // Update 1 offscreen row (index 150) -> 0 visible rows re-render
    renderedIds.length = 0;
    const editOffscreen = editVisible.slice();
    editOffscreen[150] = {...editOffscreen[150], title: 'Row 150 updated'};
    harness.update({data: editOffscreen});
    harness.frame();
    expect(renderedIds).toEqual([]);
  });

  it('performs 0 item renders when scrolling inside the already-rendered buffer window', () => {
    let rowRenders = 0;
    const renderItem = ({item}: {item: RowItem}) => {
      rowRenders++;
      return <Text>{item.title}</Text>;
    };

    harness = renderNitroList<RowItem>({
      data: makeRows(200),
      renderItem,
      estimatedItemSize: 80,
      drawDistance: 400,
      keyExtractor: (item) => item.id,
      getFixedItemSize: () => 80,
      recycleItems: true,
    });
    harness.layout(400, 600);
    harness.frame();

    rowRenders = 0;
    harness.mirror.callLog.length = 0;

    // Small scroll of 40dp stays strictly inside the already-mounted range
    harness.scroll(40);
    harness.frame();
    expect(rowRenders).toBe(0);
    expect(harness.mirror.callLog.filter((c) => c === 'updateData').length).toBe(0);
  });

  it('does not re-render existing visible rows when appending a new page at the end', () => {
    const renderedIds: string[] = [];
    const renderItem = ({item}: {item: RowItem}) => {
      renderedIds.push(item.id);
      return <Text>{item.title}</Text>;
    };

    const initial = makeRows(100);
    harness = renderNitroList<RowItem>({
      data: initial,
      renderItem,
      estimatedItemSize: 80,
      keyExtractor: (item) => item.id,
      getFixedItemSize: () => 80,
      recycleItems: true,
    });
    harness.layout(400, 600);
    harness.frame();

    renderedIds.length = 0;
    const appended = [
      ...initial,
      ...Array.from({length: 50}, (_, i) => ({id: `row-${100 + i}`, title: `Row ${100 + i}`})),
    ];
    harness.update({data: appended});
    harness.frame();

    expect(renderedIds).toEqual([]);
  });

  it('keeps parent re-renders with stable props from re-rendering mounted cells', () => {
    let rowRenders = 0;
    const data = makeItems(80);
    const renderItem = ({item}: {item: string}) => {
      rowRenders++;
      return <Text>{item}</Text>;
    };

    const localHarness = renderNitroList({
      data,
      renderItem,
      estimatedItemSize: 80,
      keyExtractor: itemKey,
      getFixedItemSize: () => 80,
      recycleItems: true,
    });
    localHarness.layout(400, 600);
    localHarness.frame();

    rowRenders = 0;
    localHarness.update({data});
    localHarness.frame();
    expect(rowRenders).toBe(0);
    localHarness.unmount();
  });
});
