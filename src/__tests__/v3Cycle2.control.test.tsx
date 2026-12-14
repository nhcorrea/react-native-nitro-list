import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {Text} from 'react-native';
import {act} from 'react-test-renderer';
import {resetNativeHostCacheForTests} from '../nativeHost';
import {
  compileNativeTemplate,
  packNativeTemplateChunk,
  type NativeTemplateConfig,
} from '../nativeTemplate';
import {renderNitroList} from './helpers/harness';
import {
  getMockNativeHostSessionsForTests,
  resetMockNativeHostForTests,
  setNativeHostMockEnabledForTests,
} from './helpers/mockNitroModules';

describe('v3 Cycle 2 control: windowed lazy nativeTemplate packing & single-pass UTF-8 encoder', () => {
  let harness: {unmount: () => void} | null = null;

  beforeEach(() => {
    jest.useFakeTimers();
    resetNativeHostCacheForTests();
    resetMockNativeHostForTests();
    setNativeHostMockEnabledForTests(true);
  });

  afterEach(() => {
    harness?.unmount();
    harness = null;
    resetMockNativeHostForTests();
    resetNativeHostCacheForTests();
    jest.useRealTimers();
  });

  it('packs ASCII, multi-byte UTF-8, emojis, nulls, and deduplicated strings identically via single-pass scratch encoder', () => {
    type Row = {id: string; name: string; body: string; score: number | null};
    const config: NativeTemplateConfig<Row> = {
      nativeIdPrefix: 'row-',
      templates: {
        default: {
          type: 'column',
          children: [
            {type: 'text', textField: 'name', fontSize: 15, fontWeight: '600'},
            {type: 'text', textField: 'body', fontSize: 14, lineHeight: 20},
          ],
        },
      },
      extractFields: (item) => ({
        name: item.name,
        body: item.body,
        score: item.score,
      }),
    };
    const compiled = compileNativeTemplate(config);
    const items: Row[] = [
      {id: '0', name: 'Ana', body: 'Olá mundo 🚀 café naïve', score: 1.5},
      {id: '1', name: 'Ana', body: 'Plain ASCII repeated test', score: null},
      {id: '2', name: 'José', body: 'Olá mundo 🚀 café naïve', score: 0},
      {id: '3', name: '', body: '日本語テスト ✨👍', score: -42.25},
    ];

    const buf = packNativeTemplateChunk(items, 0, items.length, compiled, config);
    const view = new DataView(buf);
    const bytes = new Uint8Array(buf);
    const pktCount = view.getInt32(0, true);
    const numStr = view.getInt32(4, true);
    const numNum = view.getInt32(8, true);
    const strPoolOff = view.getInt32(12, true);

    expect(pktCount).toBe(4);
    expect(numStr).toBe(compiled.stringFields.length);
    expect(numNum).toBe(compiled.numberFields.length);
    expect(strPoolOff).toBeGreaterThanOrEqual(16);
    expect(strPoolOff).toBeLessThan(buf.byteLength);

    const tmplAligned = (pktCount + 3) & ~3;
    const strTableBase = 16 + tmplAligned + pktCount * numNum * 4;
    const nameFieldIdx = compiled.stringFields.indexOf('name');
    const bodyFieldIdx = compiled.stringFields.indexOf('body');
    const decodeEntry = (row: number, fIdx: number): {off: number; len: number; str: string | null} => {
      const base = strTableBase + (row * numStr + fIdx) * 8;
      const off = view.getInt32(base, true);
      const len = view.getInt32(base + 4, true);
      if (len < 0) return {off, len, str: null};
      const slice = bytes.subarray(strPoolOff + off, strPoolOff + off + len);
      return {off, len, str: new TextDecoder().decode(slice)};
    };

    const n0 = decodeEntry(0, nameFieldIdx);
    const n1 = decodeEntry(1, nameFieldIdx);
    expect(n0.str).toBe('Ana');
    expect(n1.str).toBe('Ana');
    expect(n0.off).toBe(n1.off);

    const b0 = decodeEntry(0, bodyFieldIdx);
    const b2 = decodeEntry(2, bodyFieldIdx);
    expect(b0.str).toBe('Olá mundo 🚀 café naïve');
    expect(b2.str).toBe('Olá mundo 🚀 café naïve');
    expect(b0.off).toBe(b2.off);

    expect(decodeEntry(3, nameFieldIdx).str).toBe('');
    expect(decodeEntry(3, bodyFieldIdx).str).toBe('日本語テスト ✨👍');
  });

  it('packs only a single 256-item head window on initial mount for 10,000-item lists (O(1) startup)', async () => {
    type Item = {id: string; title: string};
    const data: Item[] = Array.from({length: 10000}, (_, i) => ({
      id: `item-${i}`,
      title: `Post ${i}`,
    }));
    const template: NativeTemplateConfig<Item> = {
      nativeIdPrefix: 'feed-',
      templates: {
        default: {
          type: 'column',
          children: [{type: 'text', textField: 'title', fontSize: 15}],
        },
      },
      extractFields: (item) => ({title: item.title}),
    };

    const mounted = renderNitroList<Item>({
      data,
      recycleItems: true,
      estimatedItemSize: 80,
      keyExtractor: (item) => item.id,
      renderItem: ({item}) => <Text>{item.title}</Text>,
      nativeTemplate: template,
    });
    harness = mounted;
    mounted.layout(360, 640);
    await mounted.settle(50);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    expect(session).toBeDefined();
    expect(session.templateChunks).toHaveLength(1);
    expect(session.templateChunks[0]).toMatchObject({
      startIndex: 0,
      count: 256,
      totalCount: 10000,
      reset: true,
    });

    // Verify on-demand chunk pull packs only the requested 256-item window
    await act(async () => {
      session.onNativeDataRequest?.(5120, 256);
    });
    expect(session.templateChunks).toHaveLength(2);
    expect(session.templateChunks[1]).toMatchObject({
      startIndex: 5120,
      count: 256,
      totalCount: 10000,
      reset: false,
    });
  });

  it('packs only the 256-item tail window on initial mount when alignItemsAtEnd/maintainScrollAtEnd is active', async () => {
    type Msg = {id: string; text: string};
    const data: Msg[] = Array.from({length: 2000}, (_, i) => ({
      id: `msg-${i}`,
      text: `Message ${i}`,
    }));
    const template: NativeTemplateConfig<Msg> = {
      nativeIdPrefix: 'chat-',
      templates: {
        default: {
          type: 'column',
          children: [{type: 'text', textField: 'text', fontSize: 15}],
        },
      },
      extractFields: (item) => ({text: item.text}),
    };

    const mounted = renderNitroList<Msg>({
      data,
      recycleItems: true,
      estimatedItemSize: 60,
      alignItemsAtEnd: true,
      maintainScrollAtEnd: true,
      keyExtractor: (item) => item.id,
      renderItem: ({item}) => <Text>{item.text}</Text>,
      nativeTemplate: template,
    });
    harness = mounted;
    mounted.layout(360, 640);
    await mounted.settle(50);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    expect(session).toBeDefined();
    expect(session.templateChunks).toHaveLength(1);
    expect(session.templateChunks[0]).toMatchObject({
      startIndex: 2000 - 256,
      count: 256,
      totalCount: 2000,
      reset: true,
    });
  });

  it('packs a 256-item centered window around initialScrollIndex when >= 256', async () => {
    type Item = {id: string; title: string};
    const data: Item[] = Array.from({length: 4000}, (_, i) => ({
      id: `item-${i}`,
      title: `Item ${i}`,
    }));
    const template: NativeTemplateConfig<Item> = {
      nativeIdPrefix: 'mid-',
      templates: {
        default: {
          type: 'column',
          children: [{type: 'text', textField: 'title', fontSize: 15}],
        },
      },
      extractFields: (item) => ({title: item.title}),
    };

    const mounted = renderNitroList<Item>({
      data,
      recycleItems: true,
      estimatedItemSize: 80,
      initialScrollIndex: 1500,
      keyExtractor: (item) => item.id,
      renderItem: ({item}) => <Text>{item.title}</Text>,
      nativeTemplate: template,
    });
    harness = mounted;
    mounted.layout(360, 640);
    await mounted.settle(50);

    const session = Array.from(getMockNativeHostSessionsForTests().values())[0];
    expect(session).toBeDefined();
    expect(session.templateChunks).toHaveLength(1);
    expect(session.templateChunks[0]).toMatchObject({
      startIndex: 1500 - 64,
      count: 256,
      totalCount: 4000,
      reset: true,
    });
  });
});
