import React from 'react';
import {Text, View} from 'react-native';
import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import {act} from 'react-test-renderer';

import {
  NitroListPerfMonitor,
  type DataSourceMutationBatch,
  type DataSourceOperation,
  type NitroListDataSource,
} from '../index';
import {resetNativeHostCacheForTests} from '../nativeHost';
import {
  resetMockNativeHostForTests,
  setNativeHostMockEnabledForTests,
} from './helpers/mockNitroModules';
import {renderNitroList, type NitroListHarness} from './helpers/harness';

interface TestRow {
  id: string;
  title: string;
  kind: 'a' | 'b';
}

class MockSparseDataSource implements NitroListDataSource<TestRow> {
  private length: number;
  private revision = 0;
  private nextId = 0;
  private readonly listeners = new Set<(batch: DataSourceMutationBatch) => void>();
  private readonly overrides = new Map<number, TestRow | undefined>();
  private readonly unloadedIndices = new Set<number>();
  public getItemCalls = 0;
  public getKeyCalls = 0;

  constructor(initialLength: number, unloaded: number[] = []) {
    this.length = initialLength;
    for (const i of unloaded) this.unloadedIndices.add(i);
  }

  getLength(): number {
    return this.length;
  }

  getRevision(): number {
    return this.revision;
  }

  getItem(index: number): TestRow | undefined {
    this.getItemCalls++;
    if (index < 0 || index >= this.length) return undefined;
    if (this.unloadedIndices.has(index)) return undefined;
    const existing = this.overrides.get(index);
    if (existing !== undefined) return existing;
    const row: TestRow = {
      id: `row-${index}`,
      title: `Item ${index}`,
      kind: index % 2 === 0 ? 'a' : 'b',
    };
    this.overrides.set(index, row);
    return row;
  }

  getKey(index: number): string {
    this.getKeyCalls++;
    const existing = this.overrides.get(index);
    return existing != null ? existing.id : `row-${index}`;
  }

  subscribe(listener: (batch: DataSourceMutationBatch) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(prevLen: number, prevRev: number, ops: DataSourceOperation[]): void {
    const batch: DataSourceMutationBatch = {
      previousRevision: prevRev,
      revision: this.revision,
      previousLength: prevLen,
      length: this.length,
      operations: ops,
    };
    for (const listener of Array.from(this.listeners)) {
      listener(batch);
    }
  }

  emitRaw(batch: DataSourceMutationBatch): void {
    for (const listener of Array.from(this.listeners)) {
      listener(batch);
    }
  }

  prepend(count: number): void {
    const prevLen = this.length;
    const prevRev = this.revision;
    const nextMap = new Map<number, TestRow | undefined>();
    for (const [idx, val] of this.overrides) {
      nextMap.set(idx + count, val);
    }
    for (let i = 0; i < count; i++) {
      const id = `prep-${this.nextId++}`;
      nextMap.set(i, {id, title: `Prepended ${id}`, kind: 'a'});
    }
    this.overrides.clear();
    for (const [k, v] of nextMap) this.overrides.set(k, v);
    this.length += count;
    this.revision++;
    this.emit(prevLen, prevRev, [{type: 'splice', index: 0, deleteCount: 0, insertCount: count}]);
  }

  splice(index: number, deleteCount: number, insertCount: number): void {
    const prevLen = this.length;
    const prevRev = this.revision;
    const delta = insertCount - deleteCount;
    const nextMap = new Map<number, TestRow | undefined>();
    for (const [idx, val] of this.overrides) {
      if (idx < index) nextMap.set(idx, val);
      else if (idx >= index + deleteCount) nextMap.set(idx + delta, val);
    }
    for (let i = 0; i < insertCount; i++) {
      const id = `ins-${this.nextId++}`;
      nextMap.set(index + i, {id, title: `Inserted ${id}`, kind: 'b'});
    }
    this.overrides.clear();
    for (const [k, v] of nextMap) this.overrides.set(k, v);
    this.length += delta;
    this.revision++;
    this.emit(prevLen, prevRev, [{type: 'splice', index, deleteCount, insertCount}]);
  }

  move(from: number, to: number, count: number): void {
    const prevLen = this.length;
    const prevRev = this.revision;
    const moveIdx = (idx: number): number => {
      if (idx >= from && idx < from + count) return to + (idx - from);
      const after = idx >= from + count ? idx - count : idx;
      return after >= to ? after + count : after;
    };
    const nextMap = new Map<number, TestRow | undefined>();
    for (const [idx, val] of this.overrides) {
      nextMap.set(moveIdx(idx), val);
    }
    this.overrides.clear();
    for (const [k, v] of nextMap) this.overrides.set(k, v);
    this.revision++;
    this.emit(prevLen, prevRev, [{type: 'move', from, to, count}]);
  }

  update(index: number, title: string, layout: 'preserve' | 'invalidate'): void {
    const prevLen = this.length;
    const prevRev = this.revision;
    this.unloadedIndices.delete(index);
    const existing = this.overrides.get(index) ?? {id: `row-${index}`, title, kind: 'a' as const};
    this.overrides.set(index, {...existing, title});
    this.revision++;
    this.emit(prevLen, prevRev, [{type: 'update', index, count: 1, layout}]);
  }

  reset(nextLength: number): void {
    const prevLen = this.length;
    const prevRev = this.revision;
    this.overrides.clear();
    this.unloadedIndices.clear();
    this.length = nextLength;
    this.revision++;
    this.emit(prevLen, prevRev, [{type: 'reset'}]);
  }
}

describe('NitroListDataSource & sparse 1M+ scale', () => {
  let harness: NitroListHarness<any> | null = null;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    resetMockNativeHostForTests();
    resetNativeHostCacheForTests();
  });

  afterEach(() => {
    harness?.unmount();
    harness = null;
    resetMockNativeHostForTests();
    resetNativeHostCacheForTests();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('mounts 1,000,000 items via dataSource in O(window) callbacks and jumps to 500,000 cleanly', async () => {
    const source = new MockSparseDataSource(1_000_000);
    let typeCalls = 0;
    let fixedCalls = 0;

    harness = renderNitroList<TestRow>({
      dataSource: source,
      estimatedItemSize: 80,
      getItemType: (item) => {
        typeCalls++;
        return item.kind;
      },
      getFixedItemSize: () => {
        fixedCalls++;
        return 80;
      },
      renderItem: ({item}) => (
        <View>
          <Text>{item?.title ?? 'loading'}</Text>
        </View>
      ),
    });
    harness.layout(400, 800);
    await harness.settle(50);

    expect(harness.mirror.callLog).toContain('setSparseMode:true');
    expect(harness.handle.getTotalSize()).toBe(80_000_000);
    // Must never sweep all 1,000,000 items!
    expect(source.getItemCalls).toBeLessThan(200);
    expect(typeCalls).toBeLessThan(200);
    expect(fixedCalls).toBeLessThan(200);

    let done = false;
    act(() => {
      void harness!.handle.scrollToIndex({index: 500_000, animated: false}).then(() => {
        done = true;
      });
    });
    for (let i = 0; i < 15 && !done; i++) {
      await harness.settle(20);
    }
    expect(done).toBe(true);
    expect(harness.lastScrollTop()).toBeCloseTo(40_000_000, 1);
    expect(source.getItemCalls).toBeLessThan(500);
  });

  it('applies splice, move, update (preserve vs invalidate), and drift fallback incrementally on 1M items', async () => {
    const source = new MockSparseDataSource(1_000_000);
    harness = renderNitroList<TestRow>({
      dataSource: source,
      estimatedItemSize: 80,
      maintainVisibleContentPosition: true,
      renderItem: ({item}) => <Text>{item?.title ?? 'placeholder'}</Text>,
    });
    harness.layout(400, 800);
    harness.measureCell(0, 220);
    harness.measureCell(1, 120);
    harness.measureCell(2, 160);
    await harness.settle(50);

    expect(harness.handle.getItemSize(0)).toBe(220);
    expect(harness.handle.getItemSize(2)).toBe(160);

    // Prepend 100 items via applyMutations (never remapItemSizes).
    harness.mirror.callLog.length = 0;
    act(() => {
      source.prepend(100);
    });
    await harness.settle(50);

    expect(harness.mirror.callLog).toContain('applyMutations');
    expect(harness.mirror.callLog).not.toContain('remapItemSizes');
    expect(harness.handle.getItemSize(100)).toBe(220);
    expect(harness.handle.getItemSize(102)).toBe(160);

    // Move [100..102) -> index 0
    act(() => {
      source.move(100, 0, 2);
    });
    await harness.settle(50);
    expect(harness.handle.getItemSize(0)).toBe(220);
    expect(harness.handle.getItemSize(1)).toBe(120);

    // Update with layout='preserve': preserves measured height 220
    act(() => {
      source.update(0, 'Updated Title Preserve', 'preserve');
    });
    await harness.settle(50);
    expect(harness.handle.getItemSize(0)).toBe(220);

    // Update with layout='invalidate': clears measured 220 back to remaining learned mean (120+160)/2 = 140
    act(() => {
      source.update(0, 'Updated Title Invalidate', 'invalidate');
    });
    await harness.settle(50);
    expect(harness.handle.getItemSize(0)).toBe(140);

    // Invalid batch with revision drift safely falls back to reset matching source length
    act(() => {
      source.reset(250);
    });
    await harness.settle(50);
    expect(harness.handle.getTotalSize()).toBe(250 * 80);

    // Emit corrupted batch (wrong previousRevision) -> must not throw and stays synced
    act(() => {
      source.emitRaw({
        previousRevision: 999,
        revision: 1000,
        previousLength: 250,
        length: 250,
        operations: [{type: 'splice', index: 999999, deleteCount: 5, insertCount: 1}],
      });
    });
    await harness.settle(50);
    expect(harness.handle.getTotalSize()).toBe(250 * 80);
  });

  it('handles unloaded undefined items without calling getItemType or getFixedItemSize', async () => {
    const source = new MockSparseDataSource(100, [0, 1, 2]);
    let typeCallbackOnUndefined = false;
    let fixedCallbackOnUndefined = false;
    const renderedPlaceholders: number[] = [];

    harness = renderNitroList<TestRow>({
      dataSource: source,
      estimatedItemSize: 80,
      getItemType: (item) => {
        if (item === undefined) typeCallbackOnUndefined = true;
        return item.kind;
      },
      getFixedItemSize: (item) => {
        if (item === undefined) fixedCallbackOnUndefined = true;
        return 80;
      },
      renderItem: ({item, index}) => {
        if (item === undefined) {
          renderedPlaceholders.push(index);
          return <Text>skeleton-{index}</Text>;
        }
        return <Text>{item.title}</Text>;
      },
    });
    harness.layout(400, 600);
    await harness.settle(50);

    expect(typeCallbackOnUndefined).toBe(false);
    expect(fixedCallbackOnUndefined).toBe(false);
    expect(renderedPlaceholders).toContain(0);

    // Load item 0 via update(invalidate)
    act(() => {
      source.update(0, 'Loaded Row 0', 'invalidate');
    });
    await harness.settle(50);
    const texts = harness.renderer.root.findAllByType(Text).map((n) => n.props.children);
    expect(texts).toContain('Loaded Row 0');
  });

  it('performs 0 parent re-renders on dataSource mutations when native host is active', async () => {
    setNativeHostMockEnabledForTests(true);
    resetNativeHostCacheForTests();
    const source = new MockSparseDataSource(1_000_000);

    harness = renderNitroList<TestRow>({
      dataSource: source,
      estimatedItemSize: 80,
      recycleItems: true,
      renderItem: ({item}) => <Text>{item?.title ?? 'loading'}</Text>,
    });
    harness.layout(400, 800);
    await harness.settle(50);

    const beforeTotal = harness.handle.getTotalSize();
    expect(beforeTotal).toBe(80_000_000);

    NitroListPerfMonitor.enable();
    NitroListPerfMonitor.reset();
    act(() => {
      source.prepend(50);
      source.splice(500_000, 0, 10);
    });
    await harness.settle(50);

    expect(NitroListPerfMonitor.getSnapshot().orchestratorRenders).toBe(0);
    NitroListPerfMonitor.disable();
    expect(harness.handle.getTotalSize()).toBe(1_000_060 * 80);
    expect(harness.mirror.callLog.filter((c) => c === 'applyMutations').length).toBe(2);
  });

  it('supports 3-column regular grid on 1,000,000-item dataSource without columnLayout arrays', async () => {
    const source = new MockSparseDataSource(1_000_000);
    harness = renderNitroList<TestRow>({
      dataSource: source,
      estimatedItemSize: 100,
      numColumns: 3,
      renderItem: ({item}) => <Text>{item?.title ?? 'loading'}</Text>,
    });
    harness.layout(300, 600);
    await harness.settle(50);

    expect(harness.handle.getLayout(0)).toEqual({x: 0, y: 0, width: 100, height: 100});
    expect(harness.handle.getLayout(1)).toEqual({x: 100, y: 0, width: 100, height: 100});
    expect(harness.handle.getLayout(2)).toEqual({x: 200, y: 0, width: 100, height: 100});
    expect(harness.handle.getLayout(3)).toEqual({x: 0, y: 100, width: 100, height: 100});
  });

  it('evaluates large plain arrays lazily on mount and fast-paths prepend without keyExtractor sweeps', async () => {
    const items = Array.from({length: 50_000}, (_, i) => ({id: `k-${i}`, label: `Row ${i}`}));
    let keyCalls = 0;
    let typeCalls = 0;
    let fixedCalls = 0;

    harness = renderNitroList<{id: string; label: string}>({
      data: items,
      estimatedItemSize: 70,
      keyExtractor: (item) => {
        keyCalls++;
        return item.id;
      },
      getItemType: () => {
        typeCalls++;
        return 'row';
      },
      getFixedItemSize: () => {
        fixedCalls++;
        return 70;
      },
      renderItem: ({item}) => <Text>{item.label}</Text>,
    });
    harness.layout(400, 800);
    await harness.settle(50);

    expect(harness.mirror.callLog).toContain('setSparseMode:true');
    expect(typeCalls).toBeLessThan(100);
    expect(fixedCalls).toBeLessThan(100);
    expect(keyCalls).toBeLessThan(100);

    // Pure prepend of 25 items on 50k array must use fast splice (applyMutations, 0 O(N) keyExtractor sweeps!)
    const keyCallsBeforePrepend = keyCalls;
    harness.mirror.callLog.length = 0;
    const prepended = [
      ...Array.from({length: 25}, (_, i) => ({id: `p-${i}`, label: `New ${i}`})),
      ...items,
    ];
    harness.update({data: prepended});
    await harness.settle(50);

    expect(harness.mirror.callLog).toContain('applyMutations');
    expect(harness.mirror.callLog).not.toContain('remapItemSizes');
    // Only visible cells rendered (~20), NEVER 50,000 keyExtractor calls!
    expect(keyCalls - keyCallsBeforePrepend).toBeLessThan(100);
    expect(harness.handle.getTotalSize()).toBe(50_025 * 70);
  });
});
