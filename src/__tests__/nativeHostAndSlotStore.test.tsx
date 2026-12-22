import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {Platform, ScrollView, StyleSheet, Text} from 'react-native';
import {act, create} from 'react-test-renderer';
import {NitroList} from '../NitroList';

import {createImagePrefetcher} from '../imagePrefetch';
import {resetNativeHostCacheForTests} from '../nativeHost';
import {
  compileNativeTemplate,
  packNativeTemplateChunk,
  resolveNativeImageUri,
  type NativeTemplateConfig,
} from '../nativeTemplate';
import {NitroListPerfMonitor} from '../PerfMonitor';
import {
  SLOT_DELTA_FLAG_ACTIVE,
  SLOT_DELTA_FLAG_CREATED,
  SLOT_DELTA_FLAG_ITEM_CHANGED,
  SlotStore,
} from '../slotStore';
import {itemKey, makeItems, renderNitroList} from './helpers/harness';
import {getLastMirror} from './helpers/mockNitroListHost';
import {
  getMockCancelPrefetchCountForTests,
  getMockNativeHostSessionsForTests,
  getMockPrefetchCallsForTests,
  resetMockNativeHostForTests,
  setNativeHostMockEnabledForTests,
} from './helpers/mockNitroModules';

function packDeltas(
  deltas: ReadonlyArray<{slotId: number; itemIndex: number; generation: number; flags: number}>,
): ArrayBuffer {
  const buf = new ArrayBuffer(Math.max(4, deltas.length * 16));
  const ints = new Int32Array(buf);
  for (let i = 0; i < deltas.length; i++) {
    ints[i * 4 + 0] = deltas[i].slotId;
    ints[i * 4 + 1] = deltas[i].itemIndex;
    ints[i * 4 + 2] = deltas[i].generation;
    ints[i * 4 + 3] = deltas[i].flags;
  }
  return buf;
}

describe('SlotStore delta subscriptions', () => {
  it('notifies slotCount only when slot pool grows and notifies only rebound slots', () => {
    const store = new SlotStore();
    let countNotifies = 0;
    const slotNotifies = new Map<number, number>();
    store.subscribeSlotCount(() => countNotifies++);
    for (let s = 0; s < 4; s++) {
      slotNotifies.set(s, 0);
      store.subscribeSlot(s, () => slotNotifies.set(s, (slotNotifies.get(s) ?? 0) + 1));
    }

    const initialFlags = SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED;
    const n1 = store.applyNativeDeltas(
      4,
      packDeltas([
        {slotId: 0, itemIndex: 0, generation: 1, flags: initialFlags},
        {slotId: 1, itemIndex: 1, generation: 2, flags: initialFlags},
        {slotId: 2, itemIndex: 2, generation: 3, flags: initialFlags},
        {slotId: 3, itemIndex: 3, generation: 4, flags: initialFlags},
      ]),
    );
    expect(countNotifies).toBe(1);
    expect(n1).toBe(4);
    expect(store.getSlotCount()).toBe(4);

    countNotifies = 0;
    slotNotifies.forEach((_, k) => slotNotifies.set(k, 0));
    const n2 = store.applyNativeDeltas(
      4,
      packDeltas([
        {
          slotId: 0,
          itemIndex: 4,
          generation: 5,
          flags: SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_ITEM_CHANGED,
        },
      ]),
    );
    expect(countNotifies).toBe(0);
    expect(n2).toBe(1);
    expect(slotNotifies.get(0)).toBe(1);
    expect(slotNotifies.get(1)).toBe(0);
    expect(slotNotifies.get(2)).toBe(0);
    expect(slotNotifies.get(3)).toBe(0);

    const n3 = store.applyNativeDeltas(
      4,
      packDeltas([{slotId: 1, itemIndex: -1, generation: 2, flags: 0}]),
    );
    expect(countNotifies).toBe(0);
    expect(n3).toBe(0);
    expect(slotNotifies.get(1)).toBe(0);
    expect(store.getSlot(1).active).toBe(false);
    expect(store.getSlot(1).itemIndex).toBe(1);
  });

  it('tracks slot offsets across applyNativeDeltas, affinity reuse, syncActiveSlotOffsets, and remapIndices', () => {
    const store = new SlotStore();
    const offsets = [0, 80, 160, 240, 320, 400];
    const readOffset = (idx: number) => offsets[idx] ?? Number.NaN;
    const slotNotifies = new Map<number, number>();
    for (let s = 0; s < 3; s++) {
      slotNotifies.set(s, 0);
      store.subscribeSlot(s, () => slotNotifies.set(s, (slotNotifies.get(s) ?? 0) + 1));
    }

    const initFlags = SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED;
    store.applyNativeDeltas(
      3,
      packDeltas([
        {slotId: 0, itemIndex: 0, generation: 1, flags: initFlags},
        {slotId: 1, itemIndex: 1, generation: 2, flags: initFlags},
        {slotId: 2, itemIndex: 2, generation: 3, flags: initFlags},
      ]),
      0,
      undefined,
      readOffset,
    );
    expect(store.getSlot(0).offset).toBe(0);
    expect(store.getSlot(1).offset).toBe(80);
    expect(store.getSlot(2).offset).toBe(160);

    slotNotifies.forEach((_, k) => slotNotifies.set(k, 0));
    store.applyNativeDeltas(
      3,
      packDeltas([{slotId: 1, itemIndex: -1, generation: 2, flags: 0}]),
      0,
      undefined,
      readOffset,
    );
    expect(slotNotifies.get(1)).toBe(0);

    offsets[1] = 110;
    const nAffinityMoved = store.applyNativeDeltas(
      3,
      packDeltas([{slotId: 1, itemIndex: 1, generation: 2, flags: SLOT_DELTA_FLAG_ACTIVE}]),
      0,
      undefined,
      readOffset,
    );
    expect(nAffinityMoved).toBe(1);
    expect(slotNotifies.get(1)).toBe(1);
    expect(store.getSlot(1).offset).toBe(110);

    slotNotifies.forEach((_, k) => slotNotifies.set(k, 0));
    store.applyNativeDeltas(
      3,
      packDeltas([{slotId: 2, itemIndex: -1, generation: 3, flags: 0}]),
      0,
      undefined,
      readOffset,
    );
    const nAffinitySame = store.applyNativeDeltas(
      3,
      packDeltas([{slotId: 2, itemIndex: 2, generation: 3, flags: SLOT_DELTA_FLAG_ACTIVE}]),
      0,
      undefined,
      readOffset,
    );
    expect(nAffinitySame).toBe(0);
    expect(slotNotifies.get(2)).toBe(0);

    store.applyNativeDeltas(
      3,
      packDeltas([{slotId: 2, itemIndex: -1, generation: 3, flags: 0}]),
      0,
      undefined,
      readOffset,
    );
    slotNotifies.forEach((_, k) => slotNotifies.set(k, 0));
    offsets[0] = 0.2;
    offsets[1] = 135;
    offsets[2] = 210;
    const synced = store.syncActiveSlotOffsets(readOffset, offsets.length);
    expect(synced).toBe(true);
    expect(slotNotifies.get(0)).toBe(0);
    expect(slotNotifies.get(1)).toBe(1);
    expect(slotNotifies.get(2)).toBe(0);
    expect(store.getSlot(1).offset).toBe(135);
    expect(store.syncActiveSlotOffsets(readOffset, offsets.length)).toBe(false);

    slotNotifies.forEach((_, k) => slotNotifies.set(k, 0));
    const prependedOffsets = [0, 80, 160, 295, 375, 455];
    store.remapIndices(new Float64Array([0, 2]), 1, prependedOffsets.length, (idx) => prependedOffsets[idx]);
    expect(store.getSlot(0)).toMatchObject({itemIndex: 2, active: true, offset: 160});
    expect(slotNotifies.get(0)).toBe(1);
    expect(store.getSlot(1).active).toBe(false);
    expect(Number.isNaN(store.getSlot(1).offset)).toBe(true);

    prependedOffsets[2] = 190;
    store.bumpAllActiveSlots((idx) => prependedOffsets[idx]);
    expect(store.getSlot(0).offset).toBe(190);
  });
});

describe('ImagePrefetcher', () => {
  beforeEach(() => {
    setNativeHostMockEnabledForTests(true);
    resetNativeHostCacheForTests();
  });

  afterEach(() => {
    resetMockNativeHostForTests();
    resetNativeHostCacheForTests();
  });

  it('prefetches lookahead URIs in scroll direction, deduplicates, and cancels on direction reversal', () => {
    const items = makeItems(50);
    const prefetcher = createImagePrefetcher<string>();
    const getUris = (_item: string, index: number) => `https://cdn.example.com/img-${index}.jpg`;

    prefetcher.onRange(items, 0, 5, 500, getUris, {lookaheadItems: 4, width: 100, height: 100});
    expect(getMockPrefetchCallsForTests()).toHaveLength(1);
    expect(getMockPrefetchCallsForTests()[0].uris).toEqual([
      'https://cdn.example.com/img-6.jpg',
      'https://cdn.example.com/img-7.jpg',
      'https://cdn.example.com/img-8.jpg',
      'https://cdn.example.com/img-9.jpg',
    ]);
    expect(getMockPrefetchCallsForTests()[0].widthPx).toBeGreaterThan(0);

    prefetcher.onRange(items, 2, 7, 500, getUris, {lookaheadItems: 4});
    expect(getMockPrefetchCallsForTests()).toHaveLength(2);
    expect(getMockPrefetchCallsForTests()[1].uris).toEqual([
      'https://cdn.example.com/img-10.jpg',
      'https://cdn.example.com/img-11.jpg',
    ]);
    expect(getMockCancelPrefetchCountForTests()).toBe(0);

    prefetcher.onRange(items, 5, 10, -600, getUris, {lookaheadItems: 3});
    expect(getMockCancelPrefetchCountForTests()).toBe(1);
    expect(getMockPrefetchCallsForTests()).toHaveLength(3);
    expect(getMockPrefetchCallsForTests()[2].uris).toEqual([
      'https://cdn.example.com/img-2.jpg',
      'https://cdn.example.com/img-3.jpg',
      'https://cdn.example.com/img-4.jpg',
    ]);
  });
});

describe('NitroList Native Host + NitroListSlots integration', () => {
  const originalOS = Platform.OS;
  let harness: {unmount: () => void} | null = null;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    Object.defineProperty(Platform, 'OS', {value: 'android', configurable: true});
    setNativeHostMockEnabledForTests(true);
    resetNativeHostCacheForTests();
  });

  afterEach(() => {
    harness?.unmount();
    harness = null;
    NitroListPerfMonitor.disable();
    resetMockNativeHostForTests();
    resetNativeHostCacheForTests();
    Object.defineProperty(Platform, 'OS', {value: originalOS, configurable: true});
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('keeps an instant jump when a stale Android slot range lands before the destination', async () => {
    const mounted = renderNitroList({
      data: makeItems(100),
      recycleItems: true,
      estimatedItemSize: 80,
      keyExtractor: itemKey,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    harness = mounted;
    mounted.layout(360, 640);
    await mounted.settle(50);
    const [session] = getMockNativeHostSessionsForTests().values();
    const rebind = (start: number) =>
      session.onSlotRebinds(0, start, start + 15, 1, 8000, -1, 0, packDeltas([]));
    await act(async () => {
      mounted.handle.scrollToOffset({offset: 4200, animated: false});
      rebind(0);
      rebind(48);
    });
    expect(mounted.lastScrollTop()).toBe(4200);
    await act(async () => {
      mounted.handle.scrollToOffset({offset: 0, animated: false});
      rebind(48);
      rebind(0);
    });
    expect(mounted.lastScrollTop()).toBe(0);
    await act(async () => {
      jest.advanceTimersByTime(400);
      rebind(48);
    });
    expect(mounted.lastScrollTop()).toBeGreaterThan(3000);
  });

  it('prewarms destination window before distant animated scrollToOffset and scrollToIndex on native host', async () => {
    const mounted = renderNitroList({
      data: makeItems(300),
      recycleItems: true,
      estimatedItemSize: 80,
      keyExtractor: itemKey,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    harness = mounted;
    mounted.layout(360, 640);
    await mounted.settle(50);

    const mirror = getLastMirror()!;
    const origSync = Array.from(getMockNativeHostSessionsForTests().values())[0];
    expect(origSync).toBeDefined();

    // Short animated scrollToOffset stays synchronous and immediate (no approach jump).
    mounted.scrollCommands.length = 0;
    await act(async () => {
      void mounted.handle.scrollToOffset({offset: 1200, animated: true});
    });
    await mounted.settle(0);
    expect(mounted.scrollCommands).toEqual([{y: 1200, animated: true}]);
    await mounted.settle(600);

    // Distant animated scrollToOffset (> 3 * 640 = 1920): prewarm -> approach(false) -> final(true).
    mounted.scrollCommands.length = 0;
    mirror.callLog.length = 0;
    const seenExtras: number[][] = [];
    const origReconcile = mirror.reconcileSlots.bind(mirror);
    jest.spyOn(mirror, 'reconcileSlots').mockImplementation((extra, budget, out) => {
      seenExtras.push(Array.from(new Int32Array(extra)).filter((v) => v >= 0));
      return origReconcile(extra, budget, out);
    });
    let distantOffsetPromise: Promise<void> | undefined;
    await act(async () => {
      distantOffsetPromise = mounted.handle.scrollToOffset({offset: 10000, animated: true});
    });
    await mounted.settle(0);
    // Prewarm reconcile ran synchronously before jumping to approach, pinning origin + destination.
    expect(mirror.callLog).toContain('reconcileSlots');
    expect(seenExtras.length).toBeGreaterThan(0);
    expect(seenExtras[0]).toContain(125); // destination targetIndex (10000 / 80)
    expect(seenExtras[0]).toContain(15);  // origin visible item (1200 / 80)
    expect(mounted.scrollCommands).toHaveLength(0);
    await mounted.settle(400);
    const approachOffset = 10000 - 2 * 640;
    expect(mounted.scrollCommands[0]).toEqual({y: approachOffset, animated: false});
    expect(mounted.scrollCommands[1]).toEqual({y: 10000, animated: true});
    await mounted.settle(1000);
    await distantOffsetPromise;

    // Distant animated scrollToIndex back toward 0 (> 3 * 640): prewarm -> approach(false) -> final(true).
    mounted.scrollCommands.length = 0;
    mirror.callLog.length = 0;
    let distantIndexPromise: Promise<void> | undefined;
    await act(async () => {
      distantIndexPromise = mounted.handle.scrollToIndex({index: 0, animated: true});
    });
    await mounted.settle(400);
    expect(mirror.callLog).toContain('reconcileSlots');
    expect(mounted.scrollCommands[0]).toEqual({y: 2 * 640, animated: false});
    expect(mounted.scrollCommands[1]).toEqual({y: 0, animated: true});
    await mounted.settle(1000);
    await distantIndexPromise;
  });

  it('packs nativeTemplate destination chunk without calling reconcileSlots on distant animated jumps', async () => {
    const items = makeItems(6000);
    const template: NativeTemplateConfig<string> = {
      enabled: true,
      templates: {
        default: {
          type: 'column',
          children: [{type: 'text', textField: 'label'}],
        },
      },
      extractFields: (item) => ({label: item}),
    };
    const mounted = renderNitroList({
      data: items,
      recycleItems: true,
      estimatedItemSize: 80,
      keyExtractor: itemKey,
      nativeTemplate: template,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    harness = mounted;
    mounted.layout(360, 640);
    await mounted.settle(50);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    const mirror = getLastMirror()!;
    const chunksBefore = session.templateChunks.length;
    mirror.callLog.length = 0;
    mounted.scrollCommands.length = 0;

    let jumpPromise: Promise<void> | undefined;
    await act(async () => {
      jumpPromise = mounted.handle.scrollToIndex({index: 3000, animated: true});
    });
    await mounted.settle(80);
    expect(mirror.callLog).not.toContain('reconcileSlots');
    expect(session.templateChunks.length).toBeGreaterThan(chunksBefore);
    await mounted.settle(1000);
    await jumpPromise;
  });

  it('mounts zero-parent-rerender delta slots with 1 View per cell and silences JS scroll when no onScroll prop', async () => {
    const renderCalls = new Map<number, number>();
    const items = makeItems(100);
    const mounted = renderNitroList({
      data: items,
      recycleItems: true,
      estimatedItemSize: 80,
      keyExtractor: itemKey,
      getImageUris: (_item, index) => `https://img/${index}.png`,
      imagePrefetchConfig: {lookaheadItems: 3, width: 80, height: 80},
      renderItem: ({item, index}) => {
        renderCalls.set(index, (renderCalls.get(index) ?? 0) + 1);
        return <Text>{item}</Text>;
      },
    });
    harness = mounted;
    mounted.layout(360, 640);
    await mounted.settle(50);

    const sessions = Array.from(getMockNativeHostSessionsForTests().values());
    expect(sessions).toHaveLength(1);
    const session = sessions[0];
    expect(session.detached).toBe(false);
    expect(session.userHasOnScroll).toBe(false);

    const initFlags = SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED;
    await act(async () => {
      session.onSlotRebinds(
        6,
        0,
        5,
        1,
        8000,
        -1,
        0,
        packDeltas(
          Array.from({length: 6}, (_, s) => ({
            slotId: s,
            itemIndex: s,
            generation: s + 1,
            flags: initFlags,
          })),
        ),
      );
    });

    const slotViews = mounted.renderer.root.findAll(
      (node) =>
        (node.type as unknown) === 'View' &&
        typeof node.props.nativeID === 'string' &&
        node.props.nativeID.startsWith('nl:'),
    );
    expect(slotViews).toHaveLength(6);
    for (let s = 0; s < 6; s++) {
      expect(slotViews[s].props.nativeID).toBe(`nl:${s + 1}`);
      expect(slotViews[s].props.onLayout).toBeUndefined();
      const flat = StyleSheet.flatten(slotViews[s].props.style) as Record<string, unknown>;
      expect(flat.position).toBe('absolute');
      expect(flat.top).toBe(s * 80);
    }

    renderCalls.clear();
    NitroListPerfMonitor.enable();
    await act(async () => {
      session.onSlotRebinds(
        6,
        2,
        7,
        1,
        8000,
        -1,
        600,
        packDeltas([
          {
            slotId: 0,
            itemIndex: 6,
            generation: 7,
            flags: SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_ITEM_CHANGED,
          },
          {
            slotId: 1,
            itemIndex: 7,
            generation: 8,
            flags: SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_ITEM_CHANGED,
          },
        ]),
      );
    });
    const snap = NitroListPerfMonitor.getSnapshot();
    NitroListPerfMonitor.disable();

    expect(snap.cellsRenders).toBe(0);
    expect(snap.itemRenders).toBe(2);
    expect(renderCalls.size).toBe(2);
    expect(renderCalls.get(6)).toBe(1);
    expect(renderCalls.get(7)).toBe(1);

    NitroListPerfMonitor.enable();
    await act(async () => {
      session.onContentSize(8240, 2);
    });
    const snapSize = NitroListPerfMonitor.getSnapshot();
    NitroListPerfMonitor.disable();
    expect(snapSize.cellsRenders).toBe(0);
    expect(snapSize.itemRenders).toBe(0);

    expect(getMockPrefetchCallsForTests().some((call) => call.uris.includes('https://img/8.png'))).toBe(
      true,
    );

    mounted.update({onScroll: () => {}});
    await mounted.settle(20);
    expect(session.userHasOnScroll).toBe(true);

    mounted.unmount();
    harness = null;
    expect(session.detached).toBe(true);
    expect(getMockCancelPrefetchCountForTests()).toBeGreaterThanOrEqual(1);
  });

  it('uses NativeHostStickySlot when stickyHeaderIndices is configured under native host', async () => {
    const items = makeItems(40);
    const onChangeStickyIndex = jest.fn();
    const mounted = renderNitroList({
      data: items,
      recycleItems: true,
      estimatedItemSize: 60,
      stickyHeaderIndices: [0, 10, 20],
      onChangeStickyIndex,
      renderItem: ({item, target}) => <Text>{`${target}:${item}`}</Text>,
    });
    harness = mounted;
    mounted.layout(360, 600);
    await mounted.settle(50);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    expect(session).toBeDefined();

    await act(async () => {
      session.onSlotRebinds(
        4,
        0,
        3,
        1,
        2400,
        10,
        0,
        packDeltas(
          Array.from({length: 4}, (_, s) => ({
            slotId: s,
            itemIndex: s,
            generation: s + 1,
            flags: SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED,
          })),
        ),
      );
    });

    expect(onChangeStickyIndex).toHaveBeenCalledWith(10);
    const stickyText = mounted.renderer.root.findAll(
      (node) => node.type === Text && node.props.children === 'StickyHeader:item-10',
    );
    expect(stickyText).toHaveLength(1);
  });

  it('keeps inner crossAxisGap wrapper ONLY for grids with crossAxisGap > 0', async () => {
    const items = makeItems(20);
    const mounted = renderNitroList({
      data: items,
      recycleItems: true,
      numColumns: 2,
      columnWrapperStyle: {columnGap: 16},
      estimatedItemSize: 100,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    harness = mounted;
    mounted.layout(360, 600);
    await mounted.settle(50);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    await act(async () => {
      session.onSlotRebinds(
        2,
        0,
        1,
        1,
        1000,
        -1,
        0,
        packDeltas([
          {
            slotId: 0,
            itemIndex: 0,
            generation: 1,
            flags: SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED,
          },
          {
            slotId: 1,
            itemIndex: 1,
            generation: 2,
            flags: SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED,
          },
        ]),
      );
    });

    const slotViews = mounted.renderer.root.findAll(
      (node) =>
        (node.type as unknown) === 'View' &&
        typeof node.props.nativeID === 'string' &&
        node.props.nativeID.startsWith('nl:'),
    );
    expect(slotViews).toHaveLength(2);
    const outerStyle = StyleSheet.flatten(slotViews[0].props.style) as Record<string, unknown>;
    expect(outerStyle.width).toBe('50%');
    expect(outerStyle.paddingLeft).toBeUndefined();
    const innerViews = slotViews[0].findAll((n) => (n.type as unknown) === 'View');
    const innerStyle = StyleSheet.flatten(innerViews[1].props.style) as Record<string, unknown>;
    expect(innerStyle.paddingLeft).toBe(8);
    expect(innerStyle.paddingRight).toBe(8);
  });

  it('compiles and packs Level 3 native templates with UTF-8, dedup, numbers, booleans, and nulls', () => {
    type Row = {id: string; title: string; avatar: string; aspect?: number; mine: boolean; photo?: string | null};
    const config: NativeTemplateConfig<Row> = {
      nativeIdPrefix: 'row-',
      getTestId: (item) => item.id,
      getTemplateKey: (item) => (item.photo ? 'photo' : 'post'),
      templates: {
        post: {
          type: 'column',
          padding: 12,
          children: [
            {type: 'image', uriField: 'avatar', width: 40, height: 40, borderRadius: 20},
            {type: 'text', textField: 'title', fontSize: 15, fontWeight: '600'},
          ],
        },
        photo: {
          type: 'column',
          children: [
            {type: 'text', textField: 'title', visibleField: 'showTitle'},
            {type: 'image', uriField: 'photo', aspectRatioField: 'aspect'},
          ],
        },
      },
      extractFields: (item) => ({
        avatar: item.avatar,
        title: item.title,
        photo: item.photo ?? null,
        aspect: item.aspect,
        showTitle: item.mine,
      }),
    };

    const compiled = compileNativeTemplate(config);
    const parsedSchema = JSON.parse(compiled.schemaJson) as Record<string, unknown>;
    expect(parsedSchema.v).toBe(1);
    expect(parsedSchema.nidP).toBe('row-');
    expect(compiled.stringFields).toEqual(['avatar', 'title', 'photo', '$testId']);
    expect(compiled.numberFields).toEqual(['showTitle', 'aspect']);

    const rows: Row[] = [
      {id: 'r0', title: 'Olá ação 🚀', avatar: 'https://cdn/a.png', mine: true, photo: null},
      {id: 'r1', title: 'Olá ação 🚀', avatar: 'https://cdn/a.png', mine: false, photo: 'https://cdn/p.jpg', aspect: 1.5},
    ];
    const buf = packNativeTemplateChunk(rows, 0, rows.length, compiled, config);
    const dv = new DataView(buf);
    expect(dv.getInt32(0, true)).toBe(2);
    expect(dv.getInt32(4, true)).toBe(4);
    expect(dv.getInt32(8, true)).toBe(2);
    const strPoolOffset = dv.getInt32(12, true);
    expect(strPoolOffset).toBeGreaterThan(16);

    const u8 = new Uint8Array(buf);
    expect(u8[16]).toBe(0);
    expect(u8[17]).toBe(1);

    const f32 = new Float32Array(buf, 20, 4);
    expect(f32[0]).toBe(1);
    expect(Number.isNaN(f32[1])).toBe(true);
    expect(f32[2]).toBe(0);
    expect(f32[3]).toBeCloseTo(1.5, 5);

    const strTable = new Int32Array(buf, 20 + 16, 16);
    expect(strTable[0]).toBe(strTable[8]);
    expect(strTable[2]).toBe(strTable[10]);
    expect(strTable[5]).toBe(-1);
    expect(strTable[13]).toBeGreaterThan(0);

    expect(resolveNativeImageUri('https://cdn/x.png')).toBe('https://cdn/x.png');
    expect(resolveNativeImageUri(null)).toBe('');
  });

  it('activates Level 3 nativeTemplate with on-demand chunking, press routing, and enabled toggle fallback', async () => {
    const renderCalls = jest.fn();
    const onPress = jest.fn();
    const items = makeItems(6000);
    const makeTemplate = (enabled: boolean): NativeTemplateConfig<string> => ({
      enabled,
      nativeIdPrefix: 'tpl-',
      onPress,
      templates: {
        default: {
          type: 'column',
          pressAction: 'open',
          children: [{type: 'text', textField: 'label'}],
        },
      },
      extractFields: (item) => ({label: item}),
    });

    const mounted = renderNitroList({
      data: items,
      recycleItems: true,
      estimatedItemSize: 80,
      keyExtractor: itemKey,
      nativeTemplate: makeTemplate(true),
      renderItem: ({item}) => {
        renderCalls(item);
        return <Text>{item}</Text>;
      },
    });
    harness = mounted;
    mounted.layout(360, 640);
    await mounted.settle(50);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    expect(session).toBeDefined();
    expect(session.templateSchemaJson).not.toBeNull();
    expect(renderCalls).not.toHaveBeenCalled();

    expect(session.templateChunks).toHaveLength(1);
    expect(session.templateChunks[0]).toMatchObject({startIndex: 0, count: 256, totalCount: 6000, reset: true});

    await mounted.settle(500);
    expect(session.templateChunks).toHaveLength(1);

    expect(session.onNativeDataRequest).not.toBeNull();
    await act(async () => {
      session.onNativeDataRequest?.(2048, 256);
    });
    expect(session.templateChunks).toHaveLength(2);
    expect(session.templateChunks[1]).toMatchObject({startIndex: 2048, count: 256, totalCount: 6000, reset: false});

    session.onNativePress?.(42, 'open');
    expect(onPress).toHaveBeenCalledWith(42, 'open');

    mounted.update({nativeTemplate: makeTemplate(false)});
    await mounted.settle(50);
    expect(session.templateClearCount).toBe(1);
    const initFlags = SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED;
    await act(async () => {
      session.onSlotRebinds(
        2,
        0,
        1,
        1,
        480000,
        -1,
        0,
        packDeltas([
          {slotId: 0, itemIndex: 0, generation: 1, flags: initFlags},
          {slotId: 1, itemIndex: 1, generation: 2, flags: initFlags},
        ]),
      );
    });
    expect(renderCalls).toHaveBeenCalledWith('item-0');
    expect(renderCalls).toHaveBeenCalledWith('item-1');
  });

  it('supports nativeTemplate on iOS as well as Android', async () => {
    Object.defineProperty(Platform, 'OS', {value: 'ios', configurable: true});
    resetNativeHostCacheForTests();
    const items = makeItems(10);
    const mounted = renderNitroList({
      data: items,
      recycleItems: true,
      estimatedItemSize: 60,
      keyExtractor: itemKey,
      nativeTemplate: {
        templates: {default: {type: 'text', textField: 't'}},
        extractFields: (item) => ({t: item}),
      },
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    harness = mounted;
    mounted.layout(390, 844);
    await mounted.settle(50);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    expect(session.templateSchemaJson).not.toBeNull();
    expect(session.templateChunks).toHaveLength(1);
    expect(session.templateChunks[0]).toMatchObject({startIndex: 0, count: 10, totalCount: 10, reset: true});
  });

  it('silences JS scrollEventThrottle on iOS under native host when using default ScrollView without onScroll', async () => {
    Object.defineProperty(Platform, 'OS', {value: 'ios', configurable: true});
    resetNativeHostCacheForTests();
    const items = makeItems(30);
    const renderItem = ({item}: {item: string}) => <Text>{item}</Text>;

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <NitroList
          data={items}
          recycleItems
          estimatedItemSize={60}
          keyExtractor={itemKey}
          renderItem={renderItem}
        />,
      );
    });
    const scrollView = tree.root.findByType(ScrollView);
    expect(scrollView.props.scrollEventThrottle).toBe(1_000_000_000);

    const onScroll = jest.fn();
    await act(async () => {
      tree.update(
        <NitroList
          data={items}
          recycleItems
          estimatedItemSize={60}
          keyExtractor={itemKey}
          renderItem={renderItem}
          onScroll={onScroll}
        />,
      );
    });
    expect(scrollView.props.scrollEventThrottle).toBe(16);
    await act(async () => {
      tree.unmount();
    });

    const customOnScroll = jest.fn();
    const mounted = renderNitroList({
      data: items,
      recycleItems: true,
      estimatedItemSize: 60,
      keyExtractor: itemKey,
      renderItem,
      onScroll: customOnScroll,
    });
    harness = mounted;
    mounted.layout(390, 844);
    await mounted.settle(50);
    expect(mounted.scrollProps.scrollEventThrottle).toBe(16);
    mounted.scroll(240);
    expect(customOnScroll).toHaveBeenCalledTimes(1);
  });

  it('uses O(1) shiftNativeTemplateData + incremental packing on pure prepend and append', async () => {
    const initial = makeItems(200);
    const tpl: NativeTemplateConfig<string> = {
      templates: {default: {type: 'text', textField: 't'}},
      extractFields: (item) => ({t: item}),
    };
    const mounted = renderNitroList({
      data: initial,
      recycleItems: true,
      estimatedItemSize: 60,
      keyExtractor: itemKey,
      nativeTemplate: tpl,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    harness = mounted;
    mounted.layout(360, 640);
    await mounted.settle(50);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    expect(session.templateChunks).toHaveLength(1);
    expect(session.templateChunks[0]).toMatchObject({startIndex: 0, count: 200, reset: true});

    const older = Array.from({length: 50}, (_, i) => `older-${i}`);
    const prepended = [...older, ...initial];
    mounted.update({data: prepended});
    await mounted.settle(50);
    expect(session.templateShifts).toEqual([{delta: 50, totalCount: 250}]);
    expect(session.templateChunks).toHaveLength(2);
    expect(session.templateChunks[1]).toMatchObject({startIndex: 0, count: 50, totalCount: 250, reset: false});

    const newer = Array.from({length: 25}, (_, i) => `newer-${i}`);
    mounted.update({data: [...prepended, ...newer]});
    await mounted.settle(50);
    expect(session.templateChunks).toHaveLength(3);
    expect(session.templateChunks[2]).toMatchObject({startIndex: 250, count: 25, totalCount: 275, reset: false});
  });

  it('reveals initialScrollIndex > 0 promptly under Native Host instead of waiting for 1500ms timeout', async () => {
    const items = makeItems(80);
    const mounted = renderNitroList({
      data: items,
      recycleItems: true,
      estimatedItemSize: 80,
      getFixedItemSize: () => 80,
      initialScrollIndex: 20,
      keyExtractor: itemKey,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    harness = mounted;
    expect(mounted.wrapperOpacity()).toBe(0);

    mounted.layout(360, 640);
    await mounted.settle(20);
    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    expect(session).toBeDefined();

    const initFlags = SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED;
    await act(async () => {
      session.onSlotRebinds(
        6,
        20,
        25,
        1,
        6400,
        -1,
        0,
        packDeltas(
          Array.from({length: 6}, (_, s) => ({
            slotId: s,
            itemIndex: 20 + s,
            generation: s + 1,
            flags: initFlags,
          })),
        ),
      );
    });
    for (let i = 0; i < 6; i++) {
      await mounted.settle(40);
    }
    expect(mounted.wrapperOpacity()).not.toBe(0);
  });

  it('reveals initialScrollIndex > 0 promptly under Native Template when onContentSize arrives', async () => {
    const items = makeItems(80);
    const mounted = renderNitroList({
      data: items,
      recycleItems: true,
      estimatedItemSize: 80,
      getFixedItemSize: () => 80,
      initialScrollIndex: 20,
      keyExtractor: itemKey,
      nativeTemplate: {
        templates: {default: {type: 'text', textField: 't'}},
        extractFields: (item) => ({t: item}),
      },
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    harness = mounted;
    expect(mounted.wrapperOpacity()).toBe(0);

    mounted.layout(360, 640);
    await mounted.settle(20);
    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    expect(session).toBeDefined();

    await act(async () => {
      session.onContentSize(6400, 1);
    });
    for (let i = 0; i < 6; i++) {
      await mounted.settle(40);
    }
    expect(mounted.wrapperOpacity()).not.toBe(0);
  });

  it('keeps slot Shadow Tree top/left aligned with dynamic offset shifts, coalesces syncNow, and avoids user renderItem rerenders', async () => {
    const renderCalls = new Map<number, number>();
    const items = makeItems(40);
    const mounted = renderNitroList({
      data: items,
      recycleItems: true,
      estimatedItemSize: 80,
      keyExtractor: itemKey,
      renderItem: ({item, index}) => {
        renderCalls.set(index, (renderCalls.get(index) ?? 0) + 1);
        return <Text>{item}</Text>;
      },
    });
    harness = mounted;
    mounted.layout(360, 640);
    await mounted.settle(50);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    const mirror = getLastMirror();
    const initFlags = SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED;
    await act(async () => {
      session.onSlotRebinds(
        4,
        0,
        3,
        mirror.core.getLayoutVersion(),
        mirror.core.getTotalSize(),
        -1,
        0,
        packDeltas(
          Array.from({length: 4}, (_, s) => ({
            slotId: s,
            itemIndex: s,
            generation: s + 1,
            flags: initFlags,
          })),
        ),
      );
    });

    renderCalls.clear();
    const syncBefore = session.syncNowCount;
    mirror.core.setItemSize(0, 140);
    await act(async () => {
      session.onContentSize(mirror.core.getTotalSize(), mirror.core.getLayoutVersion());
    });

    const slotViews = mounted.renderer.root.findAll(
      (node) =>
        (node.type as unknown) === 'View' &&
        typeof node.props.nativeID === 'string' &&
        node.props.nativeID.startsWith('nl:'),
    );
    expect(slotViews).toHaveLength(4);
    for (let s = 0; s < 4; s++) {
      expect((StyleSheet.flatten(slotViews[s].props.style) as Record<string, unknown>).top).toBe(
        mirror.core.getOffset(s),
      );
    }
    expect((StyleSheet.flatten(slotViews[1].props.style) as Record<string, unknown>).top).toBe(140);
    expect((StyleSheet.flatten(slotViews[2].props.style) as Record<string, unknown>).top).toBe(280);
    expect((StyleSheet.flatten(slotViews[3].props.style) as Record<string, unknown>).top).toBe(420);

    expect(session.syncNowCount - syncBefore).toBe(1);
    expect(renderCalls.size).toBe(0);
  });

  it('uses in-place fixed update fast-path without notifyDataCommit for fixed-size updates and tail appends', async () => {
    type Row = {id: string; label: string; height: number};
    const makeRows = (count: number, suffix: string, height = 80): Row[] =>
      Array.from({length: count}, (_, i) => ({id: `row-${i}`, label: `v-${suffix}-${i}`, height}));

    const mounted = renderNitroList<Row>({
      data: makeRows(10, 'a'),
      recycleItems: true,
      estimatedItemSize: 80,
      getFixedItemSize: (item) => item.height,
      keyExtractor: (item) => item.id,
      renderItem: ({item}) => <Text>{item.label}</Text>,
    });
    harness = mounted;
    mounted.layout(360, 640);
    await mounted.settle(50);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    const initFlags = SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED;
    await act(async () => {
      session.onSlotRebinds(
        3,
        0,
        2,
        1,
        800,
        -1,
        0,
        packDeltas(
          Array.from({length: 3}, (_, s) => ({
            slotId: s,
            itemIndex: s,
            generation: s + 1,
            flags: initFlags,
          })),
        ),
      );
    });

    const commitsBefore = session.notifyDataCommitCount;
    const syncsBefore = session.syncNowCount;

    mounted.update({data: makeRows(10, 'b')});
    await mounted.settle(50);
    expect(session.notifyDataCommitCount).toBe(commitsBefore);
    expect(session.syncNowCount).toBeGreaterThan(syncsBefore);
    const updatedTexts = mounted.renderer.root.findAll(
      (node) => node.type === Text && node.props.children === 'v-b-0',
    );
    expect(updatedTexts).toHaveLength(1);

    const syncsBeforeAppend = session.syncNowCount;
    mounted.update({data: makeRows(14, 'c')});
    await mounted.settle(50);
    expect(session.notifyDataCommitCount).toBe(commitsBefore);
    expect(session.syncNowCount).toBeGreaterThan(syncsBeforeAppend);

    const resized = makeRows(14, 'd');
    resized[0] = {...resized[0], height: 120};
    mounted.update({data: resized});
    await mounted.settle(50);
    expect(session.notifyDataCommitCount).toBe(commitsBefore + 1);
  });

  it('preserves maintainScrollAtEnd and avoids type-mean drift or full-window re-renders during native-host streaming chat', async () => {
    type Msg = {id: string; text: string; height: number};
    const COUNT = 500;
    const VIEWPORT_H = 628.5;
    const lastIndex = COUNT - 1;
    let msgs: Msg[] = Array.from({length: COUNT}, (_, i) => ({
      id: `m${i}`,
      text: `msg ${i}`,
      height: i === lastIndex ? 78 : 90 + (i % 5) * 15,
    }));

    const renderCounts = new Map<number, number>();
    const mounted = renderNitroList<Msg>({
      data: msgs,
      recycleItems: true,
      estimatedItemSize: 104,
      drawDistance: 500,
      keyExtractor: (item) => item.id,
      maintainVisibleContentPosition: {size: true},
      maintainScrollAtEnd: true,
      renderItem: ({item, index}) => {
        renderCounts.set(index, (renderCounts.get(index) ?? 0) + 1);
        return <Text>{item.text}</Text>;
      },
    });
    harness = mounted;
    mounted.layout(360, VIEWPORT_H);
    await mounted.settle(50);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    const mirror = getLastMirror()!;
    expect(session).toBeDefined();

    const visibleStart = COUNT - 12;
    const initFlags = SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED;
    for (let i = visibleStart; i < COUNT; i++) {
      mirror.core.setItemSize(i, msgs[i].height);
    }
    const initialTotal = mirror.core.getTotalSize();
    const initialVer = mirror.core.getLayoutVersion();
    await act(async () => {
      session.onSlotRebinds(
        12,
        visibleStart,
        lastIndex,
        initialVer,
        initialTotal,
        -1,
        0,
        packDeltas(
          Array.from({length: 12}, (_, s) => ({
            slotId: s,
            itemIndex: visibleStart + s,
            generation: s + 1,
            flags: initFlags,
          })),
        ),
      );
    });
    const scrollEndPromise = mounted.handle.scrollToEnd(false);
    for (let pass = 0; pass < 6; pass++) {
      await mounted.settle(100);
    }
    await scrollEndPromise;

    const commitsBefore = session.notifyDataCommitCount;
    const restBefore = mirror.getTotalSize() - mirror.getItemSize(lastIndex);
    renderCounts.clear();
    NitroListPerfMonitor.enable();

    for (let t = 1; t <= 80; t++) {
      const next = msgs.slice();
      const nextHeight = msgs[lastIndex].height + 19;
      next[lastIndex] = {...next[lastIndex], text: `stream-${t}`, height: nextHeight};
      msgs = next;
      mounted.update({data: msgs});
      mirror.core.setItemSize(lastIndex, nextHeight);
      await act(async () => {
        session.onContentSize(mirror.core.getTotalSize(), mirror.core.getLayoutVersion());
      });
      await mounted.settle(20);
    }
    await mounted.settle(200);

    const snapshot = NitroListPerfMonitor.getSnapshot();
    const restAfter = mirror.getTotalSize() - mirror.getItemSize(lastIndex);
    const endGap = mirror.getTotalSize() - VIEWPORT_H - mounted.observedNativeOffset;

    expect(session.notifyDataCommitCount).toBe(commitsBefore);
    expect(restAfter).toBe(restBefore);
    expect(renderCounts.get(lastIndex)).toBe(80);
    for (let i = visibleStart; i < lastIndex; i++) {
      expect(renderCounts.get(i) ?? 0).toBe(0);
    }
    expect(snapshot.scrollToIndexStarts).toBe(0);
    expect(Math.abs(endGap)).toBeLessThanOrEqual(1);

    const offscreenNext = msgs.slice();
    offscreenNext[5] = {...offscreenNext[5], text: 'offscreen-changed', height: 240};
    mounted.update({data: offscreenNext});
    await mounted.settle(50);
    expect(session.notifyDataCommitCount).toBe(commitsBefore + 1);
  });
});
