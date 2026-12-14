import {afterEach, beforeEach, describe, expect, jest, test} from '@jest/globals';
import React from 'react';
import {Text, View} from 'react-native';
import {act} from 'react-test-renderer';

import {
  NATIVE_TEMPLATE_PATCH_MAGIC,
  compileNativeTemplate,
  packNativeTemplatePatches,
  type NativeTemplateConfig,
} from '../nativeTemplate';
import {
  NATIVE_TEMPLATE_PATCH_SENTINEL,
  resetNativeHostCacheForTests,
} from '../nativeHost';
import type {DataSourceMutationBatch, NitroListDataSource} from '../dataSource';
import {
  getMockNativeHostSessionsForTests,
  resetMockNativeHostForTests,
  setNativeHostMockEnabledForTests,
} from './helpers/mockNitroModules';
import {renderNitroList, type NitroListHarness} from './helpers/harness';

interface LiveRow {
  id: string;
  likes: string;
  likedColor: string;
  opacity: number;
  visible: boolean;
}

describe('NitroList v3.1 Cycle 7 — Live Field Patching, Press Feedback & Zero-Blank Jump', () => {
  let harness: NitroListHarness<LiveRow> | null = null;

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

  test('packNativeTemplatePatches encodes NLPT magic, UTF-8 string pool, floats, booleans, and preserveLayout bit', () => {
    const config: NativeTemplateConfig<LiveRow> = {
      templates: {
        row: {
          type: 'row',
          opacityField: 'opacity',
          visibleField: 'visible',
          children: [
            {
              type: 'text',
              textField: 'likes',
              colorField: 'likedColor',
              numericRoll: true,
            },
          ],
        },
      },
      getTemplateKey: () => 'row',
      extractFields: (item) => ({
        likes: item.likes,
        likedColor: item.likedColor,
        opacity: item.opacity,
        visible: item.visible,
      }),
    };

    const compiled = compileNativeTemplate(config);
    const packed = packNativeTemplatePatches(
      [
        {
          index: 42,
          fields: {
            likes: '1,235',
            likedColor: '#ef4444',
            opacity: 0.75,
            visible: true,
            unknownFieldIgnored: 'ignored',
          },
          layout: 'preserve',
        },
      ],
      compiled,
    );

    expect(packed).not.toBeNull();
    expect(packed!.patchCount).toBe(1);
    expect(packed!.preserveLayout).toBe(true);

    const dv = new DataView(packed!.buffer);
    expect(dv.getUint32(0, true)).toBe(NATIVE_TEMPLATE_PATCH_MAGIC);
    expect(dv.getUint32(4, true)).toBe(1);
    expect(dv.getUint32(8, true)).toBe(1); // preserveLayout = true
    const strPoolOffset = dv.getUint32(12, true);
    expect(strPoolOffset).toBeGreaterThan(16);

    // Record header: itemIndex=42, numStr=2, numNum=2
    expect(dv.getInt32(16, true)).toBe(42);
    expect(dv.getUint16(20, true)).toBe(2);
    expect(dv.getUint16(22, true)).toBe(2);

    // When any patch sets layout: 'invalidate', flags bit 0 clears to 0
    const invalidated = packNativeTemplatePatches(
      [{index: 7, fields: {likes: '9999'}, layout: 'invalidate'}],
      compiled,
    );
    expect(invalidated!.preserveLayout).toBe(false);
    expect(new DataView(invalidated!.buffer).getUint32(8, true)).toBe(0);
  });

  test('imperative ref.patchTemplateFields sends sentinel -2 packet with 0 chunk repacks and 0 React renders', async () => {
    setNativeHostMockEnabledForTests(true);
    const items: LiveRow[] = Array.from({length: 100}, (_, i) => ({
      id: `r-${i}`,
      likes: String(i),
      likedColor: '#666666',
      opacity: 1,
      visible: true,
    }));
    const onPress = jest.fn();
    const onLongPress = jest.fn();
    const onPressIn = jest.fn();
    const onPressOut = jest.fn();

    const nativeTemplate: NativeTemplateConfig<LiveRow> = {
      templates: {
        row: {
          type: 'row',
          pressAction: 'open',
          longPressAction: 'menu',
          pressOpacity: 0.7,
          pressScale: 0.98,
          androidRippleColor: '#22000000',
          children: [
            {type: 'text', textField: 'likes', colorField: 'likedColor', numericRoll: true},
          ],
        },
      },
      getTemplateKey: () => 'row',
      extractFields: (item) => ({likes: item.likes, likedColor: item.likedColor}),
      onPress,
      onLongPress,
      onPressIn,
      onPressOut,
    };

    let renderCalls = 0;
    harness = renderNitroList<LiveRow>({
      data: items,
      estimatedItemSize: 60,
      recycleItems: true,
      nativeTemplate,
      renderItem: ({item}) => {
        renderCalls++;
        return (
          <View>
            <Text>{item.likes}</Text>
          </View>
        );
      },
    });
    harness.layout(400, 800);
    await harness.settle(20);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0]!;
    const before = session.templateChunks.length;
    const rendersBefore = renderCalls;

    // Live patch via ref
    act(() => {
      harness!.ref.current!.patchTemplateFields([
        {index: 3, fields: {likes: '4', likedColor: '#ef4444'}, layout: 'preserve'},
      ]);
    });

    expect(renderCalls).toBe(rendersBefore); // 0 React renders!
    expect(session.templateChunks.length).toBe(before + 1);
    const pkt = session.templateChunks[session.templateChunks.length - 1]!;
    expect(pkt.startIndex).toBe(NATIVE_TEMPLATE_PATCH_SENTINEL);
    expect(pkt.count).toBe(1);
    expect(pkt.totalCount).toBe(1); // preserveLayout = true
    expect(pkt.reset).toBe(false);

    // Prefix protocol routing for onPress / onLongPress / onPressIn / onPressOut
    session.onNativePress?.(3, '\u0001pi:open');
    session.onNativePress?.(3, '\u0001po:open');
    session.onNativePress?.(3, 'open');
    session.onNativePress?.(3, '\u0001lp:menu');
    expect(onPressIn).toHaveBeenCalledWith(3, 'open');
    expect(onPressOut).toHaveBeenCalledWith(3, 'open');
    expect(onPress).toHaveBeenCalledWith(3, 'open');
    expect(onLongPress).toHaveBeenCalledWith(3, 'menu');
  });

  test('DataSource.update inside active viewport uses live field-patch fast-path (-2) and scrollToOffset pre-packs destination', async () => {
    setNativeHostMockEnabledForTests(true);
    let revision = 0;
    const length = 10_000;
    const listeners = new Set<(b: DataSourceMutationBatch) => void>();
    const overrides = new Map<number, LiveRow>();
    const source: NitroListDataSource<LiveRow> = {
      getLength: () => length,
      getRevision: () => revision,
      getItem: (i) =>
        overrides.get(i) ?? {
          id: `id-${i}`,
          likes: String(i),
          likedColor: '#333333',
          opacity: 1,
          visible: true,
        },
      getKey: (i) => `id-${i}`,
      subscribe: (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };

    const nativeTemplate: NativeTemplateConfig<LiveRow> = {
      templates: {
        row: {
          type: 'column',
          children: [{type: 'text', textField: 'likes', colorField: 'likedColor'}],
        },
      },
      getTemplateKey: () => 'row',
      extractFields: (item) => ({likes: item.likes, likedColor: item.likedColor}),
    };

    harness = renderNitroList<LiveRow>({
      dataSource: source,
      estimatedItemSize: 60,
      recycleItems: true,
      nativeTemplate,
      renderItem: ({item}) => (
        <View>
          <Text>{item?.likes ?? ''}</Text>
        </View>
      ),
    });
    harness.layout(400, 800);
    await harness.settle(20);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0]!;

    // 1. Update visible item #2 via DataSource.update -> live field-patch sentinel (-2)!
    const beforePatch = session.templateChunks.length;
    overrides.set(2, {
      id: 'id-2',
      likes: '999',
      likedColor: '#10b981',
      opacity: 1,
      visible: true,
    });
    revision++;
    act(() => {
      for (const l of listeners) {
        l({
          previousRevision: revision - 1,
          revision,
          previousLength: length,
          length,
          operations: [{type: 'update', index: 2, count: 1, layout: 'preserve'}],
        });
      }
    });
    expect(session.templateChunks.length).toBe(beforePatch + 1);
    const patchPkt = session.templateChunks[session.templateChunks.length - 1]!;
    expect(patchPkt.startIndex).toBe(NATIVE_TEMPLATE_PATCH_SENTINEL);
    expect(patchPkt.totalCount).toBe(1);

    // 2. Jump via scrollToOffset to index ~5000 (y = 300,000) -> synchronously pre-packs chunk around 5000!
    const beforeJump = session.templateChunks.length;
    act(() => {
      void harness!.ref.current!.scrollToOffset({offset: 300_000, animated: false});
    });
    expect(session.templateChunks.length).toBeGreaterThan(beforeJump);
    const jumpChunk = session.templateChunks[session.templateChunks.length - 1]!;
    expect(jumpChunk.startIndex).toBeLessThanOrEqual(5000);
    expect(jumpChunk.startIndex + jumpChunk.count).toBeGreaterThan(5000);
  });
});
