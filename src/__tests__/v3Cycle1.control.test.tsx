import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {Platform, StyleSheet, Text} from 'react-native';
import {act} from 'react-test-renderer';

import {resetNativeHostCacheForTests} from '../nativeHost';
import {
  SLOT_DELTA_FLAG_ACTIVE,
  SLOT_DELTA_FLAG_CREATED,
  SLOT_DELTA_FLAG_ITEM_CHANGED,
  SlotStore,
} from '../slotStore';
import {renderNitroList} from './helpers/harness';
import {getLastMirror} from './helpers/mockNitroListHost';
import {
  getMockNativeHostSessionsForTests,
  resetMockNativeHostForTests,
  setNativeHostMockEnabledForTests,
} from './helpers/mockNitroModules';

function packDeltas(
  entries: Array<{slotId: number; itemIndex: number; generation: number; flags: number}>,
): ArrayBuffer {
  const buf = new ArrayBuffer(Math.max(4, entries.length * 16));
  const view = new Int32Array(buf);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    view[i * 4 + 0] = e.slotId;
    view[i * 4 + 1] = e.itemIndex;
    view[i * 4 + 2] = e.generation;
    view[i * 4 + 3] = e.flags;
  }
  return buf;
}

describe('NitroList v3 Cycle 1 Control Gates', () => {
  const originalOS = Platform.OS;
  let harness: ReturnType<typeof renderNitroList<string>> | null = null;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    Object.defineProperty(Platform, 'OS', {value: 'android', configurable: true});
    resetMockNativeHostForTests();
    setNativeHostMockEnabledForTests(true);
    resetNativeHostCacheForTests();
  });

  afterEach(() => {
    harness?.unmount();
    harness = null;
    resetMockNativeHostForTests();
    resetNativeHostCacheForTests();
    Object.defineProperty(Platform, 'OS', {value: originalOS, configurable: true});
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('ignores stale empty 0-slot wakes after synchronous initial slot mount (chat readiness regression guard)', () => {
    const store = new SlotStore();
    const countListener = jest.fn();
    store.subscribeSlotCount(countListener);

    const initFlags = SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED;
    store.applyNativeDeltas(
      7,
      packDeltas(
        Array.from({length: 7}, (_, s) => ({
          slotId: s,
          itemIndex: s,
          generation: s + 1,
          flags: initFlags,
        })),
      ),
    );
    expect(store.getSlotCount()).toBe(7);
    expect(countListener).toHaveBeenCalledTimes(1);

    // Stale async empty 0-slot wake (from pre-layout viewport 0x0) must NOT wipe mounted slots
    const emptyBuf = new ArrayBuffer(4);
    const notified = store.applyNativeDeltas(0, emptyBuf, 0, 0);
    expect(notified).toBe(0);
    expect(store.getSlotCount()).toBe(7);
    expect(countListener).toHaveBeenCalledTimes(1);
  });

  it('defers full-slot ShadowTree offset cascades during active scroll and flushes once when settled', async () => {
    const items = Array.from({length: 40}, (_, i) => `item-${i}`);
    const mounted = renderNitroList({
      data: items,
      recycleItems: true,
      estimatedItemSize: 80,
      keyExtractor: (item) => item,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    harness = mounted;
    mounted.layout(360, 640);
    await mounted.settle(50);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    const mirror = getLastMirror()!;
    expect(session).toBeDefined();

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

    const readSlotTops = () =>
      mounted.renderer.root
        .findAll(
          (node) =>
            (node.type as unknown) === 'View' &&
            typeof node.props.nativeID === 'string' &&
            node.props.nativeID.startsWith('nl:'),
        )
        .map((n) => (StyleSheet.flatten(n.props.style) as Record<string, unknown>).top);

    expect(readSlotTops()).toEqual([0, 80, 160, 240]);

    // Simulate dynamic height growth during an active 1800 dp/s scroll:
    // ShadowTree top styles must NOT cascade across unchanged slots mid-scroll!
    mirror.core.setItemSize(0, 140);
    await act(async () => {
      session.onSlotRebinds(
        4,
        0,
        3,
        mirror.core.getLayoutVersion(),
        mirror.core.getTotalSize(),
        -1,
        1800,
        new ArrayBuffer(4),
      );
    });
    expect(readSlotTops()).toEqual([0, 80, 160, 240]);

    // Once scrolling settles (idle settle timer), ShadowTree tops sync in one coalesced pass!
    await mounted.settle(200);
    expect(readSlotTops()).toEqual([
      mirror.core.getOffset(0),
      mirror.core.getOffset(1),
      mirror.core.getOffset(2),
      mirror.core.getOffset(3),
    ]);
  });
});
