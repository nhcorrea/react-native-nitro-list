import {afterEach, beforeEach, describe, expect, jest, test} from '@jest/globals';
import React from 'react';
import {Text, View} from 'react-native';
import {act} from 'react-test-renderer';

import {
  ISLAND_SETTLE_DEBOUNCE_MS,
  parseNativeIslandLayoutPayload,
  reconcileIslandSlots,
} from '../NitroListIslandLayer';
import {compileNativeTemplate, type NativeTemplateConfig} from '../nativeTemplate';
import {resetNativeHostCacheForTests} from '../nativeHost';
import {
  getMockNativeHostSessionsForTests,
  resetMockNativeHostForTests,
  setNativeHostMockEnabledForTests,
} from './helpers/mockNitroModules';
import {renderNitroList, type NitroListHarness} from './helpers/harness';

interface MediaItem {
  id: string;
  title: string;
  videoUrl: string;
}

describe('NitroList v3.1 Cycle 9 — Hybrid Canvas + React Islands (<NitroList.Island>)', () => {
  let harness: NitroListHarness<MediaItem> | null = null;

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

  test('parseNativeIslandLayoutPayload decodes cell-relative native rects into list coordinates', () => {
    const parsed = parseNativeIslandLayoutPayload(
      5,
      0,
      1000,
      'video,12,48,336,189,1,1;reactions,12,245,180,32,2,0',
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({
      itemIndex: 5,
      islandId: 'video',
      x: 12,
      y: 1048,
      width: 336,
      height: 189,
      hydrate: 'onSettle',
      dragAxes: 'horizontal',
    });
    expect(parsed[1]).toEqual({
      itemIndex: 5,
      islandId: 'reactions',
      x: 12,
      y: 1245,
      width: 180,
      height: 32,
      hydrate: 'onPress',
      dragAxes: 'none',
    });
  });

  test('reconcileIslandSlots preserves slot+generation for steady rows and increments generation on recycle', () => {
    const nextGen = {current: 0};
    const initial = reconcileIslandSlots(
      [],
      [
        {itemIndex: 0, islandId: 'v', x: 0, y: 0, width: 300, height: 180, hydrate: 'immediate', dragAxes: 'none'},
        {itemIndex: 1, islandId: 'v', x: 0, y: 200, width: 300, height: 180, hydrate: 'immediate', dragAxes: 'none'},
      ],
      nextGen,
    );
    expect(initial.map((s) => [s.slotId, s.itemIndex, s.generation])).toEqual([
      [0, 0, 1],
      [1, 1, 2],
    ]);

    // Steady geometry update on item 1 + recycle item 0's slot into item 2
    const next = reconcileIslandSlots(
      initial,
      [
        {itemIndex: 1, islandId: 'v', x: 0, y: 204, width: 300, height: 180, hydrate: 'immediate', dragAxes: 'none'},
        {itemIndex: 2, islandId: 'v', x: 0, y: 404, width: 300, height: 180, hydrate: 'immediate', dragAxes: 'none'},
      ],
      nextGen,
    );
    const slot1 = next.find((s) => s.itemIndex === 1)!;
    const slot2 = next.find((s) => s.itemIndex === 2)!;
    expect(slot1.slotId).toBe(1);
    expect(slot1.generation).toBe(2); // unchanged -> no remount!
    expect(slot2.slotId).toBe(0); // recycled slot 0!
    expect(slot2.generation).toBe(3); // monotonically incremented -> clean React state reset!
  });

  test('compileNativeTemplate extracts island metadata & fallback wire tree; zero overhead when absent', () => {
    const plain = compileNativeTemplate<MediaItem>({
      templates: {
        row: {type: 'column', children: [{type: 'text', textField: 'title'}]},
      },
      getTemplateKey: () => 'row',
      extractFields: (item) => ({title: item.title}),
    });
    expect(plain.hasIslands).toBe(false);
    expect(plain.islandsByTemplate.size).toBe(0);

    const hybrid = compileNativeTemplate<MediaItem>({
      templates: {
        media: {
          type: 'column',
          children: [
            {type: 'text', textField: 'title'},
            {
              type: 'island',
              islandId: 'player',
              width: 320,
              height: 180,
              hydrate: 'onSettle',
              dragAxes: 'horizontal',
              fallback: {type: 'box', backgroundColor: '#111111', width: 320, height: 180},
            },
          ],
        },
      },
      getTemplateKey: () => 'media',
      extractFields: (item) => ({title: item.title}),
    });
    expect(hybrid.hasIslands).toBe(true);
    expect(hybrid.islandsByTemplate.get('media')?.[0]?.islandId).toBe('player');
    expect(hybrid.islandsByTemplate.get('media')?.[0]?.hydrate).toBe('onSettle');
  });

  test('hydrate onSettle suppresses React islands during fast fling and hydrates once scroll settles', async () => {
    setNativeHostMockEnabledForTests(true);
    const items: MediaItem[] = Array.from({length: 50}, (_, i) => ({
      id: `m-${i}`,
      title: `Video ${i}`,
      videoUrl: `https://cdn.example/v${i}.mp4`,
    }));

    const renderIsland = jest.fn(({islandId, index, generation}: {
      islandId: string;
      index: number;
      generation: number;
    }) => (
      <View testID={`island-${islandId}-${index}-g${generation}`}>
        <Text>{`Live ${index}`}</Text>
      </View>
    ));

    const nativeTemplate: NativeTemplateConfig<MediaItem> = {
      templates: {
        default: {
          type: 'column',
          children: [
            {type: 'text', textField: 'title'},
            {
              type: 'island',
              islandId: 'player',
              width: 360,
              height: 200,
              hydrate: 'onSettle',
              dragAxes: 'horizontal',
              fallback: {type: 'box', backgroundColor: '#000000', width: 360, height: 200},
            },
          ],
        },
      },
      extractFields: (item) => ({title: item.title}),
      renderIsland,
    };

    harness = renderNitroList<MediaItem>({
      data: items,
      estimatedItemSize: 240,
      recycleItems: true,
      nativeTemplate,
      renderItem: ({item}) => <Text>{item.title}</Text>,
    });
    harness.layout(400, 800);
    await harness.settle(20);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0]!;

    // Simulate fast fling (1500 dp/s > 40 dp/s threshold): 0 onSettle islands should hydrate!
    renderIsland.mockClear();
    act(() => {
      session.onSlotRebinds(4, 10, 13, 1, 12000, -1, 1500, new ArrayBuffer(0));
    });
    expect(renderIsland).not.toHaveBeenCalled();

    // Advance past settle debounce -> onSettle islands hydrate automatically!
    act(() => {
      jest.advanceTimersByTime(ISLAND_SETTLE_DEBOUNCE_MS + 20);
    });
    expect(renderIsland).toHaveBeenCalled();
    const hydratedIndices = renderIsland.mock.calls.map((c) => c[0].index);
    expect(hydratedIndices).toEqual(expect.arrayContaining([10, 11, 12, 13]));
  });

  test('hydrate onPress mounts 0 islands until native emits \\u0001ih:<islandId> tap trigger', async () => {
    setNativeHostMockEnabledForTests(true);
    const items: MediaItem[] = Array.from({length: 20}, (_, i) => ({
      id: `p-${i}`,
      title: `Card ${i}`,
      videoUrl: `https://cdn.example/p${i}.mp4`,
    }));

    const renderIsland = jest.fn(({islandId, index}: {islandId: string; index: number}) => (
      <View testID={`press-island-${islandId}-${index}`} />
    ));

    const nativeTemplate: NativeTemplateConfig<MediaItem> = {
      templates: {
        default: {
          type: 'column',
          children: [
            {type: 'text', textField: 'title'},
            {
              type: 'island',
              islandId: 'composer',
              width: 340,
              height: 44,
              hydrate: 'onPress',
              fallback: {type: 'box', backgroundColor: '#f3f4f6', width: 340, height: 44},
            },
          ],
        },
      },
      extractFields: (item) => ({title: item.title}),
      renderIsland,
    };

    harness = renderNitroList<MediaItem>({
      data: items,
      estimatedItemSize: 100,
      recycleItems: true,
      nativeTemplate,
      renderItem: ({item}) => <Text>{item.title}</Text>,
    });
    harness.layout(400, 800);
    await harness.settle(20);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0]!;

    // Visible range arrives at rest -> still 0 hydrated onPress islands!
    act(() => {
      session.onSlotRebinds(4, 0, 3, 1, 2000, -1, 0, new ArrayBuffer(0));
    });
    expect(renderIsland).not.toHaveBeenCalled();

    // Native emits exact island rect (\u0001il:) and user taps island on row 2 (\u0001ih:)
    act(() => {
      session.onNativePress?.(2, '\u0001il:composer,16,40,340,44,2,0');
      session.onNativePress?.(2, '\u0001ih:composer');
    });
    expect(renderIsland).toHaveBeenCalledTimes(1);
    expect(renderIsland.mock.calls[0]![0]).toMatchObject({
      islandId: 'composer',
      index: 2,
      width: 340,
      height: 44,
      generation: 1,
    });
  });
});
