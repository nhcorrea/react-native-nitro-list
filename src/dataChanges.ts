import type {DataAnalysis} from './dataAnalysis';
import {detectFastArraySplice, SPARSE_LAYOUT_MIN_ITEMS} from './dataSource';
import {
  buildKeyRemapPairs,
  REMAP_MIN_MAPPED_FRACTION,
  type KeyRemapAnchor,
  type KeyRemapPairs,
} from './keyRemap';
import {maybeWarnMissingKeyExtractor} from './devWarnings';
import {MVCP_POSITION_EPSILON} from './measurement';
import {nativeFloat64Array} from './nativeBuffers';
import type {NitroListEngine} from './NitroListEngine.nitro';
import type {ViewToken} from './viewability';

type Ref<V> = {current: V};
type RangeState = {start: number; end: number; layoutVersion: number};

export interface DataChangeCtx<T> {
  commitData: (
    remap: KeyRemapPairs | null,
    reset: boolean,
    invalidateFrom: number,
    previous?: ReadonlyArray<T>,
  ) => void;
  analysis: DataAnalysis;
  items: ReadonlyArray<T>;
  dataVersion: unknown;
  dataKey?: string | number;
  isDataSource?: boolean;
  applyFastSplice?: (op: {
    type: 'splice';
    index: number;
    deleteCount: number;
    insertCount: number;
  }) => boolean;
  keyExtractor?: (item: T, index: number) => string;
  itemsAreEqual?: (previous: T, next: T, index: number) => boolean;
  previousItemsRef: Ref<ReadonlyArray<T>>;
  previousDataVersionRef: Ref<unknown>;
  previousDataKeyRef?: Ref<string | number | undefined>;
  dataJustChangedRef: Ref<boolean>;
  engineRef: Ref<NitroListEngine | null>;
  mvcpStateRef: Ref<{
    enabled: boolean;
    anchor: {index: number; key: string | null; offset: number} | null;
  }>;
  mvcpResolvedRef: Ref<{size: boolean; data: boolean; anchor?: 'start' | 'end'}>;
  applyMvcpCorrectionRef: Ref<(diff: number, allowFromStart?: boolean) => void>;
  alignPadRef?: Ref<number>;
  deferEdgeCheckRef?: Ref<boolean>;
  updateAlignPadRef?: Ref<() => number>;
  checkEdgeCallbacksRef?: Ref<() => void>;
  viewableRef: Ref<Map<number, ViewToken<T>>>;
  pendingRef: Ref<Map<number, number>>;
  isPrewarmingRangeRef: Ref<boolean>;
  lastPrewarmRangeRef: Ref<RangeState | null>;
  lastViewabilityEvalRef: Ref<{
    offset: number;
    start: number;
    end: number;
    layoutVersion: number;
  }>;
  viewabilityTimerRef: Ref<ReturnType<typeof setTimeout> | null>;
  cancelFlingPrewarm: () => void;
  setPrewarmRangeTracked: (next: RangeState | null) => void;
  invalidateLayoutCache: () => void;
  readItemOffset: (index: number) => number;
  readItemSize?: (index: number) => number;
  evaluateViewability: () => void;
}

function findAnchorIndex<T>(
  items: ReadonlyArray<T>,
  keyExtractor: (item: T, index: number) => string,
  anchor: KeyRemapAnchor,
): number {
  const sameIndexItem = items[anchor.index];
  if (sameIndexItem !== undefined && keyExtractor(sameIndexItem, anchor.index) === anchor.key) {
    return anchor.index;
  }
  for (let i = 0; i < items.length; i++) {
    if (keyExtractor(items[i], i) === anchor.key) return i;
  }
  return -1;
}

export function createDataChangeHandler<T>(ctx: DataChangeCtx<T>): () => void {
  let remapBuffer: Float64Array<ArrayBuffer> | null = null;
  const allocateRemapPairs = (length: number): Float64Array<ArrayBuffer> => {
    if (remapBuffer == null || remapBuffer.length < length || remapBuffer.length > Math.max(256, length * 4)) {
      remapBuffer = nativeFloat64Array(Math.max(256, length));
    }
    return remapBuffer;
  };
  return function onDataMaybeChanged(): void {
    const dataKeyChanged =
      ctx.previousDataKeyRef != null && !Object.is(ctx.previousDataKeyRef.current, ctx.dataKey);
    const versionChanged =
      !Object.is(ctx.previousDataVersionRef.current, ctx.dataVersion) || dataKeyChanged;
    let committed = false;
    if (ctx.previousItemsRef.current !== ctx.items || versionChanged) {
      ctx.dataJustChangedRef.current = true;
      const prevItems = ctx.previousItemsRef.current;
      ctx.previousItemsRef.current = ctx.items;
      ctx.previousDataVersionRef.current = ctx.dataVersion;
      if (ctx.previousDataKeyRef != null) {
        ctx.previousDataKeyRef.current = ctx.dataKey;
      }
      const keysChanged = ctx.analysis.keysChanged;
      if (versionChanged || keysChanged) {
        if (!versionChanged) {
          maybeWarnMissingKeyExtractor(
            ctx.keyExtractor != null,
            prevItems.length,
            ctx.items.length,
          );
        }
        const mvcpAnchorBefore =
          ctx.mvcpStateRef.current.enabled &&
          ctx.mvcpResolvedRef.current.data &&
          ctx.keyExtractor != null
            ? ctx.mvcpStateRef.current.anchor
            : null;
        const anchorRequest: KeyRemapAnchor | null =
          mvcpAnchorBefore != null && mvcpAnchorBefore.key != null
            ? {index: mvcpAnchorBefore.index, key: mvcpAnchorBefore.key}
            : null;
        const anchorOffsetBefore = mvcpAnchorBefore?.offset ?? 0;
        const alignPadBefore = ctx.alignPadRef?.current ?? 0;
        let remapPairs: KeyRemapPairs | null = null;
        let resolvedAnchorIndex: number | null = null;
        let appliedFastSplice = false;
        if (
          !versionChanged &&
          !ctx.isDataSource &&
          ctx.applyFastSplice != null &&
          Math.max(prevItems.length, ctx.items.length) >= SPARSE_LAYOUT_MIN_ITEMS
        ) {
          const fast = detectFastArraySplice(prevItems, ctx.items);
          if (fast != null && (fast.index === 0 || fast.index === prevItems.length || fast.index === ctx.items.length)) {
            if (mvcpAnchorBefore != null && anchorRequest != null) {
              const delEnd = fast.index + fast.deleteCount;
              if (mvcpAnchorBefore.index >= fast.index && mvcpAnchorBefore.index < delEnd) {
                resolvedAnchorIndex = -1;
              } else if (mvcpAnchorBefore.index >= delEnd) {
                resolvedAnchorIndex = mvcpAnchorBefore.index + (fast.insertCount - fast.deleteCount);
              } else {
                resolvedAnchorIndex = mvcpAnchorBefore.index;
              }
            }
            appliedFastSplice = ctx.applyFastSplice(fast);
          }
        }
        if (!appliedFastSplice && !versionChanged && !ctx.isDataSource && ctx.keyExtractor != null && ctx.items.length > 0) {
          const remap = buildKeyRemapPairs(
            prevItems,
            ctx.items,
            ctx.keyExtractor,
            (previous, next, index) =>
              Object.is(previous, next) || ctx.itemsAreEqual?.(previous, next, index) === true,
            anchorRequest,
            allocateRemapPairs,
          );
          if (remap != null) {
            resolvedAnchorIndex = remap.anchorIndex;
            if (remap.mappedCount >= ctx.items.length * REMAP_MIN_MAPPED_FRACTION) {
              remapPairs = remap;
            }
          }
        }
        const prevDeferred = ctx.deferEdgeCheckRef?.current ?? false;
        if (ctx.deferEdgeCheckRef != null) ctx.deferEdgeCheckRef.current = true;
        try {
          if (!appliedFastSplice) {
            ctx.commitData(remapPairs, remapPairs == null, ctx.analysis.firstChanged);
          }
          committed = true;
          ctx.updateAlignPadRef?.current();
          const deltaAlignPad = (ctx.alignPadRef?.current ?? 0) - alignPadBefore;
          if (mvcpAnchorBefore != null && anchorRequest != null && ctx.keyExtractor) {
            const newIndex =
              resolvedAnchorIndex ?? findAnchorIndex(ctx.items, ctx.keyExtractor, anchorRequest);
            if (newIndex >= 0) {
              ctx.invalidateLayoutCache();
              const anchorEnd = ctx.mvcpResolvedRef.current.anchor === 'end';
              const offsetAfter =
                ctx.readItemOffset(newIndex) + (anchorEnd ? (ctx.readItemSize?.(newIndex) ?? 0) : 0);
              const engineDiff = offsetAfter - anchorOffsetBefore;
              const physicalDiff = engineDiff + deltaAlignPad;
              ctx.mvcpStateRef.current.anchor = {
                index: newIndex,
                key: anchorRequest.key,
                offset: anchorOffsetBefore,
              };
              if (Math.abs(physicalDiff) > MVCP_POSITION_EPSILON) {
                ctx.applyMvcpCorrectionRef.current(physicalDiff, deltaAlignPad < 0);
              }
              if (ctx.mvcpStateRef.current.anchor != null) {
                ctx.mvcpStateRef.current.anchor.offset = offsetAfter;
              }
            } else {
              ctx.mvcpStateRef.current.anchor = null;
            }
          }
        } finally {
          if (ctx.deferEdgeCheckRef != null) ctx.deferEdgeCheckRef.current = prevDeferred;
        }
        if (!prevDeferred) {
          ctx.checkEdgeCallbacksRef?.current();
        }
        ctx.viewableRef.current = new Map();
        ctx.pendingRef.current = new Map();
        ctx.isPrewarmingRangeRef.current = false;
        ctx.lastPrewarmRangeRef.current = null;
        ctx.cancelFlingPrewarm();
        ctx.setPrewarmRangeTracked(null);
        ctx.invalidateLayoutCache();
        ctx.lastViewabilityEvalRef.current = {
          offset: Number.NaN,
          start: -1,
          end: -2,
          layoutVersion: -1,
        };
        if (ctx.viewabilityTimerRef.current != null) {
          clearTimeout(ctx.viewabilityTimerRef.current);
          ctx.viewabilityTimerRef.current = null;
        }
      } else {
        ctx.commitData(null, false, ctx.analysis.firstChanged, prevItems);
        committed = true;
        const viewable = ctx.viewableRef.current;
        for (const [idx, tok] of viewable) {
          const item = ctx.items[idx];
          if (item !== undefined && tok.item !== item) {
            viewable.set(idx, {...tok, item});
          }
        }
      }
    }
    if (!committed) ctx.commitData(null, false, -1);
    ctx.evaluateViewability();
  };
}
