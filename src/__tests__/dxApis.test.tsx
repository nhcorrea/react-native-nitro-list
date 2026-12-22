import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {Text} from 'react-native';
import {act, create} from 'react-test-renderer';
import {
  createDataSource,
  useDataSource,
  type DataSourceMutationBatch,
  type MutableNitroListDataSource,
} from '../dataSource';
import {itemKey, makeItems, renderNitroList} from './helpers/harness';

const VIEWPORT_W = 360;
const VIEWPORT_H = 500;

describe('createDataSource and useDataSource', () => {
  it('emits splice, move, update, reset, nested batches, and throws RangeError with reset fallback on mismatch', () => {
    const items = ['a', 'b', 'c', 'd'];
    const indexMap = new Map(items.map((v, i) => [v, i]));
    const ds = createDataSource({
      getLength: () => items.length,
      getItem: (i) => items[i],
      getKey: (i) => items[i],
      getIndex: (k) => indexMap.get(k),
    });

    const batches: DataSourceMutationBatch[] = [];
    const unsub = ds.subscribe((b) => batches.push(b));
    expect(ds.getIndex?.('c')).toBe(2);

    items.unshift('x', 'y');
    indexMap.clear();
    items.forEach((v, i) => indexMap.set(v, i));
    ds.insert(0, 2);
    expect(batches[batches.length - 1]).toEqual({
      previousRevision: 0,
      revision: 1,
      previousLength: 4,
      length: 6,
      operations: [{type: 'splice', index: 0, deleteCount: 0, insertCount: 2}],
    });

    items.splice(1, 1);
    ds.remove(1, 1);
    expect(batches[batches.length - 1].length).toBe(5);
    expect(batches[batches.length - 1].operations).toEqual([
      {type: 'splice', index: 1, deleteCount: 1, insertCount: 0},
    ]);

    ds.move(0, 3, 1);
    expect(batches[batches.length - 1].operations).toEqual([
      {type: 'move', from: 0, to: 3, count: 1},
    ]);

    ds.update(2, 1, 'preserve');
    expect(batches[batches.length - 1].operations).toEqual([
      {type: 'update', index: 2, count: 1, layout: 'preserve'},
    ]);

    // Nested batch coalesces all ops into one emission.
    const countBeforeBatch = batches.length;
    ds.batch(() => {
      items.push('z');
      ds.insert(items.length - 1, 1);
      ds.batch(() => {
        ds.update(0, 1);
      });
    });
    expect(batches.length).toBe(countBeforeBatch + 1);
    expect(batches[batches.length - 1].operations).toEqual([
      {type: 'splice', index: 5, deleteCount: 0, insertCount: 1},
      {type: 'update', index: 0, count: 1, layout: 'invalidate'},
    ]);

    // Length mismatch throws RangeError AND emits reset fallback so listeners recover.
    const countBeforeMismatch = batches.length;
    expect(() => ds.insert(0, 5)).toThrow(RangeError);
    expect(batches.length).toBe(countBeforeMismatch + 1);
    expect(batches[batches.length - 1].operations).toEqual([{type: 'reset'}]);

    // Thrown error inside batch leaves batchDepth cleanly at 0.
    expect(() => {
      ds.batch(() => {
        ds.update(0, 1);
        throw new Error('boom');
      });
    }).toThrow('boom');
    const countAfterThrow = batches.length;
    ds.reset();
    expect(batches.length).toBe(countAfterThrow + 1);
    expect(batches[batches.length - 1].operations).toEqual([{type: 'reset'}]);

    unsub();
    ds.reset();
    expect(batches.length).toBe(countAfterThrow + 1);
  });

  it('keeps a stable dataSource instance across renders with useDataSource', () => {
    const seen: MutableNitroListDataSource<string>[] = [];
    function Probe({items}: {items: string[]}) {
      const ds = useDataSource(
        () => ({
          getLength: () => items.length,
          getItem: (i) => items[i],
          getKey: (i) => items[i],
        }),
        [],
      );
      seen.push(ds);
      return <Text>{ds.getLength()}</Text>;
    }
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Probe items={['a', 'b']} />);
    });
    act(() => {
      tree.update(<Probe items={['a', 'b', 'c']} />);
    });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[1].getLength()).toBe(3);
    act(() => {
      tree.unmount();
    });
  });
});

describe('MVCP end anchor and handle DX methods', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('anchors bottom visible item when maintainVisibleContentPosition.anchor is end', async () => {
    const initial = makeItems(20, 100);
    const harness = renderNitroList({
      data: initial,
      estimatedItemSize: 100,
      getFixedItemSize: (_item, index) => (index < 14 ? 100 : undefined),
      keyExtractor: itemKey,
      maintainVisibleContentPosition: {anchor: 'end', size: true, data: true},
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    try {
      harness.layout(VIEWPORT_W, VIEWPORT_H);
      await harness.settle(40);
      harness.scroll(1000);
      await harness.settle(40);
      harness.measureCell(14, 100);
      await harness.settle(40);
      // Viewport [1000, 1500] covers items 10..14; item 14 bottom is 1500.
      const anchor = harness.handle.anchorVisibleContent();
      expect(anchor).not.toBeNull();
      expect(anchor!.index).toBe(14);
      expect(anchor!.key).toBe(itemKey(initial[14]));

      // Resizing the anchored end item itself shifts scroll by its size delta (+70).
      harness.measureCell(14, 170);
      await harness.settle(60);
      expect(harness.lastScrollTop()).toBeCloseTo(1070, 1);

      // Prepending 3 items keeps item 14 (now 17) pinned at the bottom of the viewport.
      harness.update({data: [...makeItems(3, 0), ...initial]});
      await harness.settle(60);
      expect(
        harness.handle.getItemOffset(17) + harness.handle.getItemSize(17) - harness.lastScrollTop(),
      ).toBeCloseTo(VIEWPORT_H, 1);
    } finally {
      harness.unmount();
    }
  });

  it('auto-defaults MVCP anchor to end when alignItemsAtEnd and maintainScrollAtEnd are enabled', async () => {
    const initial = makeItems(20, 100);
    const harness = renderNitroList({
      data: initial,
      estimatedItemSize: 100,
      getFixedItemSize: (_item, index) => (index < 19 ? 100 : undefined),
      keyExtractor: itemKey,
      alignItemsAtEnd: true,
      maintainScrollAtEnd: true,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    try {
      harness.layout(VIEWPORT_W, VIEWPORT_H);
      await harness.settle(40);
      harness.scroll(1500);
      await harness.settle(40);
      harness.measureCell(19, 100);
      await harness.settle(40);
      const anchor = harness.handle.anchorVisibleContent();
      expect(anchor).not.toBeNull();
      expect(anchor!.index).toBe(19);
      harness.measureCell(19, 160);
      await harness.settle(60);
      expect(harness.lastScrollTop()).toBeCloseTo(1560, 1);
    } finally {
      harness.unmount();
    }
  });

  it('supports scrollToKey with O(1) dataSource.getIndex, fallback scan, missing key no-op, and cancelScroll', async () => {
    const items = makeItems(40);
    const getIndex = jest.fn((key: string) => {
      const idx = items.indexOf(key);
      return idx >= 0 ? idx : undefined;
    });
    const getKey = jest.fn((i: number) => items[i]);
    const ds = createDataSource({
      getLength: () => items.length,
      getItem: (i) => items[i],
      getKey,
      getIndex,
    });

    const harness = renderNitroList({
      dataSource: ds,
      estimatedItemSize: 100,
      getFixedItemSize: () => 100,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    try {
      harness.layout(VIEWPORT_W, VIEWPORT_H);
      await harness.settle(40);

      getKey.mockClear();
      getIndex.mockClear();
      const p1 = harness.handle.scrollToKey({key: items[20], animated: false});
      await harness.settle(120);
      await p1;
      expect(getIndex).toHaveBeenCalledWith(items[20]);
      expect(harness.lastScrollTop()).toBeCloseTo(2000, 1);

      // Missing key resolves immediately without throwing.
      await expect(harness.handle.scrollToKey({key: 'missing-key'})).resolves.toBeUndefined();

      // cancelScroll supersedes a pending animated scrollToIndex and issues an immediate stop.
      harness.scrollCommands.length = 0;
      const pending = harness.handle.scrollToIndex({index: 35, animated: true});
      await harness.settle(16);
      harness.handle.cancelScroll();
      await pending;
      await harness.settle(200);
      const lastCmd = harness.scrollCommands[harness.scrollCommands.length - 1];
      expect(lastCmd?.animated).toBe(false);
    } finally {
      harness.unmount();
    }
  });

  it('falls back to scanning keyExtractor in scrollToKey when no dataSource is passed', async () => {
    const items = makeItems(30);
    const harness = renderNitroList({
      data: items,
      estimatedItemSize: 80,
      getFixedItemSize: () => 80,
      keyExtractor: itemKey,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    try {
      harness.layout(VIEWPORT_W, VIEWPORT_H);
      await harness.settle(40);
      const p = harness.handle.scrollToKey({key: itemKey(items[12]), animated: false});
      await harness.settle(120);
      await p;
      expect(harness.lastScrollTop()).toBeCloseTo(12 * 80, 1);
    } finally {
      harness.unmount();
    }
  });
});
