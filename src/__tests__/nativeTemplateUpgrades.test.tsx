import {afterEach, beforeEach, describe, expect, jest, test} from '@jest/globals';
import React from 'react';
import {Text, View} from 'react-native';
import {act} from 'react-test-renderer';

import {
  compileNativeTemplate,
  packNativeTemplateChunk,
  type NativeTemplateConfig,
} from '../nativeTemplate';
import {
  createDataSourceArrayView,
  type DataSourceMutationBatch,
  type NitroListDataSource,
} from '../dataSource';
import {resetNativeHostCacheForTests} from '../nativeHost';
import {
  getMockNativeHostSessionsForTests,
  resetMockNativeHostForTests,
  setNativeHostMockEnabledForTests,
} from './helpers/mockNitroModules';
import {renderNitroList, type NitroListHarness} from './helpers/harness';

interface FeedRow {
  id: string;
  title: string;
  badge: string;
  photo: string;
}

describe('Phase 4: nativeTemplate upgrades', () => {
  let harness: NitroListHarness<FeedRow> | null = null;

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

  test('compiles iosRenderer core-text (1-line only), androidHardwareBitmap, border, and row flex/flexShrink', () => {
    const config: NativeTemplateConfig<FeedRow> = {
      templates: {
        default: {
          type: 'row',
          paddingHorizontal: 12,
          paddingVertical: 10,
          gap: 8,
          borderWidth: 1,
          borderColor: '#E5E7EB',
          borderRadius: 12,
          children: [
            {
              type: 'image',
              uriField: 'photo',
              width: 160,
              height: 160,
              borderRadius: 8,
              borderWidth: 2,
              borderColor: '#111827',
              androidHardwareBitmap: true,
            },
            {
              type: 'column',
              flex: 1,
              children: [
                {
                  type: 'text',
                  textField: 'title',
                  fontSize: 16,
                  maxLines: 1,
                  iosRenderer: 'core-text',
                  flexShrink: 1,
                },
                {
                  type: 'text',
                  textField: 'badge',
                  fontSize: 12,
                  maxLines: 2,
                  // Ignored when maxLines !== 1
                  iosRenderer: 'core-text',
                },
              ],
            },
          ],
        },
      },
      extractFields: (item) => ({
        title: item.title,
        badge: item.badge,
        photo: item.photo,
      }),
    };

    const compiled = compileNativeTemplate(config);
    const parsed = JSON.parse(compiled.schemaJson);

    expect(parsed.hwImgFs).toEqual([compiled.stringFields.indexOf('photo')]);
    const root = parsed.tmpls[0].root;
    expect(root.bw).toBe(1);
    expect(root.bc).toBe('#E5E7EB');
    expect(root.br).toBe(12);

    const img = root.ch[0];
    expect(img.ahb).toBe(1);
    expect(img.bw).toBe(2);
    expect(img.bc).toBe('#111827');

    const col = root.ch[1];
    expect(col.fx).toBe(1);

    const titleText = col.ch[0];
    expect(titleText.ir).toBe(1);
    expect(titleText.ml).toBe(1);
    expect(titleText.fsr).toBe(1);

    const multilineText = col.ch[1];
    expect(multilineText.ir).toBeUndefined();
    expect(multilineText.ml).toBe(2);
  });

  test('omits hwImgFs when no image enables androidHardwareBitmap', () => {
    const compiled = compileNativeTemplate<FeedRow>({
      templates: {
        default: {
          type: 'image',
          uriField: 'photo',
          width: 48,
          height: 48,
        },
      },
      extractFields: (item) => ({photo: item.photo}),
    });
    const parsed = JSON.parse(compiled.schemaJson);
    expect(parsed.hwImgFs).toBeUndefined();
    expect(parsed.tmpls[0].root.ahb).toBeUndefined();
  });

  test('packs sparse dataSource chunks safely when some items are unloaded (undefined)', () => {
    const config: NativeTemplateConfig<FeedRow> = {
      templates: {
        default: {
          type: 'row',
          children: [
            {type: 'text', textField: 'title', maxLines: 1, iosRenderer: 'core-text'},
            {type: 'image', uriField: 'photo', aspectRatioField: 'ar', androidHardwareBitmap: true},
          ],
        },
      },
      extractFields: (item) => ({
        title: item.title,
        photo: item.photo,
        ar: 1.5,
      }),
    };
    const compiled = compileNativeTemplate(config);

    const source: NitroListDataSource<FeedRow> = {
      getLength: () => 5,
      getItem: (idx) =>
        idx === 1 || idx === 3
          ? undefined
          : {id: `r-${idx}`, title: `Row ${idx}`, badge: 'ok', photo: 'https://cdn.example/a.jpg'},
      getKey: (idx) => `r-${idx}`,
      getRevision: () => 1,
      subscribe: () => () => {},
    };
    const view = createDataSourceArrayView(source, 5, 1);
    const buf = packNativeTemplateChunk(view, 0, 5, compiled, config);
    const dv = new DataView(buf);
    expect(dv.getInt32(0, true)).toBe(5); // count
    expect(dv.getInt32(4, true)).toBe(2); // string fields (title, photo)
    expect(dv.getInt32(8, true)).toBe(1); // number fields (ar)

    const tmplAligned = (5 + 3) & ~3;
    const numBase = 16 + tmplAligned;
    const f32 = new Float32Array(buf, numBase, 5);
    expect(f32[0]).toBeCloseTo(1.5, 4);
    expect(Number.isNaN(f32[1])).toBe(true);
    expect(f32[2]).toBeCloseTo(1.5, 4);
    expect(Number.isNaN(f32[3])).toBe(true);
    expect(f32[4]).toBeCloseTo(1.5, 4);

    const strTableBase = numBase + 5 * 4;
    const i32 = new Int32Array(buf, strTableBase, 5 * 2 * 2);
    // Unloaded index 1 has len === -1 for both string fields
    expect(i32[1 * 4 + 1]).toBe(-1);
    expect(i32[1 * 4 + 3]).toBe(-1);
    // Loaded index 0 and 2 share the exact same deduplicated photo URI offset
    expect(i32[0 * 4 + 2]).toBe(i32[2 * 4 + 2]);
    expect(i32[0 * 4 + 3]).toBeGreaterThan(0);
  });

  test('integrates nativeTemplate with 1M dataSource: incremental update & live onRequestData', async () => {
    setNativeHostMockEnabledForTests(true);
    resetNativeHostCacheForTests();

    let length = 1_000_000;
    let revision = 1;
    const listeners = new Set<(batch: DataSourceMutationBatch) => void>();
    const overrides = new Map<number, FeedRow>();

    const source: NitroListDataSource<FeedRow> = {
      getLength: () => length,
      getItem: (idx) =>
        overrides.get(idx) ?? {
          id: `id-${idx}`,
          title: `Item ${idx}`,
          badge: 'new',
          photo: 'https://cdn.example/photo.jpg',
        },
      getKey: (idx) => `id-${idx}`,
      getRevision: () => revision,
      subscribe: (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };

    const nativeTemplate: NativeTemplateConfig<FeedRow> = {
      templates: {
        default: {
          type: 'row',
          borderWidth: 1,
          borderColor: '#ddd',
          children: [
            {type: 'text', textField: 'title', maxLines: 1, iosRenderer: 'core-text', flex: 1},
            {type: 'text', textField: 'badge', maxLines: 1},
          ],
        },
      },
      extractFields: (item) => ({title: item.title, badge: item.badge}),
    };

    harness = renderNitroList<FeedRow>({
      dataSource: source,
      estimatedItemSize: 60,
      recycleItems: true,
      nativeTemplate,
      renderItem: ({item}) => (
        <View>
          <Text>{item?.title ?? ''}</Text>
        </View>
      ),
    });
    harness.layout(400, 800);
    await harness.settle(20);

    const sessions = Array.from(getMockNativeHostSessionsForTests().values());
    expect(sessions.length).toBe(1);
    const session = sessions[0]!;
    expect(session.templateSchemaJson).toBeTruthy();

    // 1. Surgical update at index 500,000 packs ONLY index 500,000 with reset=false!
    const chunksBeforeUpdate = session.templateChunks.length;
    overrides.set(500_000, {
      id: 'id-500000',
      title: 'Updated 500k',
      badge: 'hot',
      photo: 'https://cdn.example/photo.jpg',
    });
    const prevLen = length;
    revision++;
    act(() => {
      for (const l of listeners) {
        l({
          previousRevision: revision - 1,
          revision,
          previousLength: prevLen,
          length,
          operations: [{type: 'update', index: 500_000, count: 1, layout: 'preserve'}],
        });
      }
    });

    expect(session.templateChunks.length).toBe(chunksBeforeUpdate + 1);
    const updateChunk = session.templateChunks[session.templateChunks.length - 1]!;
    expect(updateChunk.startIndex).toBe(500_000);
    expect(updateChunk.count).toBe(1);
    expect(updateChunk.totalCount).toBe(1_000_000);
    expect(updateChunk.reset).toBe(false);

    // 2. Prepend 50 items via dataSource (0 parent re-renders) and trigger native onRequestData
    // near the new tail (1_000_000..1_000_050) -> must use live itemCountRef (1_000_050), not stale 1_000_000!
    const lenBeforePrepend = length;
    length += 50;
    revision++;
    act(() => {
      for (const l of listeners) {
        l({
          previousRevision: revision - 1,
          revision,
          previousLength: lenBeforePrepend,
          length,
          operations: [{type: 'splice', index: 0, deleteCount: 0, insertCount: 50}],
        });
      }
    });
    expect(session.templateShifts.length).toBe(1);
    expect(session.templateShifts[0]).toEqual({delta: 50, totalCount: 1_000_050});

    const chunksBeforeReq = session.templateChunks.length;
    act(() => {
      session.onNativeDataRequest?.(1_000_000, 50);
    });
    expect(session.templateChunks.length).toBe(chunksBeforeReq + 1);
    const reqChunk = session.templateChunks[session.templateChunks.length - 1]!;
    expect(reqChunk.startIndex).toBe(1_000_000);
    expect(reqChunk.count).toBe(50);
    expect(reqChunk.totalCount).toBe(1_000_050);
    expect(reqChunk.reset).toBe(false);
  });
});
