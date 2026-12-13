import React from 'react';
import {Text} from 'react-native';
import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';

import {resetNativeHostCacheForTests} from '../nativeHost';
import {
  getMockNativeHostSessionsForTests,
  resetMockNativeHostForTests,
  setNativeHostMockEnabledForTests,
} from './helpers/mockNitroModules';
import {itemKey, makeItems, renderNitroList, type NitroListHarness} from './helpers/harness';
import {
  SLOT_DELTA_FLAG_ACTIVE,
  SLOT_DELTA_FLAG_CREATED,
  SLOT_DELTA_FLAG_ITEM_CHANGED,
  SlotStore,
} from '../slotStore';

describe('Phase 3 zero-blank JSX features', () => {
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

  it('hides unmeasured dynamic cells until first layout in JS fallback mode and reveals immediately on measure', async () => {
    harness = renderNitroList({
      data: makeItems(10),
      estimatedItemSize: 80,
      keyExtractor: itemKey,
      hideItemsUntilMeasured: true,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    harness.layout(400, 600);
    await harness.settle(20);

    expect(harness.cellHidden(0)).toBe(true);

    harness.measureCell(0, 96);
    await harness.settle(20);

    expect(harness.cellHidden(0)).toBe(false);
  });

  it('never hides fixed-size cells when hideItemsUntilMeasured is enabled', async () => {
    harness = renderNitroList({
      data: makeItems(10),
      estimatedItemSize: 80,
      keyExtractor: itemKey,
      getFixedItemSize: () => 80,
      hideItemsUntilMeasured: true,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    harness.layout(400, 600);
    await harness.settle(20);

    expect(harness.cellHidden(0)).toBe(false);
  });

  it('forwards hideItemsUntilMeasured and clamped preventBlanking maxHoldMs to NitroListNativeHost', async () => {
    setNativeHostMockEnabledForTests(true);
    resetNativeHostCacheForTests();

    harness = renderNitroList({
      data: makeItems(40),
      estimatedItemSize: 80,
      keyExtractor: itemKey,
      recycleItems: true,
      hideItemsUntilMeasured: true,
      preventBlanking: true,
      renderItem: ({item}) => <Text>{item}</Text>,
    });
    harness.layout(400, 600);
    await harness.settle(20);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    expect(session).toBeDefined();
    expect(session.hideItemsUntilMeasured).toBe(true);
    expect(session.preventBlankingMaxHoldMs).toBe(32);

    harness.update({
      hideItemsUntilMeasured: false,
      preventBlanking: {maxHoldMs: 500},
    });
    await harness.settle(20);
    expect(session.hideItemsUntilMeasured).toBe(false);
    expect(session.preventBlankingMaxHoldMs).toBe(120);

    harness.update({
      preventBlanking: false,
    });
    await harness.settle(20);
    expect(session.preventBlankingMaxHoldMs).toBe(0);
  });

  it('dispatches urgent SlotStore delta notifications synchronously/batched', () => {
    const store = new SlotStore();
    const notified: number[] = [];
    store.subscribeSlot(0, () => notified.push(0));
    store.subscribeSlot(1, () => notified.push(1));

    const deltas = new Int32Array([
      0,
      10,
      1,
      SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED,
      1,
      11,
      2,
      SLOT_DELTA_FLAG_ACTIVE | SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED,
    ]);
    const count = store.applyNativeDeltas(2, deltas.buffer, 0, 2, (i) => i * 80, true);
    expect(count).toBe(2);
    expect(notified).toEqual([0, 1]);
    expect(store.getSlot(0).itemIndex).toBe(10);
    expect(store.getSlot(1).itemIndex).toBe(11);
  });
});
