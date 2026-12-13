import {PixelRatio} from 'react-native';

import {NitroListDevFlags} from './devFlags';
import {maybeWarnTooManyItemTypes} from './devWarnings';
import type {DataAnalysis} from './dataAnalysis';
import {getCachedFixedSize, getCachedMean, measurementCacheKey} from './measurementCache';
import {nativeFloat64Array, nativeUint16Array} from './nativeBuffers';
import type {NitroListEngine} from './NitroListEngine.nitro';
import {NITRO_LIST_PERF_COMPILED, NitroListPerfMonitor} from './PerfMonitor';

type Ref<V> = {current: V};
export type ItemTypeKey = string | number;

export interface ItemTypesCtx<T> {
  analysis: DataAnalysis;
  items: ReadonlyArray<T>;
  itemCount: number;
  sparseMode?: boolean;
  getItemType?: (item: T, index: number) => ItemTypeKey;
  columnLayout: {spans: Uint16Array} | null;
  engineRef: Ref<NitroListEngine | null>;
  typeIdMapRef: Ref<Map<ItemTypeKey, number>>;
  crossViewportRef: Ref<number>;
  columnsRef: Ref<number>;
  measurementCacheDomain: object;
  cacheWidth: () => number;
  cacheEnabled: boolean;
  autoFixedEnabledRef: Ref<boolean>;
  autoFixedTypesRef: Ref<ReadonlyMap<ItemTypeKey, number>>;
  commitAutoFixedTypes: (next: Map<ItemTypeKey, number>, pushSizes: boolean) => void;
}

export interface ItemTypesApi {
  seedTypeMeans: () => void;
  forgetSent: () => void;
  forgetSeeds: () => void;
  resolveTypesRange: (start: number, end: number) => void;
  prepareTypes: () => {
    types: Uint16Array<ArrayBuffer>;
    start: number;
    count: number;
    offset: number;
  };
}

const SPARSE_INITIAL_TYPE_SAMPLE = 24;

export function createItemTypes<T>(ctx: ItemTypesCtx<T>): ItemTypesApi {
  let typedItems: ReadonlyArray<T> | null = null;
  let typedWithCallback = false;
  let typeBuffer: Uint16Array<ArrayBuffer> | null = null;
  let sparseRangeBuffer: Uint16Array<ArrayBuffer> | null = null;
  const sparseResolved = new Set<number>();
  let sentCount = -1;
  const seededKeys = new Set<string>();

  const seedTypeMeans = (): void => {
    const hybrid = ctx.engineRef.current;
    if (!hybrid) return;
    const map = ctx.typeIdMapRef.current;
    const widthDp = ctx.cacheWidth();
    if (!ctx.cacheEnabled || map.size === 0 || widthDp <= 0) return;
    const fontScale = PixelRatio.getFontScale();
    let seedCount = 0;
    const seeds = new Float64Array(map.size * 2);
    for (const [type, id] of map) {
      const key = measurementCacheKey(type, widthDp, fontScale, ctx.measurementCacheDomain);
      if (seededKeys.has(key)) continue;
      const mean = getCachedMean(key);
      if (mean != null) {
        seeds[seedCount * 2] = id;
        seeds[seedCount * 2 + 1] = mean;
        seedCount++;
        seededKeys.add(key);
      }
    }
    if (ctx.autoFixedEnabledRef.current) {
      let next: Map<ItemTypeKey, number> | null = null;
      for (const [type] of map) {
        const size = getCachedFixedSize(
          measurementCacheKey(type, widthDp, fontScale, ctx.measurementCacheDomain),
        );
        const current = ctx.autoFixedTypesRef.current.get(type);
        if (size != null ? current === size : current == null) continue;
        if (next == null) next = new Map(ctx.autoFixedTypesRef.current);
        if (size != null) {
          next.set(type, size);
        } else {
          next.delete(type);
        }
      }
      if (next != null) ctx.commitAutoFixedTypes(next, true);
    }
    if (seedCount === 0) return;
    const pairs = nativeFloat64Array(seedCount * 2);
    pairs.set(seeds.subarray(0, seedCount * 2));
    hybrid.seedTypeMeans(pairs.buffer);
    if (NITRO_LIST_PERF_COMPILED) NitroListPerfMonitor.recordJsiCall();
  };

  const resolveTypesRange = (start: number, end: number): void => {
    const hybrid = ctx.engineRef.current;
    if (!ctx.sparseMode || ctx.getItemType == null || hybrid == null || ctx.itemCount <= 0) return;
    const lo = Math.max(0, Math.trunc(start));
    const hi = Math.min(ctx.itemCount - 1, Math.trunc(end));
    if (lo > hi) return;
    const map = ctx.typeIdMapRef.current;
    let firstMissing = -1;
    let lastMissing = -1;
    for (let i = lo; i <= hi; i++) {
      if (!sparseResolved.has(i)) {
        if (firstMissing < 0) firstMissing = i;
        lastMissing = i;
      }
    }
    if (firstMissing < 0) return;
    const span = lastMissing - firstMissing + 1;
    if (sparseRangeBuffer == null || sparseRangeBuffer.length < span) {
      sparseRangeBuffer = nativeUint16Array(Math.max(64, span));
    }
    let hasNonZero = false;
    let newTypesAdded = false;
    for (let i = firstMissing; i <= lastMissing; i++) {
      const item = ctx.items[i];
      let id = 0;
      if (item !== undefined) {
        const type = ctx.getItemType(item, i);
        const found = map.get(type);
        if (found == null) {
          id = Math.min(map.size + 1, 65535);
          map.set(type, id);
          newTypesAdded = true;
        } else {
          id = found;
        }
        sparseResolved.add(i);
      }
      if (id !== 0) hasNonZero = true;
      sparseRangeBuffer[i - firstMissing] = id;
    }
    if (sparseResolved.size > 4096) sparseResolved.clear();
    if (hasNonZero) {
      const exact = nativeUint16Array(span);
      exact.set(sparseRangeBuffer.subarray(0, span));
      hybrid.setItemTypesRange(firstMissing, exact.buffer);
      if (NITRO_LIST_PERF_COMPILED) NitroListPerfMonitor.recordJsiCall();
    }
    if (newTypesAdded) {
      maybeWarnTooManyItemTypes(map.size);
      seedTypeMeans();
    }
  };

  const prepareTypes = (): {
    types: Uint16Array<ArrayBuffer>;
    start: number;
    count: number;
    offset: number;
  } => {
    if (ctx.sparseMode) {
      if (typeBuffer == null || typeBuffer.length > 256) {
        typeBuffer = nativeUint16Array(Math.max(64, SPARSE_INITIAL_TYPE_SAMPLE));
      }
      const map = ctx.typeIdMapRef.current;
      if (ctx.getItemType == null || ctx.itemCount <= 0) {
        typedItems = ctx.items;
        typedWithCallback = false;
        sentCount = ctx.itemCount;
        return {types: typeBuffer, start: -1, count: 0, offset: 0};
      }
      const sampleCount = Math.min(ctx.itemCount, SPARSE_INITIAL_TYPE_SAMPLE);
      let anyNonZero = false;
      for (let i = 0; i < sampleCount; i++) {
        const item = ctx.items[i];
        let id = 0;
        if (item !== undefined) {
          const type = ctx.getItemType(item, i);
          const found = map.get(type);
          id = found ?? Math.min(map.size + 1, 65535);
          if (found == null) map.set(type, id);
          sparseResolved.add(i);
        }
        if (id !== 0) anyNonZero = true;
        typeBuffer[i] = id;
      }
      maybeWarnTooManyItemTypes(map.size);
      typedItems = ctx.items;
      typedWithCallback = true;
      sentCount = ctx.itemCount;
      if (!anyNonZero) {
        return {types: typeBuffer, start: -1, count: 0, offset: 0};
      }
      return {types: typeBuffer, start: 0, count: sampleCount, offset: 0};
    }
    const from =
      NitroListDevFlags.dataAppendFastPath &&
      typedItems != null &&
      typedWithCallback === (ctx.getItemType != null) &&
      !ctx.analysis.versionChanged
        ? typedItems === ctx.items
          ? ctx.itemCount
          : ctx.analysis.firstChanged
        : 0;
    if (typeBuffer == null) {
      typeBuffer = nativeUint16Array(Math.max(ctx.itemCount, 64));
    } else if (typeBuffer.length > Math.max(64, ctx.itemCount * 4)) {
      const next = nativeUint16Array(Math.max(64, ctx.itemCount));
      next.set(typeBuffer.subarray(0, next.length));
      typeBuffer = next;
    } else if (typeBuffer.length < ctx.itemCount) {
      const next = nativeUint16Array(Math.max(ctx.itemCount, typeBuffer.length * 2, 64));
      next.set(typeBuffer);
      typeBuffer = next;
    }
    const buffer = typeBuffer;
    let changedFrom = sentCount < 0 ? 0 : ctx.itemCount;
    const map = ctx.typeIdMapRef.current;
    const initializedUniformTypes =
      typedItems == null &&
      ctx.getItemType == null;
    for (let i = initializedUniformTypes ? ctx.itemCount : from; i < ctx.itemCount; ++i) {
      let id = 0;
      if (ctx.getItemType != null) {
        const type = ctx.getItemType(ctx.items[i], i);
        const found = map.get(type);
        id = found ?? Math.min(map.size + 1, 65535);
        if (found == null) map.set(type, id);
      }
      if (buffer[i] !== id || (i >= sentCount && id !== 0))
        changedFrom = Math.min(changedFrom, i);
      buffer[i] = id;
    }
    maybeWarnTooManyItemTypes(map.size);
    typedItems = ctx.items;
    typedWithCallback = ctx.getItemType != null;
    sentCount = ctx.itemCount;
    return {
      types: buffer,
      start: changedFrom >= ctx.itemCount ? -1 : changedFrom,
      count: Math.max(0, ctx.itemCount - changedFrom),
      offset: changedFrom,
    };
  };

  return {
    prepareTypes,
    resolveTypesRange,
    seedTypeMeans,
    forgetSent: () => {
      sentCount = -1;
      seededKeys.clear();
      sparseResolved.clear();
    },
    forgetSeeds: () => {
      seededKeys.clear();
    },
  };
}
