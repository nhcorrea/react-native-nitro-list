import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {Platform, Text} from 'react-native';

import {resetNativeHostCacheForTests} from '../nativeHost';
import {renderNitroList} from './helpers/harness';
import {getLastMirror} from './helpers/mockNitroListHost';
import {
  getMockNativeHostSessionsForTests,
  resetMockNativeHostForTests,
  setNativeHostMockEnabledForTests,
} from './helpers/mockNitroModules';

describe('NitroList v3 Cycle 3 Control Gates', () => {
  const originalOS = Platform.OS;
  let harness: ReturnType<typeof renderNitroList<{id: string; kind: string}>> | null = null;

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

  it('synchronously expands drawDistance overscan slots on nativeHostEligible lists without dropping syncNow', async () => {
    const items = Array.from({length: 100}, (_, i) => ({
      id: `flu-${i}`,
      kind: i === 3 ? 'photo' : 'post',
    }));
    const mounted = renderNitroList({
      data: items,
      estimatedItemSize: 230,
      recycleItems: true,
      keyExtractor: (item) => item.id,
      getItemType: (item) => item.kind,
      renderItem: ({item}) => <Text>{item.id}</Text>,
    });
    harness = mounted;
    const mirror = getLastMirror()!;
    const session = Array.from(getMockNativeHostSessionsForTests().values())[0]!;

    const countSlotViews = () =>
      mounted.renderer.root.findAll(
        (n) =>
          (n.type as unknown) === 'View' &&
          typeof n.props?.nativeID === 'string' &&
          n.props.nativeID.startsWith('nl:'),
      ).length;

    // Frame 1 stays lean on initial layout (drawDistance = 0 -> 3 visible slots)
    mounted.layout(360, 628.5);
    expect((mirror as unknown as {drawDistance: number}).drawDistance).toBe(0);
    expect(countSlotViews()).toBe(3);

    // After 2 animation frames, drawDistance expands to 250 and synchronously reconciles
    // full overscan (5 slots covering vp + 2*drawDistance = 1128.5dp) without waiting on UI thread round-trip.
    await mounted.settle(50);
    expect((mirror as unknown as {drawDistance: number}).drawDistance).toBe(250);
    expect(countSlotViews()).toBe(5);
    expect(session.syncNowCount).toBeGreaterThanOrEqual(4);
  });
});
