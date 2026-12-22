import {analyzeData} from './dataAnalysis';
import {
  createDataSourceArrayView,
  detectFastArraySplice,
  packMutationOps,
  SPARSE_LAYOUT_MIN_ITEMS,
  transformIndexThroughOps,
  validateDataSourceBatch,
  type DataSourceMutationBatch,
  type NitroListDataSource,
} from './dataSource';
import {hasCoherentInitialSample} from './firstViewport';
import {InitialOverscanAdmission} from './initialOverscan';
import {ResourcePreparationQueue} from './resourcePreparation';
import {DATA_CONFIG_LENGTH, writeDataConfig} from './dataTransaction';
import {emptyNativeBuffer, growNativeFloat64Array, nativeFloat64Array, nativeUint16Array} from './nativeBuffers';
import {NitroModules} from './nitroModules';
import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Animated,
  findNodeHandle,
  PixelRatio,
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from 'react-native';

import {createNitroListEngine, reportEngineMemory, type NitroListEngine} from './NitroListHost';
import {NitroListTemplatePrimitives} from './template/primitives';
import {
  nativeMountedAt,
  observeNativeMounts,
  scrollToNativeOffset,
  setNativeEagerMount,
  setNativeTransitionDiagnostics,
  unobserveNativeMounts,
} from './nativeScroll';
import {pendingCorrectionShift, type PendingScrollCorrection} from './scrollCorrections';
import {MountGate, nextSliceSize} from './mountAdmission';
import {ListStore, type RangeState} from './listStore';
import {NITRO_LIST_PERF_COMPILED, NitroListPerfMonitor} from './PerfMonitor';
import {
  type AdmissionRange,
  gestureSliceBudget,
  growAdmittedRange,
  idleReserveRange,
  PREWARM_ADMISSION_BUDGET_ITEMS,
  rangeCovers,
} from './prewarmAdmission';
import {
  getCachedFixedSize,
  markMeasurementVariable,
  measurementCacheKey,
} from './measurementCache';
import {NitroListDevFlags} from './devFlags';
import {markTransition, transitionFlags, TRANSITION_ORIGIN} from './transitionDiagnostics';
import {computeExecutableMvcpDelta} from './mvcp';
import {
  createScrollToIndex,
  type ScrollToIndexApi,
  type ScrollToIndexCtx,
} from './scrollToIndex';
import {noteScrollCommand, type NitroListScrollCommandEcho} from './scrollEvents';
import {firstDifferingIndex, type KeyRemapPairs} from './keyRemap';
import {
  AlignPadSpacer,
  EndSpaceSpacer,
  IS_DEV,
  ListContainer,
  MAX_PARKED_CELLS,
  MEASUREMENT_NOISE_EPSILON_DP,
  MountMarkerSlot,
  MvcpAdjustAnchorSlot,
  NitroListCells,
  markCellSupplied,
  remeasureHiddenCells,
  resupplyCellSize,
  type CellBridge,
  type ItemsAreEqualFn,
  type ItemTypeKey,
  type NitroListCellsProps,
} from './cells';
import {nextContainerSize} from './containerSize';
import {createImagePrefetcher, type ImagePrefetcher} from './imagePrefetch';
import {
  applyNativeHostMvcpShift,
  attachNativeHost,
  attachNativeSlotContainer,
  clearNativeTemplate,
  detachNativeHost,
  isNativeHostSupported,
  isNativeTemplateSupported,
  notifyNativeHostDataCommit,
  patchNativeTemplateFields,
  setNativeDataRequestHandler,
  setNativeHostMvcpEnabled,
  setNativeHostRenderOptions,
  setNativeHostUserHasOnScroll,
  setNativePressHandler,
  setNativeTemplateData,
  setNativeTemplateSchema,
  shiftNativeTemplateData,
  syncNativeHostNow,
} from './nativeHost';
import {
  compileNativeTemplate,
  packNativeTemplateChunk,
  packNativeTemplatePatches,
  type CompiledNativeTemplate,
  type NativeTemplateFieldPatch,
} from './nativeTemplate';
import {
  NativeHostStickySlot,
  NitroListSlots,
  type NitroListSlotsSharedContext,
} from './NitroListSlots';
import {
  NitroListIslandLayer,
  type IslandLayerController,
} from './NitroListIslandLayer';
import {SlotStore} from './slotStore';
import {
  createEdgeCallbacks,
  type EdgeCallbacksCtx,
  type EdgeLatchState,
} from './edges';
import {computeSticky, sameStickyPush, stickyPushFor, type StickyComputeResult, type StickyPush} from './stickyCompute';
import {NativeStickyHeaderSlot} from './stickyOverlay';
import {createViewability, type ViewabilityCtx} from './viewability';
import {flushWaiters, waitForLayoutPass, waitForNextFrame} from './scrollCommands';
import {createMeasurement, MVCP_POSITION_EPSILON, type MeasurementApi, type MeasurementCtx} from './measurement';
import {createMeasurementRevision, isCurrentMeasurement, type MeasurementIdentity} from './measurementIdentity';
import {
  createLayoutCache,
  type LayoutCacheApi,
  type LayoutCacheCtx,
} from './layoutCache';
import {createDataChangeHandler, type DataChangeCtx} from './dataChanges';
import {createNitroListHandle, type HandleCtx} from './handle';
import {createGeometry, type GeometryApi, type GeometryCtx} from './geometry';
import {
  createRangePipeline,
  type RangePipelineApi,
  type RangePipelineCtx,
} from './rangePipeline';
import {
  createScrollHandlers,
  SCROLL_COMMAND_ECHO_MAX_AGE_MS,
  type ScrollHandlersApi,
  type ScrollHandlersCtx,
} from './scrollHandlers';
import {
  createInitialReveal,
  INITIAL_REVEAL_TIMEOUT_MS,
  type InitialRevealApi,
  type InitialRevealCtx,
} from './initialReveal';
import {
  createItemTypes,
  type ItemTypesApi,
  type ItemTypesCtx,
} from './itemTypes';
import {extractAxisPadding, renderSlot} from './listUtils';
import {publishStableCallbacks, useStableCallback, type StableCallbackBindings} from './stableCallbacks';
import type {UiScrollHandlerInputs} from './uiScrollHandlers';
import type {UiThreadValues} from './uiThread';
import {loadUiThread} from './uiThreadLoader';
import type {
  NitroListHandle,
  NitroListProps,
  NitroListRenderItem,
  NitroListRenderMode,
  NitroListRenderScrollComponent,
  NitroListRenderScrollComponentProps,
  NitroListViewToken,
} from './types';
import {createVelocityRing, resetVelocityRing, shiftVelocityRing} from './scrollVelocity';
import {
  maybeWarnJsOnScrollUnderUiDriver,
  maybeWarnZeroViewport,
  noteRenderItemIdentity,
  warnDevOnce,
  type EstimateDriftStats,
  type RenderItemChurn,
} from './devWarnings';

export {createDataSource, useDataSource} from './dataSource';
export type {
  DataSourceMutationBatch,
  DataSourceOperation,
  MutableNitroListDataSource,
  NitroListAlwaysRenderConfig,
  NitroListAnchoredEndSpaceConfig,
  NitroListDataSource,
  NitroListDataSourceOptions,
  NitroListHandle,
  NitroListImagePrefetchConfig,
  NitroListItemLayout,
  NitroListMaintainVisibleContentPositionConfig,
  NitroListOnViewableItemsChanged,
  NitroListPrepareItem,
  NitroListPreventBlankingConfig,
  NitroListProps,
  NitroListRangeChangeEvent,
  NitroListRenderItem,
  NitroListRenderMode,
  NitroListRenderScrollComponent,
  NitroListRenderScrollComponentProps,
  NitroListRenderTarget,
  NitroListScrollToIndexParams,
  NitroListScrollToKeyParams,
  NitroListScrollToOffsetParams,
  NitroListStickyHeaderConfig,
  NitroListViewToken,
  NitroListViewabilityConfig,
  NitroListVisibleAnchor,
  NitroListWindowSize,
} from './types';
const defaultRenderScrollComponent: NitroListRenderScrollComponent = ({
  ref,
  horizontal,
  snapToOffsets,
  onScroll,
  onScrollBeginDrag,
  onScrollEndDrag,
  onMomentumScrollBegin,
  onMomentumScrollEnd,
  onLayout,
  scrollEventThrottle,
  contentContainerStyle,
  contentOffset,
  maintainVisibleContentPosition,
  children,
}) => (
  <ScrollView
    ref={ref}
    horizontal={horizontal}
    snapToOffsets={snapToOffsets}
    style={StyleSheet.absoluteFill}
    contentContainerStyle={contentContainerStyle}
    contentOffset={contentOffset}
    maintainVisibleContentPosition={maintainVisibleContentPosition}
    onScroll={onScroll}
    onScrollBeginDrag={onScrollBeginDrag}
    onScrollEndDrag={onScrollEndDrag}
    onMomentumScrollBegin={onMomentumScrollBegin}
    onMomentumScrollEnd={onMomentumScrollEnd}
    onLayout={onLayout}
    scrollEventThrottle={scrollEventThrottle}>
    {children}
  </ScrollView>
);

type FlingAdmission = {
  target: AdmissionRange;
  focus: AdmissionRange;
  admitted: AdmissionRange | null;
  direction: 1 | -1;
  rafId: number | null;
  cancelAck: (() => void) | null;
};

type NativeEventAttacher = {
  attachNativeEvent: (target: unknown, eventName: string, mapping: ReadonlyArray<unknown>) => {detach: () => void};
};

const EMPTY: readonly never[] = Object.freeze([]);
const NO_STICKY: readonly number[] = Object.freeze([]);
const MVCP_SCROLL_VIEW_CONFIG = Object.freeze({minIndexForVisible: 0});
const INITIAL_DRAW_DISTANCE_DP = 50;
const FIRST_PAINT_ITEMS = 3;
const ZERO_VIEWPORT_WARNING_FRAMES = 10;
const PROGRAMMATIC_ANIMATED_SETTLE_FALLBACK_MS = 700;
const SCROLL_READINESS_TIMEOUT_MS = 800;
const SCROLL_READINESS_STABLE_FRAMES = 2;
const MEASUREMENT_EPSILON_DP = 1 / PixelRatio.get() + 0.01;
const FLING_TRAVEL_FACTOR = Platform.OS === 'ios' ? 0.4995 : 0.3;
const FLING_MAX_TRAVEL_VIEWPORTS = 4;
const FLING_PREWARM_MAX_ITEMS = 80;
const LIVE_EDGE_FREE_CELLS = 2;
const IDLE_RESERVE_DELAY_MS = 100;
const IDLE_RESERVE_VIEWPORTS = 1;
const IDLE_RESERVE_ATTEMPTS = 10;
const GESTURE_ESTIMATE_HOLD_MAX_MS = 6000;
const ADAPTIVE_ENTER_DP_S = 3000;
const ADAPTIVE_EXIT_DP_S = 1000;
const ADAPTIVE_EXIT_DELAY_MS = 250;
const ENGINE_MEMORY_REPORT_MIN_ITEMS = 4096;

const TEMPLATE_WINDOW_PACKETS = 32;
const TEMPLATE_JUMP_MARGIN = 48;
type PackedTemplateWindow = {start: number; end: number; packets: number};

function releaseNativeEagerMount(): void {
  setNativeEagerMount(false);
}

function holdNativeEagerMount(): () => void {
  setNativeEagerMount(true);
  return releaseNativeEagerMount;
}

function holdNativeEagerMountAfterFrame(): () => void {
  let held = false;
  const frame = requestAnimationFrame(() => {
    held = true;
    setNativeEagerMount(true);
  });
  return () => {
    cancelAnimationFrame(frame);
    if (held) setNativeEagerMount(false);
  };
}

function disableNativeTransitionDiagnostics(): void {
  setNativeTransitionDiagnostics(false);
}

function enableNativeTransitionDiagnostics(): () => void {
  setNativeTransitionDiagnostics(true);
  return disableNativeTransitionDiagnostics;
}

function attachStickyScrollEvent(
  target: unknown,
  value: Animated.Value,
  horizontal: boolean,
  attachedRef: {current: boolean},
): (() => void) | undefined {
  let tag: number | null = null;
  try {
    tag = findNodeHandle(target as React.ComponentRef<typeof View>);
  } catch {
    tag = null;
  }
  if (tag == null) return undefined;
  const attachment = (Animated as unknown as NativeEventAttacher).attachNativeEvent(target, 'onScroll', [
    {nativeEvent: {contentOffset: horizontal ? {x: value} : {y: value}}},
  ]);
  attachedRef.current = true;
  return () => {
    attachedRef.current = false;
    attachment.detach();
  };
}

function watchZeroViewport(mainViewportRef: {current: number}, itemCount: number): () => void {
  let cancelled = false;
  let framesLeft = ZERO_VIEWPORT_WARNING_FRAMES;
  let rafId = 0;
  const tick = () => {
    if (cancelled) return;
    if (mainViewportRef.current > 0) return;
    if (--framesLeft <= 0) {
      maybeWarnZeroViewport(mainViewportRef.current, itemCount);
      return;
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
  return () => {
    cancelled = true;
    cancelAnimationFrame(rafId);
  };
}

function isMvcpAnchorEligible<T>(
  items: ReadonlyArray<T>,
  shouldRestore: (item: T, index: number) => boolean,
  index: number,
): boolean {
  const candidate = items[index];
  return candidate === undefined || shouldRestore(candidate, index) !== false;
}

function scheduleRevealTimeout(setRevealPending: (pending: boolean) => void): () => void {
  const timer = setTimeout(() => setRevealPending(false), INITIAL_REVEAL_TIMEOUT_MS);
  return () => clearTimeout(timer);
}

type NativeSlotRebindsFn = (
  slotCount: number,
  rangeStart: number,
  rangeEnd: number,
  layoutVersion: number,
  totalSize: number,
  stickyIndex: number,
  velocityDpS: number,
  deltas: ArrayBuffer,
) => void;

function createNativeSlotRebindsForwarder(
  implRef: {current: NativeSlotRebindsFn | null},
): NativeSlotRebindsFn {
  return (slotCount, rangeStart, rangeEnd, layoutVersion, totalSize, stickyIndex, velocityDpS, deltas) => {
    implRef.current?.(slotCount, rangeStart, rangeEnd, layoutVersion, totalSize, stickyIndex, velocityDpS, deltas);
  };
}

function attachNativeHostSession(
  nativeHostEligible: boolean,
  engine: NitroListEngine | null,
  scrollRef: {current: ScrollView | null},
  nativeHostIdRef: {current: number},
  isHorizontal: boolean,
  userWantsJsScrollRef: {current: boolean},
  mvcpEnabledRef: {current: boolean},
  handleNativeSlotRebinds: NativeSlotRebindsFn,
  handleNativeContentSize: (totalSize: number, layoutVersion: number) => void,
  imagePrefetcherRef: {current: {reset: () => void} | null},
): (() => void) | undefined {
  if (!nativeHostEligible) {
    if (nativeHostIdRef.current > 0) {
      detachNativeHost(nativeHostIdRef.current);
      nativeHostIdRef.current = -1;
    }
    return undefined;
  }
  const scrollNode = scrollRef.current;
  if (engine == null || scrollNode == null) return undefined;
  const rawTag =
    typeof scrollNode.getScrollableNode === 'function'
      ? scrollNode.getScrollableNode()
      : findNodeHandle(scrollNode);
  const scrollTag =
    typeof rawTag === 'number' && rawTag > 0 ? rawTag : (findNodeHandle(scrollNode) ?? -1);
  if (scrollTag <= 0) return undefined;

  const hostId = attachNativeHost(
    engine.getEngineId(),
    scrollTag,
    -1,
    isHorizontal,
    userWantsJsScrollRef.current,
    handleNativeSlotRebinds,
    handleNativeContentSize,
  );
  nativeHostIdRef.current = hostId;
  if (hostId > 0) {
    setNativeHostMvcpEnabled(hostId, mvcpEnabledRef.current);
  }
  return () => {
    const current = nativeHostIdRef.current;
    nativeHostIdRef.current = -1;
    if (current > 0) detachNativeHost(current);
    imagePrefetcherRef.current?.reset();
  };
}

function NitroListInner<T>(props: NitroListProps<T>, ref: React.Ref<NitroListHandle>) {
  const commitBindings: Array<() => void> = [];
  const stableCallbacks: StableCallbackBindings = [];
  useInsertionEffect(() => {
    publishStableCallbacks(stableCallbacks);
    for (const publish of commitBindings) publish();
  });
  if (NITRO_LIST_PERF_COMPILED) NitroListPerfMonitor.recordOrchestratorRender();
  const {
    data,
    dataSource,
    renderItem,
    estimatedItemSize,
    keyExtractor: propKeyExtractor,
    getItemType,
    getFixedItemSize,
    autoFixedItemSizes,
    itemsAreEqual,
    dataVersion,
    dataKey,
    horizontal,
    numColumns,
    overrideItemLayout,
    columnWrapperStyle,
    snapToIndices,
    adaptiveRenderMode,
    drawDistance = 250,
    style,
    renderScrollComponent,
    stickyHeaderIndices,
    stickyHeaderConfig,
    onChangeStickyIndex,
    onScroll: userOnScroll,
    onScrollWorklet,
    scrollOffsetSharedValue,
    onScrollBeginDrag,
    onScrollEndDrag,
    onMomentumScrollBegin,
    onMomentumScrollEnd,
    onLoad,
    onFirstVisibleItemChanged,
    onItemSizeChanged,
    onEndReached,
    onEndReachedThreshold,
    onStartReached,
    onStartReachedThreshold,
    maintainVisibleContentPosition,
    experimentalUiThreadScroll,
    initialScrollIndex,
    initialScrollOffset,
    initialScrollAtEnd,
    alignItemsAtEnd = false,
    maintainScrollAtEnd,
    anchoredEndSpace,
    ListHeaderComponent,
    ListFooterComponent,
    ListEmptyComponent,
    ItemSeparatorComponent,
    viewabilityConfig,
    onViewableItemsChanged,
    alwaysRender,
    contentContainerStyle,
    recycleItems,
    prepareItem,
    getImageUris,
    imagePrefetchConfig,
    nativeTemplate,
    clipItemsToBounds,
    experimentalEagerMount,
    hideItemsUntilMeasured,
    preventBlanking,
  } = props;

  const resolvedHideItemsUntilMeasured = hideItemsUntilMeasured === true;
  const resolvedPreventBlankingMaxHoldMs =
    preventBlanking === true
      ? 32
      : preventBlanking != null && typeof preventBlanking === 'object'
        ? Math.max(0, Math.min(250, Number.isFinite(preventBlanking.maxHoldMs) ? preventBlanking.maxHoldMs! : 32))
        : 0;
  const preventBlankingMaxHoldMsRef = useRef(resolvedPreventBlankingMaxHoldMs);
  commitBindings.push(() => {
    preventBlankingMaxHoldMsRef.current = resolvedPreventBlankingMaxHoldMs;
  });

  const nativeHostEligible =
    isNativeHostSupported() &&
    recycleItems === true &&
    experimentalUiThreadScroll !== true &&
    alwaysRender == null &&
    anchoredEndSpace == null &&
    !NitroListDevFlags.experimentalContiguousFlow &&
    !NitroListDevFlags.experimentalSlotPublication &&
    !NitroListDevFlags.experimentalSlot01 &&
    !NitroListDevFlags.experimentalSlot02 &&
    !NitroListDevFlags.experimentalSlot03;
  const nativeHostEligibleRef = useRef(nativeHostEligible);
  const nativeTemplateActive =
    nativeHostEligible &&
    nativeTemplate != null &&
    nativeTemplate.enabled !== false &&
    isNativeTemplateSupported();
  const nativeTemplateActiveRef = useRef(nativeTemplateActive);
  commitBindings.push(() => {
    nativeHostEligibleRef.current = nativeHostEligible;
    nativeTemplateActiveRef.current = nativeTemplateActive;
  });

  const resolvedRenderScrollComponent =
    renderScrollComponent ??
    (experimentalUiThreadScroll === true
      ? loadUiThread().defaultAnimatedRenderScrollComponent
      : defaultRenderScrollComponent);

  const [dataSourceState, setDataSourceState] = useState<{
    source: NitroListDataSource<T> | null;
    revision: number;
    length: number;
    view: ReadonlyArray<T>;
  }>(() => {
    if (dataSource != null) {
      const len = Math.max(0, Math.trunc(dataSource.getLength()));
      const rev = dataSource.getRevision();
      return {
        source: dataSource,
        revision: rev,
        length: len,
        view: createDataSourceArrayView(dataSource, len, rev),
      };
    }
    return {source: null, revision: -1, length: 0, view: EMPTY as ReadonlyArray<T>};
  });
  if (IS_DEV && data != null && dataSource != null) {
    warnDevOnce(
      'data-and-dataSource-both',
      'Both `data` and `dataSource` were passed to NitroList. Pass only one; `dataSource` takes precedence.',
    );
  }
  const dataSourceLiveRef = useRef<{
    source: NitroListDataSource<T> | null;
    revision: number;
    length: number;
    view: ReadonlyArray<T>;
  }>(dataSourceState);
  let resolvedDataSourceView = dataSourceState.view;
  if (dataSource != null) {
    if (dataSourceLiveRef.current.source !== dataSource) {
      const len = Math.max(0, Math.trunc(dataSource.getLength()));
      const rev = dataSource.getRevision();
      resolvedDataSourceView = createDataSourceArrayView(dataSource, len, rev);
      dataSourceLiveRef.current = {source: dataSource, revision: rev, length: len, view: resolvedDataSourceView};
    } else {
      resolvedDataSourceView = dataSourceLiveRef.current.view;
    }
  } else if (dataSourceLiveRef.current.source != null) {
    dataSourceLiveRef.current = {source: null, revision: -1, length: 0, view: EMPTY as ReadonlyArray<T>};
  }
  const dataSourceKeyExtractor = useMemo(
    () =>
      dataSource != null
        ? (_item: T, index: number): string => dataSource.getKey(index)
        : undefined,
    [dataSource],
  );
  const keyExtractor = dataSourceKeyExtractor ?? propKeyExtractor;

  const items = (dataSource != null ? resolvedDataSourceView : data ?? EMPTY) as ReadonlyArray<T>;
  const itemCount = items.length;
  const sparseLayoutActive =
    dataSource != null || (itemCount >= SPARSE_LAYOUT_MIN_ITEMS && overrideItemLayout == null);
  const sparseLayoutActiveRef = useRef(sparseLayoutActive);
  commitBindings.push(() => {
    sparseLayoutActiveRef.current = sparseLayoutActive;
  });
  const sparseFixedResolvedRef = useRef<Set<number>>(new Set());
  const mutationOpsCacheRef = useRef<Map<number, Int32Array<ArrayBuffer>>>(new Map());
  const dataSourceCommittedRevRef = useRef<{source: NitroListDataSource<T> | null; revision: number}>({
    source: null,
    revision: Number.NaN,
  });
  const renderItemChurnRef = useRef<RenderItemChurn>({last: undefined, streak: 0});
  if (IS_DEV) commitBindings.push(() => noteRenderItemIdentity(renderItemChurnRef.current, renderItem));
  if (IS_DEV) commitBindings.push(() => {
    cellBridgeRef.current.recycleItemsUnset = recycleItems === undefined;
  });
  const {width: windowWidth, height: windowHeight, fontScale} = useWindowDimensions();
  const windowDimsRef = useRef({width: windowWidth, height: windowHeight});
  commitBindings.push(() => {
    windowDimsRef.current = {width: windowWidth, height: windowHeight};
  });
  const hasKeyExtractor = keyExtractor != null;
  const hasItemType = getItemType != null;
  const hasFixedItemSize = getFixedItemSize != null;
  const hasItemLayoutOverride = overrideItemLayout != null;
  const hasSeparator = ItemSeparatorComponent != null;
  const effectiveCellDataVersion =
    dataKey !== undefined ? `${String(dataKey)}\0${String(dataVersion ?? '')}` : dataVersion;
  const analyzedCommitRef = useRef({items, dataVersion, dataKey});
  const dataAnalysis = useMemo(
    () =>
      analyzeData(
        analyzedCommitRef.current.items,
        items,
        !Object.is(analyzedCommitRef.current.dataVersion, dataVersion) ||
          !Object.is(analyzedCommitRef.current.dataKey, dataKey),
        keyExtractor,
      ),
    [items, dataVersion, dataKey, hasKeyExtractor],
  );
  commitBindings.push(() => {
    analyzedCommitRef.current = {items, dataVersion, dataKey};
  });
  const storeRef = useRef<ListStore | null>(null);
  if (storeRef.current == null) {
    storeRef.current = new ListStore({
      range: {start: 0, end: -1, layoutVersion: 0},
      prewarmRange: null,
      reserveRange: null,
      stickyIndex: -1,
      stickyPush: null,
      containerSize: Math.max(0, itemCount * estimatedItemSize),
      autoFixedTypes: null,
      renderMode: 'normal',
      alignPad: 0,
      endSpace: 0,
      mvcpAdjust: 0,
      dataItems: null,
      mountSeq: 0,
    });
  }
  const store = storeRef.current;
  const mountGateRef = useRef<MountGate | null>(null);
  if (mountGateRef.current == null) mountGateRef.current = new MountGate(store);
  const mountObservationRef = useRef(-1);
  const pendingCorrectionsRef = useRef<PendingScrollCorrection[]>([]);
  const stickyIndicesKey = stickyHeaderIndices != null ? stickyHeaderIndices.join(',') : '';
  const stickyIndices = useMemo<readonly number[]>(() => {
    const latest = stickyHeaderIndices;
    return latest != null && latest.length > 0 ? latest.slice() : NO_STICKY;
  }, [stickyIndicesKey]);
  const stickyOffset = stickyHeaderConfig?.offset ?? 0;
  const hideRelatedCell = stickyHeaderConfig?.hideRelatedCell ?? false;
  const stickySize = stickyHeaderConfig?.size;

  const isHorizontal = horizontal === true;
  const isHorizontalRef = useRef(isHorizontal);
  commitBindings.push(() => {
    isHorizontalRef.current = isHorizontal;
  });
  const {start: paddingStart, end: paddingEnd} = useMemo(
    () => extractAxisPadding(contentContainerStyle, isHorizontal),
    [contentContainerStyle, isHorizontal],
  );
  const crossPadding = useMemo(
    () => extractAxisPadding(contentContainerStyle, !isHorizontal),
    [contentContainerStyle, isHorizontal],
  );

  const requestedColumns = Math.max(1, Math.trunc(numColumns ?? 1));
  const resolvedColumns = isHorizontal ? 1 : requestedColumns;
  useEffect(() => {
    if (isHorizontal && requestedColumns > 1) {
      warnDevOnce(
        'columns-with-horizontal',
        'numColumns is ignored with horizontal — the grid lays out rows along the y axis only.',
      );
    }
  }, [isHorizontal, requestedColumns]);
  const mainAxisGap = resolvedColumns > 1 ? (columnWrapperStyle?.rowGap ?? 0) : 0;
  const crossAxisGap = resolvedColumns > 1 ? (columnWrapperStyle?.columnGap ?? 0) : 0;
  const measurementCacheDomain = useMemo(() => ({}), [
    hasItemType, hasSeparator, dataVersion, fontScale,
    isHorizontal, resolvedColumns, mainAxisGap, crossAxisGap, hasItemLayoutOverride,
  ]);
  const cacheEnabled = !hasItemLayoutOverride;
  const measurementRevision = useMemo(createMeasurementRevision, [
    measurementCacheDomain, hasFixedItemSize, hasKeyExtractor,
    crossPadding.start, crossPadding.end,
  ]);
  const [, setMeasurementGeometry] = useState(0);
  const measurementGeometry = measurementRevision.geometry;
  const columnsRef = useRef(resolvedColumns);
  commitBindings.push(() => {
    columnsRef.current = resolvedColumns;
  });
  const columnLayoutCacheRef = useRef<{
    items: ReadonlyArray<T>;
    resolvedColumns: number;
    hasItemLayoutOverride: boolean;
    layout: {spans: Uint16Array; colOf: Uint16Array; rowStarts: Int32Array};
  } | null>(null);
  const columnLayout = useMemo(() => {
    if (resolvedColumns <= 1 || itemCount === 0) return null;
    if (sparseLayoutActive && !hasItemLayoutOverride) return null;
    const cached = columnLayoutCacheRef.current;
    const reusable =
      NitroListDevFlags.dataAppendFastPath &&
      cached != null &&
      !dataAnalysis.versionChanged &&
      cached.resolvedColumns === resolvedColumns &&
      cached.hasItemLayoutOverride === hasItemLayoutOverride
        ? cached
        : null;
    const from = reusable != null ? Math.min(reusable.items === items ? itemCount : dataAnalysis.firstChanged, itemCount) : 0;
    const spans = nativeUint16Array(itemCount);
    const colOf = new Uint16Array(itemCount);
    const rowStarts = new Int32Array(itemCount);
    const layoutProbe = {span: 1};
    let used = 0;
    let rowStartIdx = 0;
    if (reusable != null && from > 0) {
      spans.set(reusable.layout.spans.subarray(0, from));
      colOf.set(reusable.layout.colOf.subarray(0, from));
      rowStarts.set(reusable.layout.rowStarts.subarray(0, from));
      used = colOf[from - 1] + spans[from - 1];
      if (used >= resolvedColumns) used = 0;
      rowStartIdx = rowStarts[from - 1];
    }
    if (NITRO_LIST_PERF_COMPILED && overrideItemLayout != null) {
      NitroListPerfMonitor.recordUserCallbacks(itemCount - from);
    }
    for (let i = from; i < itemCount; i++) {
      let span = 1;
      if (overrideItemLayout != null) {
        layoutProbe.span = 1;
        overrideItemLayout(layoutProbe, items[i], i);
        span = Math.max(1, Math.min(resolvedColumns, Math.trunc(layoutProbe.span || 1)));
      }
      if (used > 0 && used + span > resolvedColumns) used = 0;
      if (used === 0) rowStartIdx = i;
      colOf[i] = used;
      spans[i] = span;
      rowStarts[i] = rowStartIdx;
      used += span;
      if (used >= resolvedColumns) used = 0;
    }
    const layout = {spans, colOf, rowStarts, changedFrom: from};
    return layout;
  }, [resolvedColumns, itemCount, items, hasItemLayoutOverride, dataAnalysis]);
  commitBindings.push(() => {
    columnLayoutCacheRef.current = columnLayout == null ? null : {items, resolvedColumns, hasItemLayoutOverride, layout: columnLayout};
  });

  const [headerSize, setHeaderSize] = useState(0);
  const [footerSize, setFooterSize] = useState(0);
  const alignPadRef = useRef(0);
  const endSpaceRef = useRef(0);
  const anchoredEndSpaceRef = useRef(anchoredEndSpace);
  commitBindings.push(() => {
    anchoredEndSpaceRef.current = anchoredEndSpace;
  });
  const anchoredReadyRef = useRef<{anchorIndex: number; fired: boolean}>({
    anchorIndex: -1,
    fired: false,
  });
  const updateEndSpaceRef = useRef<() => void>(() => {});

  const effectivePaddingStartRef = useRef(paddingStart + headerSize);
  commitBindings.push(() => {
    effectivePaddingStartRef.current = paddingStart + headerSize + alignPadRef.current;
  });

  const resolveInitialTarget = () => {
    if (initialScrollAtEnd === true) {
      return {
        offset: paddingStart + itemCount * estimatedItemSize,
        index: itemCount > 0 ? itemCount - 1 : null,
        settled: false,
        endAligned: true,
      };
    }
    if (initialScrollOffset != null && initialScrollOffset > 0) {
      return {
        offset: initialScrollOffset,
        index: null,
        settled: false,
        endAligned: false,
      };
    }
    if (initialScrollIndex != null && initialScrollIndex > 0) {
      return {
        offset: paddingStart + initialScrollIndex * estimatedItemSize,
        index: initialScrollIndex,
        settled: false,
        endAligned: false,
      };
    }
    return {offset: 0, index: null, settled: true, endAligned: false};
  };
  const initialTargetRef = useRef<{
    offset: number;
    index: number | null;
    settled: boolean;
    endAligned: boolean;
  } | null>(null);
  if (initialTargetRef.current === null) {
    initialTargetRef.current = resolveInitialTarget();
  }
  const [initialRevealPending, setInitialRevealPending] = useState(
    () => initialTargetRef.current?.settled === false,
  );

  const capInitialDrawRef = useRef<boolean | null>(null);
  if (capInitialDrawRef.current === null) {
    capInitialDrawRef.current = initialTargetRef.current?.settled === true;
  }
  const [drawDistanceExpanded, setDrawDistanceExpanded] = useState(false);
  const [initialOverscanLimit, setInitialOverscanLimit] = useState(0);
  const initialOverscanRef = useRef<{
    admission: InitialOverscanAdmission; items: ReadonlyArray<T>; dataVersion: unknown;
    revision: typeof measurementRevision; geometry: number; renderer: typeof renderItem;
  } | null>(null);
  commitBindings.push(() => {
    const pending = initialOverscanRef.current;
    if (pending != null && (pending.items !== items || !Object.is(pending.dataVersion, dataVersion) ||
        pending.revision !== measurementRevision || pending.geometry !== measurementGeometry || pending.renderer !== renderItem)) {
      pending.admission.stop('identity-changed', false);
    }
  });
  const stopInitialOverscanOnUnmount = useStableCallback(stableCallbacks, () => {
    initialOverscanRef.current?.admission.stop('unmount', false);
  });
  useEffect(() => stopInitialOverscanOnUnmount, [stopInitialOverscanOnUnmount]);
  const [initialSampleConsumed, setInitialSampleConsumed] = useState(false);
  const initialSampleConsumedRef = useRef(false);
  const earlyMountDispatch = NitroListDevFlags.experimentalEarlyMountDispatch;
  useLayoutEffect(() => (earlyMountDispatch ? holdNativeEagerMount() : undefined), [earlyMountDispatch]);
  const eagerMount = experimentalEagerMount === true || NitroListDevFlags.experimentalEagerMount;
  useEffect(
    () => (eagerMount && drawDistanceExpanded ? holdNativeEagerMountAfterFrame() : undefined),
    [eagerMount, drawDistanceExpanded],
  );
  const effectiveDrawDistance =
    drawDistanceExpanded || !capInitialDrawRef.current
      ? drawDistance
      : nativeHostEligible
        ? 0
        : Math.min(INITIAL_DRAW_DISTANCE_DP, drawDistance);
  const effectiveDrawDistanceRef = useRef(effectiveDrawDistance);
  commitBindings.push(() => {
    effectiveDrawDistanceRef.current = effectiveDrawDistance;
  });

  const scrollRef = useRef<ScrollView>(null);
  const hybridRef = useRef<NitroListEngine | null>(null);
  const engineRef = useRef<NitroListEngine | null>(null);

  const stickyOverlaySizeRef = useRef(stickySize ?? 0);
  const lastJsStickyTyRef = useRef<number | null>(null);
  const lastJsStickyIndexRef = useRef<number | null>(null);
  const stickyResultRef = useRef<StickyComputeResult>({index: -1, translateY: 0, height: 0});
  const lastStickyPushRef = useRef<StickyPush | null>(null);
  const nativeSticky =
    !nativeHostEligible &&
    Platform.OS === 'android' && stickyIndices.length > 0 && experimentalUiThreadScroll !== true;
  const nativeStickyRef = useRef(nativeSticky);
  commitBindings.push(() => {
    nativeStickyRef.current = nativeSticky;
  });
  const stickyScrollValueRef = useRef<Animated.Value | null>(null);
  const stickyEventAttachedRef = useRef(false);
  if (nativeSticky && stickyScrollValueRef.current == null) stickyScrollValueRef.current = new Animated.Value(0);

  const layoutCacheCtxRef = useRef<LayoutCacheCtx | null>(null);
  if (layoutCacheCtxRef.current == null) {
    layoutCacheCtxRef.current = {engineRef: hybridRef,
      liveRangeRef: {current: {start: 0, end: -1}}, estimatedItemSize, itemCount};
  }
  const layoutCacheApiRef = useRef<LayoutCacheApi | null>(null);
  if (layoutCacheApiRef.current == null) {
    layoutCacheApiRef.current = createLayoutCache(layoutCacheCtxRef.current);
  }
  const layout = layoutCacheApiRef.current;
  const invalidateLayoutCache = layout.invalidate;
  const readItemOffset = layout.readItemOffset;
  const readItemSize = layout.readItemSize;
  const stickyLayoutReaderRef = useRef<{
    getItemOffset: (index: number) => number;
    getItemSize: (index: number) => number;
  } | null>(null);
  stickyLayoutReaderRef.current ??= {getItemOffset: readItemOffset, getItemSize: readItemSize};
  const stickyLayoutReader = stickyLayoutReaderRef.current;
  const ensureLayout = layout.ensureLayout;
  const readTotalSize = layout.readTotalSize;
  const writeSlabToCache = layout.writeSlab;
  const fillSlab = layout.fillSlab;


  const mvcpConfigObject =
    typeof maintainVisibleContentPosition === 'object' && maintainVisibleContentPosition != null
      ? maintainVisibleContentPosition
      : null;
  const mvcpSizeEnabled =
    maintainVisibleContentPosition === false
      ? false
      : mvcpConfigObject != null
        ? (mvcpConfigObject.size ?? true)
        : true;
  const mvcpDataEnabled =
    maintainVisibleContentPosition === true
      ? true
      : mvcpConfigObject != null
        ? (mvcpConfigObject.data ?? false)
        : false;
  const mvcpEnabled = mvcpSizeEnabled || mvcpDataEnabled;
  const mvcpAnchor: 'start' | 'end' = mvcpConfigObject?.anchor ?? 'start';
  const mvcpResolvedRef = useRef<{size: boolean; data: boolean; anchor: 'start' | 'end'}>({
    size: mvcpSizeEnabled,
    data: mvcpDataEnabled,
    anchor: mvcpAnchor,
  });
  commitBindings.push(() => {
    mvcpResolvedRef.current = {size: mvcpSizeEnabled, data: mvcpDataEnabled, anchor: mvcpAnchor};
  });
  const mvcpShouldRestoreRef = useRef<((item: T, index: number) => boolean) | null>(null);
  commitBindings.push(() => {
    mvcpShouldRestoreRef.current = mvcpConfigObject?.shouldRestorePosition ?? null;
  });
  const mvcpStateRef = useRef<{
    enabled: boolean;
    anchor: {index: number; key: string | null; offset: number} | null;
  }>({enabled: false, anchor: null});
  commitBindings.push(() => {
    mvcpStateRef.current.enabled = mvcpEnabled;
  });
  commitBindings.push(() => {
    if (!mvcpEnabled) mvcpStateRef.current.anchor = null;
  });
  const applyMvcpCorrectionRef = useRef<(diff: number, allowFromStart?: boolean) => void>(() => {});
  const deferEdgeCheckRef = useRef(false);
  const inDataLayoutEffectRef = useRef(false);
  const latestRangeRef = useRef<{start: number; end: number}>({start: 0, end: -1});

  commitBindings.push(() => {
    Object.assign(layoutCacheCtxRef.current!, {
      engineRef: hybridRef,
      liveRangeRef: latestRangeRef,
      estimatedItemSize,
      itemCount,
    } satisfies LayoutCacheCtx);
  });

  const isPrewarmingRangeRef = useRef(false);
  const scrollActivityRef = useRef<{
    dragging: boolean;
    momentum: boolean;
    programmaticAnimated: boolean;
    pendingAdjust: number;
  }>({dragging: false, momentum: false, programmaticAnimated: false, pendingAdjust: 0});
  const programmaticAnimatedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const programmaticAnimatedScrollSeenRef = useRef(false);
  const animatedScrollResolverRef = useRef<(() => void) | null>(null);
  const resolveAnimatedScrollCommand = useStableCallback(stableCallbacks, () => {
    const resolver = animatedScrollResolverRef.current;
    if (resolver != null) {
      animatedScrollResolverRef.current = null;
      resolver();
    }
  });
  const endProgrammaticAnimatedScroll = useStableCallback(stableCallbacks, () => {
    if (programmaticAnimatedTimerRef.current != null) {
      clearTimeout(programmaticAnimatedTimerRef.current);
      programmaticAnimatedTimerRef.current = null;
    }
    scrollActivityRef.current.programmaticAnimated = false;
    resolveAnimatedScrollCommand();
  });
  useEffect(() => endProgrammaticAnimatedScroll, [endProgrammaticAnimatedScroll]);
  const scrollVelocityRef = useRef<{offset: number; time: number; velocity: number}>({
    offset: 0,
    time: 0,
    velocity: 0,
  });
  const velocityRingRef = useRef(createVelocityRing());
  const adaptiveEnabledRef = useRef(adaptiveRenderMode === true);
  commitBindings.push(() => {
    adaptiveEnabledRef.current = adaptiveRenderMode === true;
  });
  const adaptiveStateRef = useRef<{
    mode: NitroListRenderMode;
    timer: ReturnType<typeof setTimeout> | null;
  }>({mode: 'normal', timer: null});
  const noteVelocityForAdaptive = useStableCallback(stableCallbacks, (velocityDpS: number) => {
    if (!adaptiveEnabledRef.current) return;
    const speed = Math.abs(velocityDpS);
    const state = adaptiveStateRef.current;
    if (speed >= ADAPTIVE_ENTER_DP_S) {
      if (state.timer != null) {
        clearTimeout(state.timer);
        state.timer = null;
      }
      if (state.mode !== 'fast') {
        state.mode = 'fast';
        store.set('renderMode', 'fast');
      }
    } else if (speed <= ADAPTIVE_EXIT_DP_S && state.mode === 'fast' && state.timer == null) {
      state.timer = setTimeout(() => {
        state.timer = null;
        state.mode = 'normal';
        store.set('renderMode', 'normal');
      }, ADAPTIVE_EXIT_DELAY_MS);
    }
  });
  const clearAdaptiveTimer = useStableCallback(stableCallbacks, () => {
    if (adaptiveStateRef.current.timer != null) {
      clearTimeout(adaptiveStateRef.current.timer);
    }
  });
  useEffect(() => clearAdaptiveTimer, [clearAdaptiveTimer]);
  const suppressEdgeRearmRef = useRef(false);
  const prewarmFlingDestinationRef = useRef<() => void>(() => {});
  const recordFlingOutcomeRef = useRef<(finalAbsoluteY: number) => void>(() => {});
  const flingAdmissionRef = useRef<FlingAdmission | null>(null);
  const idleReserveRef = useRef<{
    timer: ReturnType<typeof setTimeout> | null;
    attempts: number;
    admission: {cancelAck: (() => void) | null} | null;
  }>({
    timer: null,
    attempts: 0,
    admission: null,
  });
  const scheduleIdleReserveRef = useRef<() => void>(() => {});
  const resourcePreparationRef = useRef<ResourcePreparationQueue<T> | null>(null);
  const prewarmAdmissionRef = useRef<{
    target: AdmissionRange;
    focus: AdmissionRange;
    admitted: AdmissionRange | null;
    direction: 1 | -1;
    version: number;
    rafId: number | null;
    waiters: Array<() => void>;
  } | null>(null);
  const prewarmFocusRef = useRef<{focus: AdmissionRange; direction: 1 | -1; targetIndex?: number} | null>(null);
  const reconcilePrewarmSlotsSyncRef = useRef<(targetIndex: number) => void>(() => {});
  const nativeMeasureWaitersRef = useRef<Array<() => void>>([]);
  const cancelPrewarmAdmission = useStableCallback(stableCallbacks, () => {
    const admission = prewarmAdmissionRef.current;
    if (admission == null) return;
    if (admission.rafId != null) cancelAnimationFrame(admission.rafId);
    admission.rafId = null;
    prewarmAdmissionRef.current = null;
    flushWaiters(admission.waiters);
  });
  const cancelFlingPrewarm = useStableCallback(stableCallbacks, () => {
    initialOverscanRef.current?.admission.stop('activity');
    resourcePreparationRef.current?.clear();
    cancelPrewarmAdmission();
    const admission = flingAdmissionRef.current;
    if (admission != null) {
      if (admission.rafId != null) cancelAnimationFrame(admission.rafId);
      admission.cancelAck?.();
      flingAdmissionRef.current = null;
    }
    const reserve = idleReserveRef.current.admission;
    if (reserve != null) {
      idleReserveRef.current.admission = null;
      reserve.cancelAck?.();
      store.set('reserveRange', null);
    }
  });
  useEffect(() => cancelFlingPrewarm, [cancelFlingPrewarm]);
  useEffect(() => {
    if (prepareItem != null) scheduleIdleReserveRef.current();
    return () => { resourcePreparationRef.current?.clear(); };
  }, [items, dataVersion, prepareItem]);

  const pendingSizesRef = useRef<{
    buffer: Float64Array<ArrayBuffer>;
    count: number;
    rafId: number | null;
  }>(null as unknown as {buffer: Float64Array<ArrayBuffer>; count: number; rafId: number | null});
  pendingSizesRef.current ??= {buffer: nativeFloat64Array(32 * 2), count: 0, rafId: null};
  const cellBridgeRef = useRef<CellBridge>({
    awaitingLayout: 0,
    followIndex: -1,
    freeCells: Number.POSITIVE_INFINITY,
    createdCells: 0,
    recycleItemsUnset: false,
    cells: new Set(),
    onLayoutSettled: () => {},
    onAutoFixedMismatch: () => {},
  });
  const layoutSettleWaitersRef = useRef<Array<() => void>>([]);
  const commitWaitersRef = useRef<Array<() => void>>([]);
  const notifyLayoutSettled = useStableCallback(stableCallbacks, () => {
    flushWaiters(layoutSettleWaitersRef.current);
  });
  const isListHidden = useStableCallback(stableCallbacks, (): boolean => {
    const vp = viewportSizeRef.current;
    return vp.width <= 0 || vp.height <= 0;
  });
  const handleRemeasureHiddenCells = useStableCallback(stableCallbacks, (): void => {
    remeasureHiddenCells(cellBridgeRef.current, enqueueItemSize);
  });
  commitBindings.push(() => {
    cellBridgeRef.current.onLayoutSettled = notifyLayoutSettled;
    cellBridgeRef.current.isListHidden = isListHidden;
  });

  const measurementCtxRef = useRef<{
    items: ReadonlyArray<T>;
    getItemType?: (item: T, index: number) => ItemTypeKey;
    itemsAreEqual?: (prev: T, next: T, index: number) => boolean;
    estimatedItemSize: number;
  }>({items, getItemType, itemsAreEqual, estimatedItemSize});
  commitBindings.push(() => {
    measurementCtxRef.current = {items, getItemType, itemsAreEqual, estimatedItemSize};
  });
  const estimateDriftStatsRef = useRef<Map<string, EstimateDriftStats> | null>(null);
  const onItemSizeChangedRef = useRef(onItemSizeChanged);
  commitBindings.push(() => {
    onItemSizeChangedRef.current = onItemSizeChanged;
  });

  const refillLayoutCacheRef = useRef<() => void>(() => {});

  const measurementApiCtxRef = useRef<MeasurementCtx<T> | null>(null);
  if (measurementApiCtxRef.current == null) {
    measurementApiCtxRef.current = {} as MeasurementCtx<T>;
  }
  const measurementApiRef = useRef<MeasurementApi | null>(null);
  if (measurementApiRef.current == null) {
    measurementApiRef.current = createMeasurement(measurementApiCtxRef.current);
  }
  const measurement = measurementApiRef.current;
  const flushPendingItemSizes = measurement.flush;
  const enqueueItemSize = measurement.enqueue;
  useEffect(() => measurement.cancelPending, [measurement]);
  const rearmMountedCells = useStableCallback(
    stableCallbacks,
    (from: number) => {
      const ctx = measurementCtxRef.current;
      const revision = measurementApiCtxRef.current!.revision;
      for (const record of cellBridgeRef.current.cells) {
        const identity = record.identity;
        if (identity == null || identity.index < from || record.raw < 0) continue;
        if (
          record.measures &&
          isCurrentMeasurement(
            identity,
            ctx.items,
            revision,
            ctx.itemsAreEqual as ((prev: unknown, next: unknown, index: number) => boolean) | undefined,
          )
        ) {
          resupplyCellSize(record, enqueueItemSize);
        } else {
          record.rearm = true;
        }
      }
    },
  );


  const autoFixedEnabled = autoFixedItemSizes === true && getItemType != null && cacheEnabled;
  const autoFixedEnabledRef = useRef(autoFixedEnabled);
  commitBindings.push(() => {
    autoFixedEnabledRef.current = autoFixedEnabled;
  });
  const autoFixedTypesRef = useRef<ReadonlyMap<ItemTypeKey, number>>(new Map());
  const resolveFixedSize = useStableCallback(
    stableCallbacks,
    (item: T, index: number, type: ItemTypeKey | undefined): number | undefined => {
      const explicit = getFixedItemSize?.(item, index, type);
      if (explicit != null) return explicit + mainAxisGap;
      if (type === undefined) return undefined;
      return autoFixedTypesRef.current.get(type);
    },
  );
  const lastFixedPushRef = useRef<{
    items: ReadonlyArray<T>;
    hasFixedItemSize: boolean;
    hasItemType: boolean;
    autoFixed: ReadonlyMap<ItemTypeKey, number>;
    mainAxisGap: number;
  } | null>(null);
  const pushFixedItemSizes = useStableCallback(stableCallbacks, (full: boolean = false) => {
    if (itemCount === 0 || hybridRef.current == null) return;
    const autoFixed = autoFixedTypesRef.current;
    if (getFixedItemSize == null && autoFixed.size === 0) {
      lastFixedPushRef.current = null;
      return;
    }
    if (sparseLayoutActiveRef.current) {
      const range = latestRangeRef.current;
      const start = range.end >= range.start ? range.start : 0;
      const end = range.end >= range.start ? range.end : Math.min(itemCount - 1, 31);
      if (full) sparseFixedResolvedRef.current.clear();
      materializeSparseWindowRef.current(start, end);
      return;
    }
    const last = lastFixedPushRef.current;
    const from =
      !full &&
      NitroListDevFlags.dataAppendFastPath &&
      last != null &&
      last.hasFixedItemSize === hasFixedItemSize &&
      last.hasItemType === hasItemType &&
      last.mainAxisGap === mainAxisGap &&
      last.autoFixed === autoFixed
        ? firstDifferingIndex(last.items, items)
        : 0;
    for (let i = from; i < itemCount; i++) {
      const item = items[i];
      const size = resolveFixedSize(item, i, getItemType?.(item, i));
      if (size != null && Number.isFinite(size) && size >= 0) {
        enqueueItemSize(i, size);
      }
    }
    if (NITRO_LIST_PERF_COMPILED) {
      NitroListPerfMonitor.recordUserCallbacks(
        (itemCount - from) * ((getItemType != null ? 1 : 0) + (getFixedItemSize != null ? 1 : 0)),
      );
    }
    lastFixedPushRef.current = {items, hasFixedItemSize, hasItemType, autoFixed, mainAxisGap};
    flushPendingItemSizes();
  });
  const pushFixedItemSizesRef = useRef(pushFixedItemSizes);
  commitBindings.push(() => {
    pushFixedItemSizesRef.current = pushFixedItemSizes;
    if (lastFixedPushRef.current != null && lastFixedPushRef.current.items !== items) {
      lastFixedPushRef.current = null;
    }
  });
  const commitAutoFixedTypes = useStableCallback(
    stableCallbacks,
    (next: Map<ItemTypeKey, number>, pushSizes: boolean) => {
      autoFixedTypesRef.current = next;
      store.set('autoFixedTypes', next.size > 0 ? next : null);
      if (pushSizes) {
        queueMicrotask(() => pushFixedItemSizesRef.current());
      }
    },
  );
  const freezeAutoFixedTypesRef = useRef<
    (candidates: Set<ItemTypeKey>, widthDp: number, fontScale: number) => void
  >(() => {});
  commitBindings.push(() => {
    freezeAutoFixedTypesRef.current = (candidates, widthDp, fontScale) => {
      let next: Map<ItemTypeKey, number> | null = null;
      for (const type of candidates) {
        const size = getCachedFixedSize(measurementCacheKey(type, widthDp, fontScale, measurementCacheDomain));
        if (size == null) continue;
        if (next == null) next = new Map(autoFixedTypesRef.current);
        next.set(type, size);
      }
      if (next != null) commitAutoFixedTypes(next, true);
    };
  });
  const handleAutoFixedMismatch = useStableCallback(
    stableCallbacks,
    (index: number, sizeDp: number, identity?: MeasurementIdentity) => {
      const ctx = measurementCtxRef.current;
      if (
        identity != null &&
        !isCurrentMeasurement(
          identity,
          ctx.items,
          measurementApiCtxRef.current!.revision,
          ctx.itemsAreEqual as ((prev: unknown, next: unknown, index: number) => boolean) | undefined,
        )
      )
        return;
      const item = ctx.items[index];
      if (item !== undefined && ctx.getItemType != null) {
        const type = ctx.getItemType(item, index);
        const widthDp = measurementApiCtxRef.current!.cacheWidth();
        if (widthDp > 0) {
          markMeasurementVariable(
            measurementCacheKey(type, widthDp, PixelRatio.getFontScale(), measurementApiCtxRef.current!.measurementCacheDomain),
            sizeDp,
          );
        }
        if (autoFixedTypesRef.current.has(type)) {
          const next = new Map(autoFixedTypesRef.current);
          next.delete(type);
          commitAutoFixedTypes(next, false);
        }
      }
      enqueueItemSize(index, sizeDp, identity);
    },
  );
  commitBindings.push(() => {
    cellBridgeRef.current.onAutoFixedMismatch = handleAutoFixedMismatch;
  });
  const previousCacheDomainRef = useRef(measurementCacheDomain);
  useEffect(() => {
    if (previousCacheDomainRef.current === measurementCacheDomain && autoFixedEnabled) return;
    previousCacheDomainRef.current = measurementCacheDomain;
    if (autoFixedTypesRef.current.size === 0) return;
    commitAutoFixedTypes(new Map(), false);
    measurement.cancelPending();
    dataChangeCtxRef.current!.commitData(null, true, -1);
    invalidateLayoutCache();
    refillLayoutCacheRef.current();
    rearmMountedCells(0);
  }, [measurementCacheDomain, autoFixedEnabled, commitAutoFixedTypes, measurement, invalidateLayoutCache,
    rearmMountedCells]);


  const readTotalSizeRef = useRef(readTotalSize);
  commitBindings.push(() => {
    readTotalSizeRef.current = readTotalSize;
  });

  const lastScrollOffsetRef = useRef(initialTargetRef.current?.offset ?? 0);
  const scrollDriverKey = experimentalUiThreadScroll === true ? 'ui-driver' : 'js-driver';
  useEffect(() => {
    const value = stickyScrollValueRef.current;
    const node = scrollRef.current as (ScrollView & {getNativeScrollRef?: () => unknown}) | null;
    if (!nativeSticky || value == null || node == null) return;
    const target = node.getNativeScrollRef != null ? node.getNativeScrollRef() : node;
    return attachStickyScrollEvent(target, value, isHorizontal, stickyEventAttachedRef);
  }, [nativeSticky, isHorizontal, scrollDriverKey]);
  const committedScrollDriverKeyRef = useRef(scrollDriverKey);
  commitBindings.push(() => {
    committedScrollDriverKeyRef.current = scrollDriverKey;
  });
  const scrollMountOffset = useMemo<{x: number; y: number} | undefined>(() => {
    const offset =
      committedScrollDriverKeyRef.current !== scrollDriverKey
        ? lastScrollOffsetRef.current
        : (initialTargetRef.current?.offset ?? 0);
    if (offset <= 0) return undefined;
    return isHorizontal ? {x: offset, y: 0} : {x: 0, y: offset};
  }, [isHorizontal, scrollDriverKey]);
  const viewportSizeRef = useRef<{width: number; height: number}>({width: 0, height: 0});
  const mainViewportRef = useRef(0);
  const crossViewportRef = useRef(0);
  const cacheWidth = () => Math.max(0,
    (crossViewportRef.current - crossPadding.start - crossPadding.end) / resolvedColumns - crossAxisGap,
  );

  commitBindings.push(() => {
    Object.assign(measurementApiCtxRef.current!, {
      revision: measurementRevision,
      dataRevisionRef: nativeDataRevisionRef,
      layout,
      consumeSnapshot: (slab, written, commitRange) => rangePipeline.consumeSnapshot(slab, written, commitRange),
      measurementCacheDomain,
      cacheWidth,
      cacheEnabled,
      pendingSizesRef,
      engineRef: hybridRef,
      mvcpStateRef,
      mvcpResolvedRef,
      isPrewarmingRangeRef,
      measurementCtxRef,
      crossViewportRef,
      columnsRef,
      autoFixedEnabledRef,
      autoFixedTypesRef,
      estimateDriftStatsRef,
      freezeAutoFixedTypesRef,
      onItemSizeChangedRef,
      anchoredEndSpaceRef,
      alignPadRef,
      deferEdgeCheckRef,
      updateAlignPadRef,
      updateEndSpaceRef,
      checkEdgeCallbacksRef,
      refillLayoutCacheRef,
      applyMvcpCorrectionRef,
      invalidateLayoutCache,
      readItemOffset,
      readItemSize,
    } satisfies MeasurementCtx<T>);
  });
  const hasFiredOnLoadRef = useRef(false);
  const mountTimestampRef = useRef(Date.now());
  const stickyIndexRef = useRef(-1);

  const endEdgeStateRef = useRef<EdgeLatchState>({
    isReached: false,
    contentSize: 0,
    dataLength: 0,
  });
  const startEdgeStateRef = useRef<EdgeLatchState>({
    isReached: false,
    contentSize: 0,
    dataLength: 0,
  });

  const maintainAtEndRef = useRef<{threshold: number; animated: boolean} | null>(null);
  commitBindings.push(() => {
    cellBridgeRef.current.followIndex =
      maintainScrollAtEnd && anchoredEndSpace == null ? itemCount - 1 : -1;
    maintainAtEndRef.current = maintainScrollAtEnd
      ? {
          threshold:
            typeof maintainScrollAtEnd === 'object' && maintainScrollAtEnd.threshold != null
              ? maintainScrollAtEnd.threshold
              : 0.1,
          animated: typeof maintainScrollAtEnd === 'object' && maintainScrollAtEnd.animated === true,
        }
      : null;
  });
  const stickToEndRef = useRef<{
    wasAtEnd: boolean;
    lastContent: number;
    lastScroll: number;
    lastViewport: number;
    pending: boolean;
    regrow: boolean;
  }>({
    wasAtEnd: false,
    lastContent: 0,
    lastScroll: 0,
    lastViewport: 0,
    pending: false,
    regrow: false,
  });
  const scrollToEndForMaintainRef = useRef<(animated: boolean) => void | Promise<void>>(() => {});
  const updateAlignPadRef = useRef<() => number>(() => 0);
  const cancelPendingStickToEnd = useStableCallback(stableCallbacks, () => {
    const stick = stickToEndRef.current;
    stick.wasAtEnd = false;
    stick.pending = false;
    stick.regrow = false;
  });
  const stickImmediateRef = useRef(false);
  const scheduleStickToEnd = useStableCallback(stableCallbacks, (animated: boolean) => {
    const stick = stickToEndRef.current;
    stick.pending = true;
    const follow = () => {
      const current = stickToEndRef.current;
      const activity = scrollActivityRef.current;
      if (hybridRef.current == null || !current.wasAtEnd || activity.dragging || activity.momentum) {
        current.pending = false;
        current.regrow = false;
        return;
      }
      Promise.resolve(scrollToEndForMaintainRef.current(animated)).then(() => {
        const settled = stickToEndRef.current;
        settled.pending = false;
        if (settled.regrow) {
          settled.regrow = false;
          if (settled.wasAtEnd) {
            scheduleStickToEnd(animated);
          }
        }
      });
    };
    if (stickImmediateRef.current && !animated) follow();
    else requestAnimationFrame(follow);
  });

  const itemCountRef = useRef(itemCount);
  commitBindings.push(() => {
    itemCountRef.current = itemCount;
  });

  const edgeCtxRef = useRef<EdgeCallbacksCtx | null>(null);
  if (edgeCtxRef.current == null) {
    edgeCtxRef.current = {} as EdgeCallbacksCtx;
  }
  commitBindings.push(() => {
    Object.assign(edgeCtxRef.current!, {
      onEndReached,
      onStartReached,
      onEndReachedThreshold,
      onStartReachedThreshold,
      footerSize,
      paddingEnd,
      suppressEdgeRearmRef,
      anchoredEndSpaceRef,
      maintainAtEndRef,
      itemCountRef,
      mainViewportRef,
      effectivePaddingStartRef,
      endSpaceRef,
      lastScrollOffsetRef,
      stickToEndRef,
      scrollActivityRef,
      endEdgeStateRef,
      startEdgeStateRef,
      readTotalSize,
      scheduleStickToEnd,
    } satisfies EdgeCallbacksCtx);
  });
  const checkEdgeCallbacksImplRef = useRef<((scrollOnly?: boolean) => void) | null>(null);
  if (checkEdgeCallbacksImplRef.current == null) {
    checkEdgeCallbacksImplRef.current = createEdgeCallbacks(edgeCtxRef.current);
  }
  const checkEdgeCallbacks = checkEdgeCallbacksImplRef.current;

  const checkEdgeCallbacksRef = useRef(checkEdgeCallbacks);
  const maintainEdgeEnabled = maintainScrollAtEnd != null && maintainScrollAtEnd !== false;
  const maintainEdgeThreshold =
    typeof maintainScrollAtEnd === 'object' && maintainScrollAtEnd.threshold != null
      ? maintainScrollAtEnd.threshold
      : 0.1;
  const hasAnchoredEndSpace = anchoredEndSpace != null;
  useEffect(() => {
    checkEdgeCallbacksRef.current = checkEdgeCallbacks;
    checkEdgeCallbacks();
  }, [
    checkEdgeCallbacks,
    onEndReached,
    onStartReached,
    onEndReachedThreshold,
    onStartReachedThreshold,
    maintainEdgeEnabled,
    maintainEdgeThreshold,
    hasAnchoredEndSpace,
    itemCount,
    footerSize,
    paddingEnd,
  ]);

  const viewableMapRef = useRef<Map<number, NitroListViewToken<T>>>(new Map());
  const pendingMapRef = useRef<Map<number, number>>(new Map());
  const viewabilityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasInteractedRef = useRef(false);
  const evaluateViewabilityRef = useRef<() => void>(() => {});
  const lastViewabilityEvalRef = useRef<{
    offset: number;
    start: number;
    end: number;
    layoutVersion: number;
  }>({offset: Number.NaN, start: -1, end: -2, layoutVersion: -1});
  const typeIdMapRef = useRef<Map<ItemTypeKey, number>>(new Map());
  const itemTypesCtxRef = useRef<ItemTypesCtx<T> | null>(null);
  if (itemTypesCtxRef.current == null) {
    itemTypesCtxRef.current = {} as ItemTypesCtx<T>;
  }
  commitBindings.push(() => {
    Object.assign(itemTypesCtxRef.current!, {
      measurementCacheDomain,
      cacheWidth,
      cacheEnabled,
      items,
      analysis: dataAnalysis,
      itemCount,
      sparseMode: sparseLayoutActive,
      getItemType,
      columnLayout,
      engineRef: hybridRef,
      typeIdMapRef,
      crossViewportRef,
      columnsRef,
      autoFixedEnabledRef,
      autoFixedTypesRef,
      commitAutoFixedTypes,
    } satisfies ItemTypesCtx<T>);
  });
  const itemTypesApiRef = useRef<ItemTypesApi | null>(null);
  if (itemTypesApiRef.current == null) {
    itemTypesApiRef.current = createItemTypes(itemTypesCtxRef.current);
  }
  const itemTypes = itemTypesApiRef.current;

  const seedTypeMeansFromCache = itemTypes.seedTypeMeans;


  const viewabilityScratchRef = useRef<{
    potential: Set<number>;
    pendingKeysSnapshot: number[];
    removed: NitroListViewToken<T>[];
    newlyViewable: NitroListViewToken<T>[];
  }>({
    potential: new Set(),
    pendingKeysSnapshot: [],
    removed: [],
    newlyViewable: [],
  });
  const scrollCommandIdRef = useRef(0);
  const pendingScrollResolversRef = useRef<Map<number, () => void>>(new Map());
  const resolveScrollCommand = useStableCallback(stableCallbacks, (commandId: number) => {
    const resolver = pendingScrollResolversRef.current.get(commandId);
    if (resolver != null) {
      pendingScrollResolversRef.current.delete(commandId);
      resolver();
    }
  });
  const beginScrollCommand = useStableCallback(stableCallbacks, () => {
    const pending = pendingScrollResolversRef.current;
    if (pending.size > 0) {
      const resolvers = Array.from(pending.values());
      pending.clear();
      for (const resolve of resolvers) resolve();
    }
    return ++scrollCommandIdRef.current;
  });
  const trackScrollCommand = useStableCallback(stableCallbacks, (commandId: number) => {
    return new Promise<void>((resolve) => {
      if (commandId !== scrollCommandIdRef.current) {
        resolve();
        return;
      }
      pendingScrollResolversRef.current.set(commandId, resolve);
    });
  });
  const resolvePendingScrollCommands = useStableCallback(stableCallbacks, () => {
    const pending = pendingScrollResolversRef.current;
    const resolvers = Array.from(pending.values());
    pending.clear();
    for (const resolve of resolvers) resolve();
  });
  useEffect(() => resolvePendingScrollCommands, [resolvePendingScrollCommands]);
  const dataJustChangedRef = useRef(false);
  const awaitScrollReadiness = useStableCallback(stableCallbacks, async (commandId: number) => {
    if (!dataJustChangedRef.current) return;
    dataJustChangedRef.current = false;
    const deadline = Date.now() + SCROLL_READINESS_TIMEOUT_MS;
    let stableFrames = 0;
    let lastVersion = lastSeenLayoutVersionRef.current;
    while (stableFrames < SCROLL_READINESS_STABLE_FRAMES && Date.now() < deadline) {
      await waitForNextFrame();
      if (commandId !== scrollCommandIdRef.current || hybridRef.current == null) return;
      const version = lastSeenLayoutVersionRef.current;
      if (version === lastVersion) {
        stableFrames++;
      } else {
        stableFrames = 0;
        lastVersion = version;
      }
    }
  });
  const estimateFreezeDepthRef = useRef(0);
  const acquireEstimateFreeze = useStableCallback(stableCallbacks, () => {
    if (++estimateFreezeDepthRef.current === 1 && hybridRef.current) {
      hybridRef.current.setEstimatesFrozen(true);
      if (NITRO_LIST_PERF_COMPILED) NitroListPerfMonitor.recordJsiCall();
    }
  });
  const isEngineAttached = useStableCallback(stableCallbacks, () => hybridRef.current != null);
  const countUnmeasured = useStableCallback(stableCallbacks, (from: number, to: number) => {
    const hybrid = hybridRef.current;
    if (hybrid == null) return to - from;
    if (NITRO_LIST_PERF_COMPILED) NitroListPerfMonitor.recordJsiCall();
    return hybrid.countUnmeasured(from, to);
  });
  const releaseEstimateFreeze = useStableCallback(stableCallbacks, () => {
    if (
      estimateFreezeDepthRef.current > 0 &&
      --estimateFreezeDepthRef.current === 0 &&
      hybridRef.current
    ) {
      hybridRef.current.setEstimatesFrozen(false);
      invalidateLayoutCache();
      if (NITRO_LIST_PERF_COMPILED) NitroListPerfMonitor.recordJsiCall();
    }
  });
  const lastPrewarmRangeRef = useRef<{
    start: number;
    end: number;
    layoutVersion: number;
  } | null>(null);
  const gestureEstimatesRef = useRef<{held: boolean; fallback: ReturnType<typeof setTimeout> | null}>({
    held: false,
    fallback: null,
  });
  const releaseGestureEstimates = useStableCallback(stableCallbacks, () => {
    const gesture = gestureEstimatesRef.current;
    if (gesture.fallback != null) clearTimeout(gesture.fallback);
    gesture.fallback = null;
    flushDeferredSlotOffsetsRef.current();
    if (!gesture.held) return;
    gesture.held = false;
    scheduleIdleReserveRef.current();
    const hybrid = hybridRef.current;
    if (nativeHostEligible && nativeHostIdRef.current > 0) {
      releaseEstimateFreeze();
      flushDeferredSlotOffsetsRef.current();
      syncNativeHostNow(nativeHostIdRef.current);
      return;
    }
    const anchor = mvcpResolvedRef.current.size ? mvcpStateRef.current.anchor : null;
    const anchorEnd = anchor != null && mvcpResolvedRef.current.anchor === 'end';
    const before =
      hybrid != null && anchor != null && anchor.index >= 0 && anchor.index < itemCount
        ? hybrid.getItemOffset(anchor.index) + (anchorEnd ? readItemSize(anchor.index) : 0)
        : null;
    releaseEstimateFreeze();
    if (before == null || hybrid == null || anchor == null) return;
    const diff =
      hybrid.getItemOffset(anchor.index) + (anchorEnd ? readItemSize(anchor.index) : 0) - before;
    if (Math.abs(diff) > MVCP_POSITION_EPSILON) applyMvcpCorrectionRef.current(diff);
  });
  const holdGestureEstimates = useStableCallback(stableCallbacks, () => {
    const gesture = gestureEstimatesRef.current;
    if (gesture.fallback != null) clearTimeout(gesture.fallback);
    gesture.fallback = setTimeout(releaseGestureEstimates, GESTURE_ESTIMATE_HOLD_MAX_MS);
    if (gesture.held) return;
    gesture.held = true;
    acquireEstimateFreeze();
  });
  const clearGestureEstimateFallback = useStableCallback(stableCallbacks, () => {
    const gesture = gestureEstimatesRef.current;
    if (gesture.fallback != null) clearTimeout(gesture.fallback);
    gesture.fallback = null;
  });
  useEffect(() => clearGestureEstimateFallback, [clearGestureEstimateFallback]);

  const attachEngine = useStableCallback(
    stableCallbacks,
    (value: NitroListEngine | null) => {
      hybridRef.current = value;
      setAttachedHybrid(value);
      invalidateLayoutCache();
      if (!value) return;
      const {width, height} = viewportSizeRef.current;
      if (width > 0 || height > 0) {
        value.setViewport(width, height);
        if (NITRO_LIST_PERF_COMPILED) NitroListPerfMonitor.recordJsiCall();
      }
      const replayEngineOffset = lastScrollOffsetRef.current - effectivePaddingStartRef.current;
      value.setScrollOffset(replayEngineOffset);
      lastPushedEngineOffsetRef.current = replayEngineOffset;
      if (NITRO_LIST_PERF_COMPILED) NitroListPerfMonitor.recordJsiCall();
      if (estimateFreezeDepthRef.current > 0) {
        value.setEstimatesFrozen(true);
        if (NITRO_LIST_PERF_COMPILED) NitroListPerfMonitor.recordJsiCall();
      }
      flushPendingItemSizes();
      evaluateViewabilityRef.current();
    },
  );
  const attachEngineRef = useRef(attachEngine);
  commitBindings.push(() => {
    attachEngineRef.current = attachEngine;
  });

  const [attachedHybrid, setAttachedHybrid] = useState<NitroListEngine | null>(null);
  const uiThreadDriverActive =
    experimentalUiThreadScroll === true && attachedHybrid != null;
  const uiThreadDriverActiveRef = useRef(uiThreadDriverActive);
  commitBindings.push(() => {
    uiThreadDriverActiveRef.current = uiThreadDriverActive;
  });

  const uiValuesRef = useRef<UiThreadValues | null>(null);
  if (uiValuesRef.current == null && (experimentalUiThreadScroll === true || (stickyIndices.length > 0 && !nativeSticky && !nativeHostEligible))) {
    uiValuesRef.current = loadUiThread().createUiThreadValues({
      stickyTranslateY: stickyOffset,
      stickyOverlaySize: stickySize ?? 0,
      scrollOffset: (initialTargetRef.current?.offset ?? 0) - paddingStart,
    });
  }
  const uiValues = uiValuesRef.current;
  useEffect(() => {
    if (uiValues != null) uiValues.paddingTop.value = effectivePaddingStartRef.current;
  }, [paddingStart, headerSize, uiValues]);
  useEffect(() => {
    lastJsStickyTyRef.current = null;
    lastJsStickyIndexRef.current = null;
  }, [uiThreadDriverActive, stickyIndices]);

  const rangeStateRef = useRef<{start: number; end: number; layoutVersion: number}>({
    start: 0,
    end: -1,
    layoutVersion: 0,
  });
  const committedRangeRef = useRef<RangeState>({start: 0, end: -1, layoutVersion: 0});
  const prewarmStateRef = useRef<{start: number; end: number; layoutVersion: number} | null>(
    null,
  );
  const commitCounterRef = useRef(0);
  const pendingCommitRef = useRef(0);
  const setRangeTracked = useStableCallback(
    stableCallbacks,
    (next: {start: number; end: number; layoutVersion: number}) => {
      initialOverscanRef.current?.admission.validate();
      if (initialOverscanRef.current != null && (next.start !== 0 || lastScrollOffsetRef.current !== 0)) {
        initialOverscanRef.current.admission.stop('scroll');
      }
      const current = rangeStateRef.current;
      if (
        current.start === next.start &&
        current.end === next.end &&
        current.layoutVersion === next.layoutVersion
      ) {
        return;
      }
      if (sparseLayoutActiveRef.current && next.end >= next.start) {
        materializeSparseWindowRef.current(next.start, next.end);
      }
      const coalesced = pendingCommitRef.current > commitCounterRef.current;
      rangeStateRef.current = next;
      if (nativeHostEligibleRef.current) {
        if (nativeHostIdRef.current > 0) syncNativeHostNow(nativeHostIdRef.current);
        return;
      }
      pendingCommitRef.current = commitCounterRef.current + 1;
      store.set('range', next);
      markTransition(TRANSITION_ORIGIN.range, pendingCommitRef.current, next.layoutVersion, Math.max(0, next.end - next.start + 1), transitionFlags(true, coalesced));
    },
  );
  const setPrewarmRangeTracked = useStableCallback(
    stableCallbacks,
    (next: {start: number; end: number; layoutVersion: number} | null) => {
      const current = prewarmStateRef.current;
      if (current === next) return;
      if (
        current != null &&
        next != null &&
        current.start === next.start &&
        current.end === next.end &&
        current.layoutVersion === next.layoutVersion
      ) {
        return;
      }
      const coalesced = pendingCommitRef.current > commitCounterRef.current;
      prewarmStateRef.current = next;
      if (nativeHostEligibleRef.current) {
        if (next != null) {
          if (isPrewarmingRangeRef.current) {
            const focusInfo = prewarmFocusRef.current;
            const pinIndex = focusInfo?.targetIndex ?? focusInfo?.focus.start ?? next.start;
            reconcilePrewarmSlotsSyncRef.current(pinIndex);
          } else if (nativeHostIdRef.current > 0) {
            syncNativeHostNow(nativeHostIdRef.current);
          }
        }
        return;
      }
      pendingCommitRef.current = commitCounterRef.current + 1;
      store.set('prewarmRange', next);
      markTransition(TRANSITION_ORIGIN.prewarm, pendingCommitRef.current, next?.layoutVersion ?? lastSeenLayoutVersionRef.current, next == null ? 0 : Math.max(0, next.end - next.start + 1), transitionFlags(false, coalesced));
    },
  );


  const refillLayoutCache = layout.refillIfCold;
  commitBindings.push(() => {
    refillLayoutCacheRef.current = refillLayoutCache;
  });


  const lastSeenLayoutVersionRef = useRef<number>(-1);
  const captureMvcpAnchorRef = useRef<(engineOffset: number) => void>(() => {});
  const emitFirstVisibleRef = useRef<() => void>(() => {});
  const lastFirstVisibleIndexRef = useRef(-1);
  const onFirstVisibleItemChangedRef = useRef(onFirstVisibleItemChanged);
  useEffect(() => {
    onFirstVisibleItemChangedRef.current = onFirstVisibleItemChanged;
  });
  const lastPushedEngineOffsetRef = useRef<number | null>(null);
  const pendingScrollCommandRef = useRef<NitroListScrollCommandEcho | null>(null);
  const mvcpAnchorHintRef = useRef(0);
  const mvcpAnchorKeySourceRef = useRef<object | null>(null);
  const lastLiveEngineOffsetRef = useRef(lastScrollOffsetRef.current);

  const rangeCtxRef = useRef<RangePipelineCtx | null>(null);
  if (rangeCtxRef.current == null) {
    rangeCtxRef.current = {} as RangePipelineCtx;
  }
  commitBindings.push(() => {
    Object.assign(rangeCtxRef.current!, {
      store,
      dataRevisionRef: nativeDataRevisionRef,
      layout,
      engineRef: hybridRef,
      itemCountRef,
      latestRangeRef,
      lastPrewarmRangeRef,
      lastSeenLayoutVersionRef,
      lastPushedEngineOffsetRef,
      lastLiveEngineOffsetRef,
      isPrewarmingRangeRef,
      uiThreadDriverActiveRef,
      nativeHostEligibleRef,
      prewarmFocusRef,
      prewarmAdmissionRef,
      prewarmStateRef,
      pendingCommitRef,
      scrollActivityRef,
      programmaticAnimatedScrollSeenRef,
      effectivePaddingStartRef,
      lastScrollOffsetRef,
      mainViewportRef,
      mountTimestampRef,
      layoutSettleWaitersRef,
      commitWaitersRef,
      commitCounterRef,
      pendingSizesRef,
      cellBridgeRef,
      lastCommittedLayoutVersionRef,
      updateAlignPadRef,
      updateEndSpaceRef,
      recomputeSnapOffsetsRef,
      settleInitialTargetRef,
      syncOffsetAfterLayoutRef,
      fireOnLoadIfReadyRef,
      maybeExpandDrawDistanceRef,
      deferEdgeCheckRef,
      checkEdgeCallbacksRef,
      captureMvcpAnchorRef,
      evaluateViewabilityRef,
      emitFirstVisibleRef,
      readTotalSizeRef,
      readItemOffset,
      readItemSize,
      readTotalSize,
      invalidateLayoutCache,
      fillSlab,
      writeSlabToCache,
      setRangeTracked,
      setPrewarmRangeTracked,
      cancelPrewarmAdmission,
      flushPendingItemSizes,
    } satisfies RangePipelineCtx);
  });
  const rangePipelineRef = useRef<RangePipelineApi | null>(null);
  if (rangePipelineRef.current == null) {
    rangePipelineRef.current = createRangePipeline(rangeCtxRef.current);
  }
  const rangePipeline = rangePipelineRef.current;
  const handleRangeChange = rangePipeline.handleRangeChange;
  const applyScrollOffsetSync = rangePipeline.applyScrollOffsetSync;
  const waitForLayoutSettle = rangePipeline.waitForLayoutSettle;


  const onChangeStickyIndexRef = useRef(onChangeStickyIndex);
  useEffect(() => {
    onChangeStickyIndexRef.current = onChangeStickyIndex;
  });
  const applyStickyIndex = useStableCallback(stableCallbacks, (index: number) => {
    if (stickyIndexRef.current === index) return;
    stickyIndexRef.current = index;
    store.set('stickyIndex', index);
    onChangeStickyIndexRef.current?.(index);
  });

  const scheduleStickyRecomputeOnUi = useStableCallback(stableCallbacks, () => {
    const hybrid = attachedHybrid;
    const values = uiValuesRef.current;
    if (hybrid == null || stickyIndices.length === 0 || values == null) return;
    const {scheduleOnUI, driveStickyOnUi} = loadUiThread();
    const indices = stickyIndices;
    const bar = stickyOffset;
    const offsetSv = values.scrollOffset;
    const translateYSv = values.stickyTranslateY;
    const activeIndexSv = values.stickyIndex;
    const overlaySizeSv = values.stickyOverlaySize;
    const notify = applyStickyIndex;
    scheduleOnUI(() => {
      'worklet';
      driveStickyOnUi(
        hybrid,
        offsetSv.value,
        indices,
        bar,
        translateYSv,
        activeIndexSv,
        overlaySizeSv,
        notify,
      );
    });
  });

  const updateSticky = useStableCallback(
    stableCallbacks,
    (offset: number) => {
      if (nativeHostEligibleRef.current) return;
      const values = uiValuesRef.current;
      const nativeDriven = nativeStickyRef.current;
      if (stickyIndices.length === 0 || !hybridRef.current || (values == null && !nativeDriven)) {
        if (lastJsStickyIndexRef.current !== -1) {
          lastJsStickyIndexRef.current = -1;
          if (values != null) values.stickyIndex.value = -1;
        }
        applyStickyIndex(-1);
        return;
      }
      lastJsStickyIndexRef.current = null;
      if (uiThreadDriverActiveRef.current) {
        scheduleStickyRecomputeOnUi();
        return;
      }
      const result = computeSticky(
        offset,
        stickyIndices,
        stickyOffset,
        stickyLayoutReader,
        stickyOverlaySizeRef.current,
        stickyResultRef.current,
      );
      applyStickyIndex(result.index);
      if (nativeDriven || values == null) {
        if (!stickyEventAttachedRef.current) stickyScrollValueRef.current?.setValue(offset + effectivePaddingStartRef.current);
        if (result.index < 0) return;
        const push = stickyPushFor(result, stickyIndices, stickyOffset, stickyLayoutReader, effectivePaddingStartRef.current);
        if (!sameStickyPush(lastStickyPushRef.current, push)) {
          lastStickyPushRef.current = push;
          store.set('stickyPush', push);
        }
        return;
      }
      if (lastJsStickyTyRef.current !== result.translateY) {
        lastJsStickyTyRef.current = result.translateY;
        values.stickyTranslateY.value = result.translateY;
      }
    },
  );

  const updateStickyRef = useRef(updateSticky);
  commitBindings.push(() => {
    updateStickyRef.current = updateSticky;
  });

  const applyStickyOverlaySize = useStableCallback(
    stableCallbacks,
    (size: number) => {
      if (!(size > 0)) return;
      if (Math.abs(stickyOverlaySizeRef.current - size) <= MEASUREMENT_NOISE_EPSILON_DP) return;
      stickyOverlaySizeRef.current = size;
      if (uiValuesRef.current != null) uiValuesRef.current.stickyOverlaySize.value = size;
      updateStickyRef.current(lastScrollOffsetRef.current - effectivePaddingStartRef.current);
    },
  );

  const handleStickyOverlayLayout = useStableCallback(
    stableCallbacks,
    (e: LayoutChangeEvent) => {
      if (stickySize != null) return;
      const layout = e.nativeEvent.layout;
      applyStickyOverlaySize(isHorizontalRef.current ? layout.width : layout.height);
    },
  );

  useEffect(() => {
    if (stickySize == null) return;
    applyStickyOverlaySize(stickySize);
  }, [stickySize, applyStickyOverlaySize]);

  const viewabilityCtxRef = useRef<ViewabilityCtx<T> | null>(null);
  if (viewabilityCtxRef.current == null) {
    viewabilityCtxRef.current = {} as ViewabilityCtx<T>;
  }
  commitBindings.push(() => {
    Object.assign(viewabilityCtxRef.current!, {
      items,
      keyExtractor,
      config: viewabilityConfig,
      onViewableItemsChanged,
      hasEngine: () => hybridRef.current != null,
      viewableRef: viewableMapRef,
      pendingRef: pendingMapRef,
      scratchRef: viewabilityScratchRef,
      lastEvalRef: lastViewabilityEvalRef,
      committedRangeRef,
      timerRef: viewabilityTimerRef,
      hasInteractedRef,
      mainViewportRef,
      lastScrollOffsetRef,
      effectivePaddingStartRef,
      readItemOffset,
      readItemSize,
      ensureLayout,
      reschedule: () => evaluateViewabilityRef.current(),
    } satisfies ViewabilityCtx<T>);
  });
  const evaluateViewabilityImplRef = useRef<(() => void) | null>(null);
  if (evaluateViewabilityImplRef.current == null) {
    evaluateViewabilityImplRef.current = createViewability(viewabilityCtxRef.current);
  }
  const evaluateViewability = evaluateViewabilityImplRef.current;


  const nativeDataRevisionRef = useRef(0);
  const nativeMeasurementRevisionRef = useRef<typeof measurementRevision | null>(null);
  const fixedDataBufferRef = useRef<Float64Array<ArrayBuffer> | null>(null);
  fixedDataBufferRef.current ??= nativeFloat64Array(128);
  const reportedMemoryCountRef = useRef(0);
  const sentColumnLayoutRef = useRef<typeof columnLayout>(null);
  const carriedIndicesRef = useRef<Set<number>>(new Set());
  const nativeCarriedInPlaceRef = useRef<{
    first: number;
    last: number;
    previous: ReadonlyArray<T>;
    engineUpdated: boolean;
  } | null>(null);
  const firstUncarriedChange = (
    from: number,
    last: number,
    previous: ReadonlyArray<T> | undefined,
    allowNativeActiveCarry: boolean,
  ): number => {
    if (from < 0 || from >= itemCount) return -1;
    const carried = carriedIndicesRef.current;
    carried.clear();
    if (allowNativeActiveCarry && previous != null && engineRef.current != null) {
      const maxExisting = Math.min(last, previous.length - 1);
      if (from <= maxExisting) {
        slotStore.collectActiveItemIndicesInRange(from, maxExisting, carried);
        for (const idx of Array.from(carried)) {
          if (engineRef.current.countUnmeasured(idx, idx + 1) > 0) {
            carried.delete(idx);
          }
        }
      }
    }
    for (const record of cellBridgeRef.current.cells) {
      const identity = record.identity;
      if (identity == null || !record.measures || record.rearm || record.raw < 0) continue;
      if (identity.index < from || identity.index > last) continue;
      if (
        isCurrentMeasurement(
          identity,
          items,
          measurementRevision,
          itemsAreEqual as ((prev: unknown, next: unknown, index: number) => boolean) | undefined,
        )
      ) {
        carried.add(identity.index);
      }
    }
    let index = from;
    while (
      index <= last &&
      (carried.has(index) || (previous != null && index < previous.length && previous[index] === items[index]))
    ) {
      index++;
    }
    carried.clear();
    return index <= last ? index : -1;
  };
  const dataConfigBufferRef = useRef<Float64Array<ArrayBuffer> | null>(null);
  dataConfigBufferRef.current ??= nativeFloat64Array(DATA_CONFIG_LENGTH);
  const commitNativeData = (
    remap: KeyRemapPairs | null,
    reset: boolean,
    invalidateFrom: number,
    previous?: ReadonlyArray<T>,
  ): void => {
    const engine = engineRef.current;
    if (engine == null) return;
    const domainChanged = nativeMeasurementRevisionRef.current !== measurementRevision;
    if (domainChanged) {
      reset = true;
      itemTypes.forgetSent();
      if (nativeMeasurementRevisionRef.current != null) {
        commitAutoFixedTypes(new Map(), false);
      }
    }
    nativeMeasurementRevisionRef.current = measurementRevision;
    if (reset) itemTypes.forgetSeeds();
    const prepared = itemTypes.prepareTypes();
    if (fixedDataBufferRef.current!.length > Math.max(128, itemCount * 8)) {
      fixedDataBufferRef.current = nativeFloat64Array(Math.max(128, itemCount * 2));
    }
    let fixedData = fixedDataBufferRef.current!;
    let fixedCount = 0;
    const fixedFrom = reset ? 0 : invalidateFrom < 0 ? itemCount : invalidateFrom;
    const originalInvalidateFrom = invalidateFrom;
    const spansPending = columnLayout != null && (reset || columnLayout !== sentColumnLayoutRef.current);
    const allowNativeActiveCarry =
      nativeHostEligible &&
      !nativeTemplateActiveRef.current &&
      !reset &&
      remap == null &&
      previous != null &&
      itemCount >= previous.length &&
      !dataAnalysis.keysChanged &&
      !dataAnalysis.versionChanged &&
      prepared.count === 0 &&
      !spansPending &&
      getFixedItemSize == null &&
      autoFixedTypesRef.current.size === 0;
    if (!reset && remap == null && pendingSizesRef.current.count === 0) {
      invalidateFrom = firstUncarriedChange(
        invalidateFrom,
        Math.min(dataAnalysis.lastChanged, itemCount - 1),
        previous,
        allowNativeActiveCarry,
      );
    }
    const nativeCarriedInPlace =
      allowNativeActiveCarry &&
      previous != null &&
      originalInvalidateFrom >= 0 &&
      (invalidateFrom < 0 || invalidateFrom > originalInvalidateFrom)
        ? {
            first: originalInvalidateFrom,
            last: Math.min(dataAnalysis.lastChanged, previous.length - 1),
            previous,
          }
        : null;
    let allRangeFixed = getFixedItemSize != null;
    let existingFixedSizeChanged = false;
    if (getFixedItemSize != null || autoFixedTypesRef.current.size > 0) {
      if (sparseLayoutActiveRef.current) {
        if (reset) sparseFixedResolvedRef.current.clear();
        const pushWindow = (lo: number, hi: number): void => {
          const a = Math.max(0, lo);
          const b = Math.min(itemCount - 1, hi);
          for (let i = a; i <= b; ++i) {
            if (sparseFixedResolvedRef.current.has(i)) continue;
            const item = items[i];
            if (item === undefined) {
              allRangeFixed = false;
              continue;
            }
            const size = resolveFixedSize(item, i, getItemType?.(item, i));
            sparseFixedResolvedRef.current.add(i);
            if (size == null || !Number.isFinite(size) || size < 0) {
              allRangeFixed = false;
              continue;
            }
            fixedData = growNativeFloat64Array(fixedData, (fixedCount + 1) * 2);
            fixedData[fixedCount * 2] = i;
            fixedData[fixedCount * 2 + 1] = size;
            ++fixedCount;
          }
        };
        if (itemCount > 0) {
          pushWindow(0, Math.min(itemCount - 1, 31));
          const initIdx = initialTargetRef.current?.index;
          if (initIdx != null && initIdx >= 0 && initIdx < itemCount) {
            pushWindow(initIdx - 16, initIdx + 16);
          } else if (initialTargetRef.current?.endAligned) {
            pushWindow(itemCount - 32, itemCount - 1);
          }
        }
      } else {
        for (let i = fixedFrom; i < itemCount; ++i) {
          const item = items[i];
          if (item === undefined) {
            allRangeFixed = false;
            continue;
          }
          const size = resolveFixedSize(item, i, getItemType?.(item, i));
          if (size == null || !Number.isFinite(size) || size < 0) {
            allRangeFixed = false;
            continue;
          }
          if (
            previous != null &&
            i < previous.length &&
            Math.abs(size - readItemSize(i)) > MEASUREMENT_EPSILON_DP
          ) {
            existingFixedSizeChanged = true;
          }
          fixedData = growNativeFloat64Array(fixedData, (fixedCount + 1) * 2);
          fixedData[fixedCount * 2] = i;
          fixedData[fixedCount * 2 + 1] = size;
          ++fixedCount;
        }
      }
    }
    const carryFrom = reset || remap != null ? 0 : invalidateFrom;
    if (carryFrom >= 0) {
      const cellBridge = cellBridgeRef.current;
      for (const record of cellBridge.cells) {
        const identity = record.identity;
        if (identity == null || !record.measures || record.raw < 0 || identity.index < carryFrom) continue;
        if (
          !isCurrentMeasurement(
            identity,
            items,
            measurementRevision,
            itemsAreEqual as ((prev: unknown, next: unknown, index: number) => boolean) | undefined,
          )
        ) {
          record.rearm = true;
          continue;
        }
        fixedData = growNativeFloat64Array(fixedData, (fixedCount + 1) * 2);
        fixedData[fixedCount * 2] = identity.index;
        fixedData[fixedCount * 2 + 1] = record.raw + record.gap;
        ++fixedCount;
        markCellSupplied(record, cellBridge);
      }
    }
    fixedDataBufferRef.current = fixedData;
    const lazyTypeMeans = NitroListDevFlags.experimentalSlot04;
    if (lazyTypeMeans && dataConfigBufferRef.current!.length === DATA_CONFIG_LENGTH) {
      dataConfigBufferRef.current = nativeFloat64Array(DATA_CONFIG_LENGTH + 1);
    }
    const config = dataConfigBufferRef.current!;
    const isInPlaceFixedUpdate =
      nativeHostEligible &&
      !nativeTemplateActiveRef.current &&
      !reset &&
      remap == null &&
      previous != null &&
      itemCount >= previous.length &&
      !dataAnalysis.keysChanged &&
      !dataAnalysis.versionChanged &&
      prepared.count === 0 &&
      !spansPending &&
      allRangeFixed &&
      !existingFixedSizeChanged;
    if (isInPlaceFixedUpdate) {
      invalidateFrom = -1;
    }
    if (
      !reset &&
      remap == null &&
      invalidateFrom < 0 &&
      prepared.count === 0 &&
      fixedCount === 0 &&
      !spansPending &&
      config[1] === itemCount &&
      config[2] === estimatedItemSize &&
      config[3] === effectiveDrawDistance &&
      config[4] === Number(isHorizontal) &&
      config[5] === resolvedColumns &&
      config[6] === MEASUREMENT_EPSILON_DP &&
      (config.length === DATA_CONFIG_LENGTH || config[17] === Number(lazyTypeMeans))
    ) {
      if (nativeHostEligible) {
        lastDataRemappedRef.current = false;
        lastInPlaceFixedUpdateRef.current = isInPlaceFixedUpdate;
        nativeCarriedInPlaceRef.current =
          nativeCarriedInPlace != null ? {...nativeCarriedInPlace, engineUpdated: false} : null;
      }
      return;
    }
    sentColumnLayoutRef.current = columnLayout;
    invalidateLayoutCache();
    writeDataConfig(config, {count: itemCount, estimate: estimatedItemSize,
      draw: effectiveDrawDistance, horizontal: isHorizontal, columns: resolvedColumns,
      epsilon: MEASUREMENT_EPSILON_DP, reset, revision: ++nativeDataRevisionRef.current,
      invalidateFrom, typeStart: prepared.start, typeCount: prepared.count, typeOffset: prepared.offset,
      fixedCount, remapCount: remap?.mappedCount ?? 0,
      spanCount: !spansPending ? 0 : itemCount - (reset ? 0 : columnLayout.changedFrom),
      spanStart: reset || !spansPending ? 0 : columnLayout.changedFrom, lazyTypeMeans});
    engine.updateData(config.buffer, prepared.types.buffer,
      (columnLayout?.spans.buffer as ArrayBuffer | undefined) ?? emptyNativeBuffer(),
      fixedData.buffer, (remap?.pairs.buffer as ArrayBuffer | undefined) ?? emptyNativeBuffer());
    if (nativeHostEligible) {
      if (remap != null && remap.mappedCount > 0) {
        slotStoreRef.current?.remapIndices(remap.pairs, remap.mappedCount, itemCount, readItemOffset);
        lastDataRemappedRef.current = true;
        lastInPlaceFixedUpdateRef.current = false;
        nativeCarriedInPlaceRef.current = null;
      } else {
        if (
          reset && invalidateFrom >= 0 && dataAnalysis.keysChanged && itemCount > 0 &&
          !mvcpEnabled && !nativeTemplateActiveRef.current
        ) {
          slotStoreRef.current?.applyMutations([{type: 'reset'}], itemCount);
        }
        lastDataRemappedRef.current = false;
        lastInPlaceFixedUpdateRef.current = isInPlaceFixedUpdate;
        nativeCarriedInPlaceRef.current =
          nativeCarriedInPlace != null ? {...nativeCarriedInPlace, engineUpdated: true} : null;
      }
    }
    const reportedCount = reportedMemoryCountRef.current;
    if (
      itemCount >= Math.max(ENGINE_MEMORY_REPORT_MIN_ITEMS, reportedCount * 2) ||
      (reportedCount >= ENGINE_MEMORY_REPORT_MIN_ITEMS && itemCount * 4 <= reportedCount)
    ) {
      reportedMemoryCountRef.current = itemCount;
      reportEngineMemory(engine);
    }
  };

  const materializeSparseWindow = useStableCallback(
    stableCallbacks,
    (start: number, end: number) => {
      if (!sparseLayoutActiveRef.current || hybridRef.current == null) return;
      const count = itemCountRef.current;
      if (count <= 0) return;
      const lo = Math.max(0, Math.trunc(start));
      const hi = Math.min(count - 1, Math.trunc(end));
      if (lo > hi) return;
      itemTypes.resolveTypesRange(lo, hi);
      const autoFixed = autoFixedTypesRef.current;
      if (getFixedItemSize == null && autoFixed.size === 0) return;
      const activeItems = dataSource != null ? dataSourceLiveRef.current.view : items;
      let added = 0;
      for (let i = lo; i <= hi; i++) {
        if (sparseFixedResolvedRef.current.has(i)) continue;
        const item = activeItems[i];
        if (item === undefined) continue;
        const size = resolveFixedSize(item, i, getItemType?.(item, i));
        sparseFixedResolvedRef.current.add(i);
        if (size != null && Number.isFinite(size) && size >= 0) {
          enqueueItemSize(i, size);
          added++;
        }
      }
      if (sparseFixedResolvedRef.current.size > 8192) sparseFixedResolvedRef.current.clear();
      if (added > 0) flushPendingItemSizes();
    },
  );
  const materializeSparseWindowRef = useRef(materializeSparseWindow);
  commitBindings.push(() => {
    materializeSparseWindowRef.current = materializeSparseWindow;
  });

  const applyFastArraySplice = useStableCallback(
    stableCallbacks,
    (op: {type: 'splice'; index: number; deleteCount: number; insertCount: number}): boolean => {
      const engine = engineRef.current;
      if (engine == null || !sparseLayoutActiveRef.current) return false;
      const {buffer, opCount} = packMutationOps([op], itemCount, mutationOpsCacheRef.current);
      if (opCount <= 0) return false;
      sparseFixedResolvedRef.current.clear();
      itemTypes.forgetSent();
      invalidateLayoutCache();
      engine.applyMutations(buffer.buffer, itemCount, ++nativeDataRevisionRef.current, -1);
      if (nativeHostEligibleRef.current) {
        slotStoreRef.current?.applyMutations([op], itemCount, readItemOffset);
        lastDataRemappedRef.current = true;
        lastInPlaceFixedUpdateRef.current = false;
      }
      return true;
    },
  );

  const previousItemsRef = useRef<ReadonlyArray<T>>(items);
  const previousDataVersionRef = useRef<unknown>(dataVersion);
  const previousDataKeyRef = useRef<string | number | undefined>(dataKey);
  const layoutDataKeyRef = useRef<string | number | undefined>(dataKey);
  const dataChangeCtxRef = useRef<DataChangeCtx<T> | null>(null);
  if (dataChangeCtxRef.current == null) {
    dataChangeCtxRef.current = {} as DataChangeCtx<T>;
  }
  commitBindings.push(() => {
    Object.assign(dataChangeCtxRef.current!, {
      items,
      dataVersion,
      dataKey,
      isDataSource: dataSource != null,
      applyFastSplice: applyFastArraySplice,
      keyExtractor,
      previousItemsRef,
      commitData: commitNativeData,
      analysis: dataAnalysis,
      itemsAreEqual,
      previousDataVersionRef,
      previousDataKeyRef,
      dataJustChangedRef,
      engineRef: hybridRef,
      mvcpStateRef,
      mvcpResolvedRef,
      applyMvcpCorrectionRef,
      alignPadRef,
      deferEdgeCheckRef,
      updateAlignPadRef,
      checkEdgeCallbacksRef,
      viewableRef: viewableMapRef,
      pendingRef: pendingMapRef,
      isPrewarmingRangeRef,
      lastPrewarmRangeRef,
      lastViewabilityEvalRef,
      viewabilityTimerRef,
      cancelFlingPrewarm,
      setPrewarmRangeTracked,
      invalidateLayoutCache,
      readItemOffset,
      readItemSize,
      evaluateViewability,
    } satisfies DataChangeCtx<T>);
  });
  const onDataMaybeChangedRef = useRef<(() => void) | null>(null);
  if (onDataMaybeChangedRef.current == null) {
    onDataMaybeChangedRef.current = createDataChangeHandler(dataChangeCtxRef.current);
  }
  const onDataMaybeChanged = onDataMaybeChangedRef.current;
  useEffect(() => {
    evaluateViewabilityRef.current = evaluateViewability;
    evaluateViewability();
  }, [
    evaluateViewability,
    onDataMaybeChanged,
    items,
    dataVersion,
    keyExtractor,
    viewabilityConfig,
    viewabilityConfig?.minimumViewTime,
    viewabilityConfig?.waitForInteraction,
    viewabilityConfig?.itemVisiblePercentThreshold,
    viewabilityConfig?.viewAreaCoveragePercentThreshold,
    onViewableItemsChanged,
  ]);


  useEffect(() => {
    if (!IS_DEV || itemCount === 0) return;
    return watchZeroViewport(mainViewportRef, itemCount);
  }, [itemCount]);

  useEffect(() => {
    maybeWarnJsOnScrollUnderUiDriver(userOnScroll != null, experimentalUiThreadScroll === true);
  }, [userOnScroll, experimentalUiThreadScroll]);

  useEffect(() => {
    if (mvcpEnabled && renderScrollComponent != null) {
      warnDevOnce(
        'mvcp-custom-scroll-component',
        'maintainVisibleContentPosition with a custom renderScrollComponent: forward the ' +
          '`maintainVisibleContentPosition` prop to your ScrollView (and keep ' +
          '`removeClippedSubviews` off), otherwise position corrections will not be applied.',
      );
    }
  }, [mvcpEnabled, renderScrollComponent]);

  const clearViewabilityTimer = useStableCallback(stableCallbacks, () => {
    if (viewabilityTimerRef.current != null) {
      clearTimeout(viewabilityTimerRef.current);
      viewabilityTimerRef.current = null;
    }
  });
  useEffect(() => clearViewabilityTimer, [clearViewabilityTimer]);

  const captureMvcpAnchor = useStableCallback(
    stableCallbacks,
    (engineOffset: number) => {
      const mvcp = mvcpStateRef.current;
      if (!mvcp.enabled) return;
      const shouldRestore = mvcpShouldRestoreRef.current;
      const anchorEnd = mvcpResolvedRef.current.anchor === 'end';
      const r = latestRangeRef.current;
      const low = Math.max(0, r.start);
      const high = r.end;
      let anchorIndex = -1;
      if (anchorEnd) {
        const vpEnd = engineOffset + Math.max(1, mainViewportRef.current);
        if (shouldRestore == null) {
          if (high >= low) {
            let i = high;
            while (i > low && readItemOffset(i) >= vpEnd) i--;
            anchorIndex = i;
          }
        } else {
          for (let i = high; i >= low; i--) {
            if (readItemOffset(i) < vpEnd && isMvcpAnchorEligible(items, shouldRestore, i)) {
              anchorIndex = i;
              break;
            }
          }
          if (anchorIndex < 0) {
            for (let i = low; i <= high; i++) {
              if (isMvcpAnchorEligible(items, shouldRestore, i)) {
                anchorIndex = i;
                break;
              }
            }
          }
        }
      } else if (shouldRestore == null) {
        if (high >= low) {
          let i = mvcpAnchorHintRef.current;
          if (i < low) i = low;
          else if (i > high) i = high;
          if (readItemOffset(i) >= engineOffset) {
            while (i > low && readItemOffset(i - 1) >= engineOffset) i--;
            anchorIndex = i;
          } else {
            do {
              i++;
            } while (i <= high && readItemOffset(i) < engineOffset);
            anchorIndex = i <= high ? i : high;
          }
        }
      } else {
        for (let i = low; i <= high; i++) {
          if (readItemOffset(i) >= engineOffset && isMvcpAnchorEligible(items, shouldRestore, i)) {
            anchorIndex = i;
            break;
          }
        }
        if (anchorIndex < 0) {
          for (let i = high; i >= low; i--) {
            if (isMvcpAnchorEligible(items, shouldRestore, i)) {
              anchorIndex = i;
              break;
            }
          }
        }
      }
      if (anchorIndex < 0) {
        mvcp.anchor = null;
        return;
      }
      mvcpAnchorHintRef.current = anchorIndex;
      const offset = readItemOffset(anchorIndex) + (anchorEnd ? readItemSize(anchorIndex) : 0);
      const anchor = mvcp.anchor;
      if (anchor != null && anchor.index === anchorIndex && mvcpAnchorKeySourceRef.current === dataAnalysis) {
        anchor.offset = offset;
        return;
      }
      const anchorItem = items[anchorIndex];
      const key = keyExtractor && anchorItem !== undefined ? keyExtractor(anchorItem, anchorIndex) : null;
      mvcpAnchorKeySourceRef.current = dataAnalysis;
      if (anchor != null) {
        anchor.index = anchorIndex;
        anchor.key = key;
        anchor.offset = offset;
      } else {
        mvcp.anchor = {index: anchorIndex, key, offset};
      }
    },
  );
  useEffect(() => {
    captureMvcpAnchorRef.current = captureMvcpAnchor;
  }, [captureMvcpAnchor]);

  const scrollHandlersCtxRef = useRef<ScrollHandlersCtx | null>(null);
  if (scrollHandlersCtxRef.current == null) {
    scrollHandlersCtxRef.current = {} as ScrollHandlersCtx;
  }
  const scrollHandlersApiRef = useRef<ScrollHandlersApi | null>(null);
  if (scrollHandlersApiRef.current == null) {
    scrollHandlersApiRef.current = createScrollHandlers(scrollHandlersCtxRef.current);
  }
  const scrollHandlers = scrollHandlersApiRef.current;
  const settleScrollPosition = scrollHandlers.settleScrollPosition;
  const settleProgrammaticAnimatedScroll = scrollHandlers.settleProgrammaticAnimatedScroll;
  const flushPendingMvcpAdjust = scrollHandlers.flushPendingMvcpAdjust;
  const handleOuterScroll = scrollHandlers.handleOuterScroll;
  const handleOuterLayout = scrollHandlers.handleOuterLayout;
  const momentumMvcpSuspendedRef = useRef(false);
  useEffect(
    () =>
      Platform.OS === 'android' && NitroListDevFlags.experimentalMomentumWindowPause ? enableNativeTransitionDiagnostics() : undefined,
    [],
  );
  const restoreMomentumMvcp = () => {
    if (!momentumMvcpSuspendedRef.current) return;
    scrollRef.current?.setNativeProps({
      maintainVisibleContentPosition: mvcpEnabled ? MVCP_SCROLL_VIEW_CONFIG : null,
    });
    momentumMvcpSuspendedRef.current = false;
  };
  const momentumPauseScrollBeginDrag = useStableCallback(stableCallbacks,
    (event: Parameters<ScrollHandlersApi['handleScrollBeginDrag']>[0]) => {
      if (NitroListDevFlags.experimentalMomentumWindowPause) store.set('momentumWindowPaused', false);
      restoreMomentumMvcp();
      scrollHandlers.handleScrollBeginDrag(event);
    });
  const momentumPauseBegin = useStableCallback(stableCallbacks,
    (event: Parameters<ScrollHandlersApi['handleMomentumScrollBegin']>[0]) => {
      if (NitroListDevFlags.experimentalMomentumWindowPause) store.set('momentumWindowPaused', true);
      if (NitroListDevFlags.experimentalMomentumMvcpPause && mvcpEnabled && scrollRef.current != null) {
        scrollRef.current.setNativeProps({maintainVisibleContentPosition: null});
        momentumMvcpSuspendedRef.current = true;
      }
      scrollHandlers.handleMomentumScrollBegin(event);
    });
  const momentumPauseEnd = useStableCallback(stableCallbacks,
    (event: Parameters<ScrollHandlersApi['handleMomentumScrollEnd']>[0]) => {
      if (NitroListDevFlags.experimentalMomentumWindowPause) store.set('momentumWindowPaused', false);
      restoreMomentumMvcp();
      scrollHandlers.handleMomentumScrollEnd(event);
    });
  const momentumPauseActive = Platform.OS === 'android' &&
    (NitroListDevFlags.experimentalMomentumMvcpPause || NitroListDevFlags.experimentalMomentumWindowPause);
  const handleScrollBeginDrag = momentumPauseActive ? momentumPauseScrollBeginDrag : scrollHandlers.handleScrollBeginDrag;
  const handleScrollEndDrag = scrollHandlers.handleScrollEndDrag;
  const handleMomentumScrollBegin = momentumPauseActive ? momentumPauseBegin : scrollHandlers.handleMomentumScrollBegin;
  const handleMomentumScrollEnd = momentumPauseActive ? momentumPauseEnd : scrollHandlers.handleMomentumScrollEnd;


  const userOnScrollRef = useRef(userOnScroll);
  useEffect(() => {
    userOnScrollRef.current = userOnScroll;
  });

  const uiScrollInputs: UiScrollHandlerInputs | null =
    experimentalUiThreadScroll === true && uiValues != null
      ? {
          isHorizontal,
          engine: attachedHybrid,
          paddingTopSv: uiValues.paddingTop,
          scrollOffsetSv: uiValues.scrollOffset,
          userScrollOffsetSv: scrollOffsetSharedValue,
          stickyIndices,
          stickyOffset,
          stickyTranslateYSv: uiValues.stickyTranslateY,
          stickyIndexSv: uiValues.stickyIndex,
          stickyOverlaySizeSv: uiValues.stickyOverlaySize,
          applyStickyIndex,
          hasViewabilityWakeups: onViewableItemsChanged != null && viewabilityConfig != null,
          settleViewabilityTick: scrollHandlers.settleUiViewabilityTick,
          onScrollWorklet,
          hasUserOnScroll: userOnScroll != null,
          emitUserScroll: scrollHandlers.emitUserScrollFromUi,
          settleEndDrag: scrollHandlers.settleUiEndDrag,
        }
      : null;

  const contentInsetBottomRef = useRef(0);

  const [snapOffsets, setSnapOffsets] = useState<number[] | undefined>(undefined);
  const snapIndicesKey = snapToIndices != null ? snapToIndices.join(',') : '';

  const geometryCtxRef = useRef<GeometryCtx | null>(null);
  if (geometryCtxRef.current == null) {
    geometryCtxRef.current = {} as GeometryCtx;
  }
  const onAlignPadChanged = useStableCallback(stableCallbacks, () => {
    const pad = effectivePaddingStartRef.current;
    if (uiValuesRef.current != null) uiValuesRef.current.paddingTop.value = pad;
    recomputeSnapOffsetsRef.current();
    if (nativeHostEligibleRef.current && engineRef.current != null) {
      engineRef.current.configureSlots(MAX_PARKED_CELLS, mainAxisGap, pad);
      const hostId = nativeHostIdRef.current;
      if (hostId > 0 && !inDataLayoutEffectRef.current) {
        if (lastSyncedHostDataRef.current != null) {
          lastSyncedHostDataRef.current.paddingStart = pad;
        }
        notifyNativeHostDataCommit(hostId, pad, mainAxisGap);
      }
    }
  });
  commitBindings.push(() => {
    Object.assign(geometryCtxRef.current!, {
      itemCount,
      footerSize,
      paddingStart,
      paddingEnd,
      headerSize,
      alignItemsAtEnd: alignItemsAtEnd === true,
      snapToIndices,
      store,
      engineRef: hybridRef,
      mainViewportRef,
      alignPadRef,
      effectivePaddingStartRef,
      endSpaceRef,
      contentInsetBottomRef,
      anchoredEndSpaceRef,
      anchoredReadyRef,
      readTotalSize,
      readItemOffset,
      readItemSize,
      ensureLayout,
      onAlignPadChanged,
      setSnapOffsets,
    } satisfies GeometryCtx);
  });
  const geometryApiRef = useRef<GeometryApi | null>(null);
  if (geometryApiRef.current == null) {
    geometryApiRef.current = createGeometry(geometryCtxRef.current);
  }
  const geometry = geometryApiRef.current;
  const getMaxScrollOffset = geometry.getMaxScrollOffset;

  const clampScrollOffset = geometry.clampScrollOffset;

  const indexAtOffset = geometry.indexAtOffset;

  const emitFirstVisible = useStableCallback(stableCallbacks, () => {
    const cb = onFirstVisibleItemChangedRef.current;
    if (cb == null) return;
    if (itemCount === 0 || mainViewportRef.current <= 0) {
      lastFirstVisibleIndexRef.current = -1;
      return;
    }
    const engineOffset = lastScrollOffsetRef.current - effectivePaddingStartRef.current;
    const index = indexAtOffset(Math.max(0, engineOffset));
    if (index === lastFirstVisibleIndexRef.current) return;
    const item = items[index];
    if (item === undefined) return;
    lastFirstVisibleIndexRef.current = index;
    cb({index, item, key: keyExtractor ? keyExtractor(item, index) : String(index)});
  });
  useEffect(() => {
    emitFirstVisibleRef.current = emitFirstVisible;
    emitFirstVisible();
  }, [emitFirstVisible, items, itemCount, keyExtractor, indexAtOffset]);

  const updateAlignPad = geometry.updateAlignPad;
  commitBindings.push(() => {
    updateAlignPadRef.current = updateAlignPad;
  });
  useLayoutEffect(() => {
    updateAlignPad();
    if (!deferEdgeCheckRef.current) {
      checkEdgeCallbacksRef.current();
    }
  }, [
    updateAlignPad,
    alignItemsAtEnd,
    paddingStart,
    headerSize,
    footerSize,
    paddingEnd,
  ]);

  const updateEndSpace = geometry.updateEndSpace;
  commitBindings.push(() => {
    updateEndSpaceRef.current = updateEndSpace;
  });
  useEffect(() => {
    updateEndSpace();
  }, [updateEndSpace, items, anchoredEndSpace, itemCount, footerSize, paddingEnd]);

  const recomputeSnapOffsets = geometry.recomputeSnapOffsets;
  const recomputeSnapOffsetsRef = useRef(recomputeSnapOffsets);
  commitBindings.push(() => {
    recomputeSnapOffsetsRef.current = recomputeSnapOffsets;
  });
  useEffect(() => {
    recomputeSnapOffsets();
  }, [recomputeSnapOffsets, snapIndicesKey, snapToIndices, itemCount, paddingStart, headerSize]);

  const handleHeaderLayout = useStableCallback(stableCallbacks, (e: LayoutChangeEvent) => {
    const layout = e.nativeEvent.layout;
    const size = isHorizontalRef.current ? layout.width : layout.height;
    setHeaderSize((prev) => (Math.abs(prev - size) > MEASUREMENT_NOISE_EPSILON_DP ? size : prev));
  });
  const handleFooterLayout = useStableCallback(stableCallbacks, (e: LayoutChangeEvent) => {
    const layout = e.nativeEvent.layout;
    const size = isHorizontalRef.current ? layout.width : layout.height;
    setFooterSize((prev) => (Math.abs(prev - size) > MEASUREMENT_NOISE_EPSILON_DP ? size : prev));
  });
  useEffect(() => {
    if (ListHeaderComponent == null) setHeaderSize(0);
  }, [ListHeaderComponent]);
  useEffect(() => {
    if (ListFooterComponent == null) setFooterSize(0);
  }, [ListFooterComponent]);

  const prewarmAnimatedDestination = useStableCallback(
    stableCallbacks,
    (destEngineOffset: number) => {
      const viewportH = mainViewportRef.current;
      if (itemCount === 0 || viewportH <= 0) return;
      const margin = effectiveDrawDistanceRef.current;
      let start = indexAtOffset(Math.max(0, destEngineOffset - margin));
      let end = Math.max(start, indexAtOffset(destEngineOffset + viewportH + margin));
      const current = prewarmStateRef.current;
      if (current != null && current.end >= current.start) {
        start = Math.min(start, current.start);
        end = Math.max(end, current.end);
      }
      setPrewarmRangeTracked({start, end, layoutVersion: lastSeenLayoutVersionRef.current});
    },
  );

  const scrollToAbsoluteOffset = useStableCallback(
    stableCallbacks,
    (offset: number, animated: boolean) => {
      if (!uiThreadDriverActiveRef.current && pendingSizesRef.current.count > 0) {
        flushPendingItemSizes(false);
      }
      const target = clampScrollOffset(offset);
      const engineOffset = target - effectivePaddingStartRef.current;
      const commandFrom = lastScrollOffsetRef.current;
      const velocitySample = scrollVelocityRef.current;
      velocitySample.velocity = 0;
      velocitySample.time = 0;
      resetVelocityRing(velocityRingRef.current);
      hybridRef.current?.resetScrollVelocity();
      if (NITRO_LIST_PERF_COMPILED && hybridRef.current) NitroListPerfMonitor.recordJsiCall();
      if (animated) {
        endProgrammaticAnimatedScroll();
        prewarmAnimatedDestination(engineOffset);
        const activity = scrollActivityRef.current;
        activity.programmaticAnimated = true;
        programmaticAnimatedScrollSeenRef.current = false;
        programmaticAnimatedTimerRef.current = setTimeout(() => {
          programmaticAnimatedTimerRef.current = null;
          if (!activity.programmaticAnimated) return;
          activity.programmaticAnimated = false;
          settleProgrammaticAnimatedScroll(
            programmaticAnimatedScrollSeenRef.current ? lastScrollOffsetRef.current : target,
          );
          if (!isPrewarmingRangeRef.current) setPrewarmRangeTracked(null);
          flushPendingMvcpAdjust();
          resolveAnimatedScrollCommand();
        }, PROGRAMMATIC_ANIMATED_SETTLE_FALLBACK_MS);
      } else {
        endProgrammaticAnimatedScroll();
        settleScrollPosition(target, engineOffset);
        pendingScrollCommandRef.current = noteScrollCommand(
          pendingScrollCommandRef.current,
          commandFrom,
          target,
          Date.now(),
          SCROLL_COMMAND_ECHO_MAX_AGE_MS,
        );
      }
      if (nativeTemplateActiveRef.current && itemCountRef.current > 0) {
        const destIdx = indexAtOffset(Math.max(0, engineOffset));
        packNativeTemplateAroundIndexRef.current(destIdx);
      }
      scrollToNativeOffset(scrollRef.current, target, isHorizontalRef.current, animated);
      return target;
    },
  );


  const applyMvcpCorrection = useStableCallback(
    stableCallbacks,
    (diff: number, allowFromStart = false) => {
      const anchor = mvcpStateRef.current.anchor;
      if (anchor != null) {
        anchor.offset += diff;
      }
      const activity = scrollActivityRef.current;
      if (activity.programmaticAnimated) {
        activity.pendingAdjust += diff;
        return;
      }
      const from = lastScrollOffsetRef.current;
      const maxScrollOffset = getMaxScrollOffset();
      const executable = computeExecutableMvcpDelta(
        from,
        diff,
        maxScrollOffset,
        1 / PixelRatio.get(),
        allowFromStart,
      );
      if (executable === 0) return;
      const nativeClamp =
        Platform.OS === 'android' && executable < 0 ? Math.max(executable, Math.min(0, maxScrollOffset - from)) : 0;
      const to = from + executable;
      lastScrollOffsetRef.current = to;
      const engineOffset = to - effectivePaddingStartRef.current;
      const velocitySample = scrollVelocityRef.current;
      if (activity.dragging || activity.momentum) {
        velocitySample.offset += executable;
        shiftVelocityRing(velocityRingRef.current, executable);
      } else {
        velocitySample.velocity = 0;
        velocitySample.time = 0;
        resetVelocityRing(velocityRingRef.current);
      }
      hybridRef.current?.resetScrollVelocity();
      if (NITRO_LIST_PERF_COMPILED && hybridRef.current) NitroListPerfMonitor.recordJsiCall();
      if (uiValuesRef.current != null) uiValuesRef.current.scrollOffset.value = engineOffset;
      applyScrollOffsetSync(engineOffset);
      updateSticky(engineOffset);
      evaluateViewabilityRef.current();
      if (!deferEdgeCheckRef.current) {
        checkEdgeCallbacksRef.current();
      }
      if (nativeHostEligible && nativeHostIdRef.current > 0) {
        if (lastDataRemappedRef.current) {
          syncNativeHostNow(nativeHostIdRef.current);
        } else {
          applyNativeHostMvcpShift(nativeHostIdRef.current, executable);
        }
      } else {
        const gate = mountGateRef.current!;
        if (gate.available && !uiThreadDriverActiveRef.current) {
          pendingCorrectionsRef.current.push({
            delta: executable,
            sequence: gate.publish(0),
            appliedAt: -1,
            createdAt: Date.now(),
          });
        }
        store.set('mvcpAdjust', store.get('mvcpAdjust') + executable - nativeClamp);
      }
    },
  );
  const readCorrectionMountedAt = useStableCallback(stableCallbacks, (sequence: number) =>
    nativeMountedAt(mountObservationRef.current, sequence),
  );
  const correctionShift = useStableCallback(stableCallbacks, (eventTimestamp: number | undefined) =>
    pendingCorrectionShift(pendingCorrectionsRef.current, eventTimestamp, Date.now(), readCorrectionMountedAt),
  );
  useEffect(() => {
    applyMvcpCorrectionRef.current = applyMvcpCorrection;
  }, [applyMvcpCorrection]);

  const handleMountMarker = useStableCallback(stableCallbacks, (view: View | null) => {
    const gate = mountGateRef.current!;
    if (mountObservationRef.current > 0) unobserveNativeMounts(mountObservationRef.current);
    mountObservationRef.current = -1;
    pendingCorrectionsRef.current.length = 0;
    gate.available = false;
    gate.reset();
    if (view == null) return;
    const tag = findNodeHandle(view);
    if (tag == null) return;
    const id = observeNativeMounts(tag, gate.mounted);
    mountObservationRef.current = id;
    gate.available = id > 0;
  });

  const prewarmFlingDestination = useStableCallback(stableCallbacks, () => {
    if (itemCount === 0 || isPrewarmingRangeRef.current) return;
    const viewportH = mainViewportRef.current;
    if (viewportH <= 0) return;
    const velocity = scrollVelocityRef.current.velocity;
    const maxTravel = viewportH * FLING_MAX_TRAVEL_VIEWPORTS;
    const travel = Math.max(-maxTravel, Math.min(maxTravel, velocity * FLING_TRAVEL_FACTOR));
    if (Math.abs(travel) <= drawDistance) return;
    const destination = clampScrollOffset(lastScrollOffsetRef.current + travel);
    const destEngineTop = destination - effectivePaddingStartRef.current;
    let destStart = indexAtOffset(Math.max(0, destEngineTop - drawDistance));
    let destEnd = indexAtOffset(destEngineTop + viewportH + drawDistance);
    if (destEnd - destStart + 1 > FLING_PREWARM_MAX_ITEMS) {
      destStart = indexAtOffset(Math.max(0, destEngineTop));
      destEnd = Math.min(
        destStart + FLING_PREWARM_MAX_ITEMS - 1,
        indexAtOffset(destEngineTop + viewportH),
      );
    }
    const live = latestRangeRef.current;
    if (destStart >= live.start && destEnd <= live.end) return;
    const focusStart = indexAtOffset(Math.max(0, destEngineTop));
    const focusEnd = Math.max(focusStart, indexAtOffset(destEngineTop + viewportH));
    cancelFlingPrewarm();
    const admission: FlingAdmission = {
      target: {start: destStart, end: destEnd},
      focus: {start: focusStart, end: focusEnd},
      admitted: null,
      direction: travel >= 0 ? 1 : -1,
      rafId: null,
      cancelAck: null,
    };
    flingAdmissionRef.current = admission;
    const gate = mountGateRef.current!;
    const admitSlice = () => {
      if (flingAdmissionRef.current !== admission) return;
      admission.rafId = null;
      admission.cancelAck = null;
      const before = admission.admitted;
      const sliceBudget = gate.available ? nextSliceSize(gate.costPerItemMs) : PREWARM_ADMISSION_BUDGET_ITEMS;
      const budget =
        recycleItems === true && gate.available
          ? gestureSliceBudget(sliceBudget, cellBridgeRef.current.freeCells, LIVE_EDGE_FREE_CELLS)
          : sliceBudget;
      if (budget < 1) {
        admission.rafId = requestAnimationFrame(admitSlice);
        return;
      }
      admission.admitted = growAdmittedRange(
        admission.target,
        admission.focus,
        admission.admitted,
        budget,
        admission.direction,
      );
      setPrewarmRangeTracked({
        start: admission.admitted.start,
        end: admission.admitted.end,
        layoutVersion: lastSeenLayoutVersionRef.current,
      });
      const covered = rangeCovers(admission.admitted, admission.target);
      if (gate.available) {
        const added =
          admission.admitted.end - admission.admitted.start + 1 -
          (before == null ? 0 : before.end - before.start + 1);
        const sequence = gate.publish(added);
        if (!covered) admission.cancelAck = gate.afterMount(sequence, admitSlice);
        return;
      }
      if (!covered) admission.rafId = requestAnimationFrame(admitSlice);
    };
    admitSlice();
  });

  const admitIdleReserve = useStableCallback(stableCallbacks, () => {
    const reserve = idleReserveRef.current;
    reserve.timer = null;
    if (reserve.admission != null || recycleItems !== true || itemCount === 0) return;
    const gate = mountGateRef.current!;
    const prepareResources = prepareItem != null;
    if (!prepareResources && !gate.available) return;
    const activity = scrollActivityRef.current;
    const viewportH = mainViewportRef.current;
    const live = latestRangeRef.current;
    if (
      initialOverscanRef.current != null ||
      activity.dragging ||
      activity.momentum ||
      activity.programmaticAnimated ||
      flingAdmissionRef.current != null ||
      prewarmAdmissionRef.current != null ||
      isPrewarmingRangeRef.current ||
      store.get('prewarmRange') != null ||
      viewportH <= 0 ||
      live.end < live.start
    ) {
      if (++reserve.attempts < IDLE_RESERVE_ATTEMPTS) {
        reserve.timer = setTimeout(admitIdleReserve, IDLE_RESERVE_DELAY_MS);
      }
      return;
    }
    reserve.attempts = 0;
    const planned = idleReserveRange(live, itemCount, viewportH * (NitroListDevFlags.experimentalIdleReserveOneViewport ? 1 : IDLE_RESERVE_VIEWPORTS), readItemOffset, indexAtOffset);
    if (planned == null) {
      resourcePreparationRef.current?.clear();
      return;
    }
    const {range: target, direction} = planned;
    if (prepareResources) {
      resourcePreparationRef.current ??= new ResourcePreparationQueue<T>();
      const entries: Array<{item: T; index: number; key: string}> = [];
      const resourceStart = Math.max(0, target.start);
      const resourceEnd = Math.min(itemCount - 1, target.end);
      for (let offset = 0; offset < Math.min(32, resourceEnd - resourceStart + 1); ++offset) {
        const index = direction > 0 ? resourceStart + offset : resourceEnd - offset;
        const item = items[index];
        entries.push({item, index, key: keyExtractor?.(item, index) ?? String(index)});
      }
      resourcePreparationRef.current.propose(entries, prepareItem!);
      return;
    }
    if (cellBridgeRef.current.freeCells >= target.end - target.start + 1) return;
    const admission: {cancelAck: (() => void) | null} = {cancelAck: null};
    reserve.admission = admission;
    let admitted: AdmissionRange | null = null;
    const release = () => {
      if (reserve.admission !== admission) return;
      reserve.admission = null;
      store.set('reserveRange', null);
    };
    const admitSlice = () => {
      if (reserve.admission !== admission) return;
      admission.cancelAck = null;
      const before = admitted;
      admitted = growAdmittedRange(target, target, before, nextSliceSize(gate.costPerItemMs), direction);
      store.set('reserveRange', {
        start: admitted.start,
        end: admitted.end,
        layoutVersion: lastSeenLayoutVersionRef.current,
      });
      const added = admitted.end - admitted.start + 1 - (before == null ? 0 : before.end - before.start + 1);
      const sequence = gate.publish(added);
      markTransition(TRANSITION_ORIGIN.reserve, sequence, lastSeenLayoutVersionRef.current, added, transitionFlags(false));
      admission.cancelAck = gate.afterMount(sequence, rangeCovers(admitted, target) ? release : admitSlice);
    };
    admitSlice();
  });
  const scheduleIdleReserve = useStableCallback(stableCallbacks, () => {
    const reserve = idleReserveRef.current;
    if (!drawDistanceExpanded || recycleItems !== true || reserve.admission != null || reserve.timer != null) return;
    reserve.attempts = 0;
    reserve.timer = setTimeout(admitIdleReserve, IDLE_RESERVE_DELAY_MS);
  });
  commitBindings.push(() => {
    scheduleIdleReserveRef.current = scheduleIdleReserve;
  });
  useEffect(scheduleIdleReserve, [drawDistanceExpanded, recycleItems, scheduleIdleReserve]);
  const clearIdleReserve = useStableCallback(stableCallbacks, () => {
    const reserve = idleReserveRef.current;
    if (reserve.timer != null) clearTimeout(reserve.timer);
    reserve.timer = null;
  });
  useEffect(() => clearIdleReserve, [clearIdleReserve]);

  const recordFlingOutcome = useStableCallback(stableCallbacks, (finalAbsoluteY: number) => {
    if (!NITRO_LIST_PERF_COMPILED || !NitroListPerfMonitor.enabled) return;
    const admission = flingAdmissionRef.current;
    if (admission == null) return;
    const viewportH = mainViewportRef.current;
    if (viewportH <= 0 || itemCount === 0) return;
    const engineTop = finalAbsoluteY - effectivePaddingStartRef.current;
    const first = indexAtOffset(Math.max(0, engineTop));
    const last = Math.max(first, indexAtOffset(engineTop + viewportH));
    const admitted = admission.admitted;
    NitroListPerfMonitor.recordFlingPrewarmOutcome(
      admitted != null && rangeCovers(admitted, {start: first, end: last}),
    );
  });
  useEffect(() => {
    prewarmFlingDestinationRef.current = prewarmFlingDestination;
    recordFlingOutcomeRef.current = recordFlingOutcome;
  }, [prewarmFlingDestination, recordFlingOutcome]);

  const resetScrollVelocity = useStableCallback(stableCallbacks, () => {
    hybridRef.current?.resetScrollVelocity();
    if (NITRO_LIST_PERF_COMPILED && hybridRef.current) NitroListPerfMonitor.recordJsiCall();
  });
  const measuredConstraintsRef = useRef({cross: 0, fontScale: PixelRatio.getFontScale()});
  const setEngineViewport = useStableCallback(stableCallbacks, (width: number, height: number) => {
    const cross = isHorizontalRef.current ? height : width;
    if (width <= 0 || height <= 0) {
      hybridRef.current?.setViewport(width, height);
      if (NITRO_LIST_PERF_COMPILED && hybridRef.current) NitroListPerfMonitor.recordJsiCall();
      return;
    }
    const fontScale = PixelRatio.getFontScale();
    const previous = measuredConstraintsRef.current;
    if (previous.cross > 0 && (previous.cross !== cross || previous.fontScale !== fontScale)) {
      const revision = measurementApiCtxRef.current!.revision;
      revision.geometry++;
      measurement.cancelPending();
      commitAutoFixedTypes(new Map(), false);
      dataChangeCtxRef.current!.commitData(null, true, -1);
      invalidateLayoutCache();
      setMeasurementGeometry(value => value + 1);
    }
    measuredConstraintsRef.current = {cross, fontScale};
    hybridRef.current?.setViewport(width, height);
    if (NITRO_LIST_PERF_COMPILED && hybridRef.current) NitroListPerfMonitor.recordJsiCall();
    if (nativeHostEligibleRef.current) {
      if (
        engineRef.current != null &&
        (slotStore.getSlotCount() === 0 || initialBudgetPendingRef.current)
      ) {
        reconcileInitialSlotsSyncRef.current(engineRef.current);
      }
      if (nativeHostIdRef.current > 0) syncNativeHostNow(nativeHostIdRef.current);
    }
  });

  commitBindings.push(() => {
    Object.assign(scrollHandlersCtxRef.current!, {
      userOnScroll,
      onScrollBeginDrag,
      onScrollEndDrag,
      onMomentumScrollBegin,
      onMomentumScrollEnd,
      scrollOffsetSharedValue,
      uiValuesRef,
      applyMvcpCorrectionRef,
      captureMvcpAnchorRef,
      checkEdgeCallbacksRef,
      crossViewportRef,
      effectivePaddingStartRef,
      emitFirstVisibleRef,
      evaluateViewabilityRef,
      hasInteractedRef,
      isHorizontalRef,
      isPrewarmingRangeRef,
      lastPrewarmRangeRef,
      lastPushedEngineOffsetRef,
      lastScrollOffsetRef,
      lastViewabilityEvalRef,
      latestRangeRef,
      mainViewportRef,
      mvcpStateRef,
      pendingScrollCommandRef,
      pendingSizesRef,
      prewarmFlingDestinationRef,
      programmaticAnimatedScrollSeenRef,
      recordFlingOutcomeRef,
      scrollActivityRef,
      scrollVelocityRef,
      suppressEdgeRearmRef,
      uiThreadDriverActiveRef,
      nativeHostIdRef,
      updateAlignPadRef,
      updateEndSpaceRef,
      velocityRingRef,
      viewportSizeRef,
      mountTimestampRef,
      applyScrollOffsetSync,
      beginScrollCommand,
      cancelFlingPrewarm,
      cancelPendingStickToEnd,
      correctionShift,
      holdGestureEstimates,
      releaseGestureEstimates,
      captureMvcpAnchor,
      endProgrammaticAnimatedScroll,
      flushPendingItemSizes,
      getMaxScrollOffset,
      noteVelocityForAdaptive,
      readItemOffset,
      readItemSize,
      readTotalSize,
      resetScrollVelocity,
      seedTypeMeansFromCache,
      setPrewarmRangeTracked,
      setEngineViewport,
      remeasureHiddenCells: handleRemeasureHiddenCells,
      updateSticky,
      userOnScrollRef,
      scrollRhythmEligible:
        NitroListDevFlags.experimentalSlot02 &&
        Platform.OS === 'android' &&
        renderScrollComponent == null &&
        userOnScroll == null &&
        scrollOffsetSharedValue == null &&
        experimentalUiThreadScroll !== true &&
        !NitroListDevFlags.jsScrollEventThrottle1 &&
        stickyIndices.length === 0,
      scrollViewRef: scrollRef,
    } satisfies ScrollHandlersCtx);
  });


  const waitForScrollToIndexLayoutSettle = useStableCallback(
    stableCallbacks,
    async (trace?: string[]): Promise<void> => {
      if (!nativeHostEligibleRef.current) {
        await waitForLayoutSettle(trace);
        return;
      }
      const engine = engineRef.current;
      if (engine == null) {
        await waitForLayoutPass();
        return;
      }
      const commandId = scrollCommandIdRef.current;
      const isCurrent = () =>
        engineRef.current === engine && scrollCommandIdRef.current === commandId;
      const nativeTemplate = nativeTemplateActiveRef.current;
      const nativeTail =
        Platform.OS === 'ios' && nativeTemplate &&
        prewarmFocusRef.current?.targetIndex === itemCountRef.current - 1;
      const waitForContainer = nativeTemplate ? waitForNextFrame : waitForLayoutPass;
      if (nativeTemplate) {
        if (!nativeTail) await waitForNextFrame();
      } else {
        await waitForLayoutPass();
      }
      const deadline = Date.now() + (nativeTemplate ? 96 : 260);
      while (Date.now() < deadline && isCurrent()) {
        const total = engine.getTotalSize();
        if (Math.abs(total - store.get('containerSize')) > 0.5) {
          store.set('containerSize', total);
          await waitForContainer();
          continue;
        }
        const r = latestRangeRef.current;
        const focus = !nativeTemplate ? prewarmFocusRef.current?.focus : null;
        const checkStart = focus != null
          ? Math.max(0, Math.min(r.end >= r.start ? r.start : focus.start, focus.start))
          : r.start;
        const checkEnd = focus != null
          ? Math.min(itemCountRef.current - 1, Math.max(r.end >= r.start ? r.end : focus.end, focus.end))
          : r.end;
        if (checkEnd < checkStart) break;
        if (engine.countUnmeasured(checkStart, checkEnd + 1) <= 0) break;
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            resolve();
          };
          const waiters = nativeMeasureWaitersRef.current;
          waiters.push(finish);
          requestAnimationFrame(() => {
            if (done) return;
            const index = waiters.indexOf(finish);
            if (index >= 0) waiters.splice(index, 1);
            finish();
          });
        });
      }
      if (!isCurrent()) return;
      const totalAfter = engine.getTotalSize();
      if (Math.abs(totalAfter - store.get('containerSize')) > 0.5) {
        store.set('containerSize', totalAfter);
        await waitForContainer();
        if (!isCurrent()) return;
      }
      invalidateLayoutCache();
      rangePipeline.resyncPrewarmFromEngine();
      if (trace) trace.push('native-settle');
    },
  );
  const flushNativeMeasureWaiters = useStableCallback(stableCallbacks, () => {
    flushWaiters(nativeMeasureWaitersRef.current);
  });
  useEffect(() => flushNativeMeasureWaiters, [flushNativeMeasureWaiters]);

  const stiCtxRef = useRef<ScrollToIndexCtx | null>(null);
  if (stiCtxRef.current == null) {
    stiCtxRef.current = {} as ScrollToIndexCtx;
  }
  commitBindings.push(() => {
    Object.assign(stiCtxRef.current!, {
      itemCount,
      footerSize,
      paddingEnd,
      scrollCommandIdRef,
      lastScrollOffsetRef,
      lastPrewarmRangeRef,
      isPrewarmingRangeRef,
      prewarmFocusRef,
      mainViewportRef,
      effectivePaddingStartRef,
      effectiveDrawDistanceRef,
      lastSeenLayoutVersionRef,
      endSpaceRef,
      contentInsetBottomRef,
      animatedScrollResolverRef,
      beginScrollCommand,
      resolveScrollCommand,
      trackScrollCommand,
      awaitScrollReadiness,
      waitForLayoutSettle: waitForScrollToIndexLayoutSettle,
      indexAtOffset,
      clampScrollOffset,
      getMaxScrollOffset,
      readItemOffset,
      readItemSize,
      ensureLayout,
      applyScrollOffsetSync,
      resetScrollVelocity,
      scrollToAbsoluteOffset,
      setRangeTracked,
      setPrewarmRangeTracked,
      cancelFlingPrewarm,
      cancelPrewarmAdmission,
      acquireEstimateFreeze,
      releaseEstimateFreeze,
      releaseGestureEstimates,
      isEngineAttached,
      isNativeHostActive: () => nativeHostEligibleRef.current && nativeHostIdRef.current > 0,
      isNativeTemplateActive: () => nativeTemplateActiveRef.current,
      countUnmeasured,
    } satisfies ScrollToIndexCtx);
  });
  const stiRef = useRef<ScrollToIndexApi | null>(null);
  if (stiRef.current == null) {
    stiRef.current = createScrollToIndex(stiCtxRef.current);
  }
  const sti = stiRef.current;

  const computeIndexScrollOffset = sti.computeIndexScrollOffset;
  const scrollToIndexPrecisely = sti.precisely;
  const followEnd = sti.followEnd;
  const scrollToEndPrecisely = useStableCallback(stableCallbacks, (animated: boolean) => {
    if (
      Platform.OS === 'ios' && !animated && nativeTemplateActiveRef.current &&
      nativeHostIdRef.current > 0 &&
      mainViewportRef.current > 0 && itemCountRef.current > 0 && engineRef.current != null
    ) {
      dataJustChangedRef.current = false;
      invalidateLayoutCache();
      return followEnd(false);
    }
    return sti.toEnd(animated);
  });
  useEffect(() => {
    scrollToEndForMaintainRef.current = followEnd;
  }, [followEnd]);


  const initialRevealCtxRef = useRef<InitialRevealCtx | null>(null);
  if (initialRevealCtxRef.current == null) {
    initialRevealCtxRef.current = {} as InitialRevealCtx;
  }
  commitBindings.push(() => {
    Object.assign(initialRevealCtxRef.current!, {
      itemCount,
      initialTargetRef,
      committedRangeRef,
      scrollCommandIdRef,
      lastScrollOffsetRef,
      effectivePaddingStartRef,
      mainViewportRef,
      getMaxScrollOffset,
      computeIndexScrollOffset,
      clampScrollOffset,
      scrollToAbsoluteOffset,
      scrollToIndexPrecisely,
      scrollToEndPrecisely,
      indexAtOffset,
      setRevealPending: setInitialRevealPending,
    } satisfies InitialRevealCtx);
  });
  const initialRevealApiRef = useRef<InitialRevealApi | null>(null);
  if (initialRevealApiRef.current == null) {
    initialRevealApiRef.current = createInitialReveal(initialRevealCtxRef.current);
  }
  const initialReveal = initialRevealApiRef.current;
  const initialPassRef = useRef<() => {diff: number; visKey: string} | null>(initialReveal.pass);
  commitBindings.push(() => {
    initialPassRef.current = initialReveal.pass;
  });

  useEffect(() => {
    if (!initialRevealPending) return;
    return scheduleRevealTimeout(setInitialRevealPending);
  }, [initialRevealPending]);

  const settleInitialTarget = initialReveal.settle;
  const settleInitialTargetRef = useRef(settleInitialTarget);
  commitBindings.push(() => {
    settleInitialTargetRef.current = settleInitialTarget;
  });
  useEffect(() => {
    settleInitialTarget();
  }, [settleInitialTarget, itemCount, scrollToIndexPrecisely, scrollToEndPrecisely]);


  const syncOffsetAfterLayout = useStableCallback(stableCallbacks, () => {
    const engineOffset = lastScrollOffsetRef.current - effectivePaddingStartRef.current;
    if (hybridRef.current && lastPushedEngineOffsetRef.current !== engineOffset) {
      const activity = scrollActivityRef.current;
      if (!uiThreadDriverActiveRef.current || (!activity.dragging && !activity.momentum)) {
        hybridRef.current.setScrollOffset(engineOffset);
        lastPushedEngineOffsetRef.current = engineOffset;
        if (NITRO_LIST_PERF_COMPILED) NitroListPerfMonitor.recordJsiCall();
      }
    }
    updateSticky(engineOffset);
    evaluateViewabilityRef.current();
    emitFirstVisibleRef.current();
  });
  const syncOffsetAfterLayoutRef = useRef(syncOffsetAfterLayout);
  commitBindings.push(() => {
    syncOffsetAfterLayoutRef.current = syncOffsetAfterLayout;
  });
  useEffect(() => {
    syncOffsetAfterLayout();
  }, [syncOffsetAfterLayout, stickyIndices, stickyOffset, attachedHybrid, paddingStart, headerSize]);

  const bumpCommitCounter = useStableCallback(stableCallbacks, () => {
    commitCounterRef.current++;
    flushWaiters(commitWaitersRef.current);
  });

  const fireOnLoadIfReady = useStableCallback(stableCallbacks, () => {
    if (hasFiredOnLoadRef.current) return;
    const committed = committedRangeRef.current;
    if (committed.end < committed.start) return;
    hasFiredOnLoadRef.current = true;
    onLoad?.({elapsedTimeInMs: Date.now() - mountTimestampRef.current});
  });
  const fireOnLoadIfReadyRef = useRef(fireOnLoadIfReady);
  commitBindings.push(() => {
    fireOnLoadIfReadyRef.current = fireOnLoadIfReady;
  });
  useEffect(() => {
    fireOnLoadIfReady();
  }, [fireOnLoadIfReady, onLoad]);

  const drawDistanceExpandedStateRef = useRef(drawDistanceExpanded);
  commitBindings.push(() => {
    drawDistanceExpandedStateRef.current = drawDistanceExpanded;
  });
  const expandDrawDistanceRafRef = useRef<number | null>(null);
  const expandDrawDistanceRaf2Ref = useRef<number | null>(null);
  const canStageInitialViewport = useStableCallback(stableCallbacks, () => {
    const applied = dataChangeCtxRef.current!;
    return (
      NitroListDevFlags.experimentalProgressiveFirstViewport &&
      Platform.OS === 'android' && !isHorizontal && resolvedColumns === 1 &&
      getFixedItemSize == null && initialTargetRef.current?.index == null && initialTargetRef.current?.offset === 0 &&
      previousItemsRef.current === applied.items && Object.is(previousDataVersionRef.current, applied.dataVersion) &&
      pendingSizesRef.current.count === 0 && cellBridgeRef.current.awaitingLayout === 0 && layout.hasCurrentSnapshot() &&
      hasCoherentInitialSample(cellBridgeRef.current.cells, applied.items, measurementRevision,
        nativeDataRevisionRef.current, lastSeenLayoutVersionRef.current, layout.getSlab(), FIRST_PAINT_ITEMS, MEASUREMENT_EPSILON_DP)
    );
  });
  const maybeExpandDrawDistance = useStableCallback(stableCallbacks, () => {
    if (
      drawDistanceExpandedStateRef.current ||
      expandDrawDistanceRafRef.current != null ||
      expandDrawDistanceRaf2Ref.current != null
    ) {
      return;
    }
    const committed = committedRangeRef.current;
    if (committed.end < committed.start) return;
    if (nativeHostEligibleRef.current) {
      expandDrawDistanceRafRef.current = requestAnimationFrame(() => {
        expandDrawDistanceRafRef.current = null;
        expandDrawDistanceRaf2Ref.current = requestAnimationFrame(() => {
          expandDrawDistanceRaf2Ref.current = null;
          setDrawDistanceExpanded(true);
        });
      });
      return;
    }
    expandDrawDistanceRafRef.current = requestAnimationFrame(() => {
      expandDrawDistanceRafRef.current = null;
      if (!initialSampleConsumedRef.current && canStageInitialViewport()) {
        initialSampleConsumedRef.current = true;
        setInitialSampleConsumed(true);
      } else {
        const gate = mountGateRef.current!;
        const sampleEnd = Math.min(FIRST_PAINT_ITEMS, itemCount) - 1;
        const canBatch = NitroListDevFlags.experimentalInitialOverscanBatch &&
          Platform.OS === 'android' && !isHorizontal && resolvedColumns === 1 &&
          getFixedItemSize == null && initialTargetRef.current?.index == null &&
          initialTargetRef.current?.offset === 0 && lastScrollOffsetRef.current === 0 &&
          !scrollActivityRef.current.dragging && !scrollActivityRef.current.momentum &&
          !scrollActivityRef.current.programmaticAnimated && experimentalUiThreadScroll !== true &&
          ListHeaderComponent == null && ListFooterComponent == null && alwaysRender == null &&
          stickyIndices.length === 0 && anchoredEndSpace == null && gate.available &&
          itemCount > FIRST_PAINT_ITEMS && sampleEnd >= 0 &&
          previousItemsRef.current === items && Object.is(previousDataVersionRef.current, dataVersion) &&
          pendingSizesRef.current.count === 0 && cellBridgeRef.current.awaitingLayout === 0 &&
          hasCoherentInitialSample(cellBridgeRef.current.cells, items, measurementRevision,
            nativeDataRevisionRef.current, lastSeenLayoutVersionRef.current, layout.getSlab(),
            FIRST_PAINT_ITEMS, MEASUREMENT_EPSILON_DP) &&
          readItemOffset(sampleEnd) + readItemSize(sampleEnd) >= mainViewportRef.current;
        if (canBatch) {
          const identity = {admission: null as unknown as InitialOverscanAdmission,
            items, dataVersion, revision: measurementRevision, geometry: measurementGeometry, renderer: renderItem};
          const admission = new InitialOverscanAdmission(FIRST_PAINT_ITEMS, {
            target: () => Math.min(itemCount, latestRangeRef.current.end + 1),
            current: () => initialOverscanRef.current === identity &&
              previousItemsRef.current === items && Object.is(previousDataVersionRef.current, dataVersion) &&
              measurementRevision.geometry === identity.geometry && lastScrollOffsetRef.current === 0 &&
              !scrollActivityRef.current.dragging && !scrollActivityRef.current.momentum &&
              !scrollActivityRef.current.programmaticAnimated &&
              readItemOffset(sampleEnd) + readItemSize(sampleEnd) >= mainViewportRef.current,
            publish: limit => setInitialOverscanLimit(limit),
            afterMount: callback => {
              const sequence = gate.publish(0);
              return gate.afterMount(sequence, () => callback(
                nativeMountedAt(mountObservationRef.current, sequence) >= 0));
            },
            frame: requestAnimationFrame,
            cancelFrame: cancelAnimationFrame,
            now: () => performance.now(),
            finish: (_reason, notify) => {
              if (initialOverscanRef.current !== identity) return;
              initialOverscanRef.current = null;
              if (notify) {
                setInitialOverscanLimit(0);
                scheduleIdleReserveRef.current();
              }
            },
          });
          identity.admission = admission;
          initialOverscanRef.current = identity;
          setInitialOverscanLimit(FIRST_PAINT_ITEMS);
        }
        setDrawDistanceExpanded(true);
      }
    });
  });
  const maybeExpandDrawDistanceRef = useRef(maybeExpandDrawDistance);
  commitBindings.push(() => {
    maybeExpandDrawDistanceRef.current = maybeExpandDrawDistance;
  });
  const cancelDrawDistanceExpansion = useStableCallback(stableCallbacks, () => {
    if (expandDrawDistanceRafRef.current != null) {
      cancelAnimationFrame(expandDrawDistanceRafRef.current);
      expandDrawDistanceRafRef.current = null;
    }
    if (expandDrawDistanceRaf2Ref.current != null) {
      cancelAnimationFrame(expandDrawDistanceRaf2Ref.current);
      expandDrawDistanceRaf2Ref.current = null;
    }
  });
  useEffect(() => {
    maybeExpandDrawDistance();
    return cancelDrawDistanceExpansion;
  }, [maybeExpandDrawDistance, cancelDrawDistanceExpansion]);

  const lastCommittedLayoutVersionRef = useRef(-1);
  const handleCellsCommit = useStableCallback(
    stableCallbacks,
    (range: RangeState, _prewarmRange: RangeState | null, phase: 'measure' | 'layout' | 'passive') => {
      if (phase === 'measure') {
        const applied = dataChangeCtxRef.current!;
        if (
          pendingSizesRef.current.count > 0 &&
          previousItemsRef.current === applied.items &&
          Object.is(previousDataVersionRef.current, applied.dataVersion)
        ) {
          flushPendingItemSizes();
        }
        return;
      }
      const layoutWaiter = NitroListDevFlags.stiLayoutEffectWaiter;
      if (phase === 'layout') {
        if (layoutWaiter) bumpCommitCounter();
        return;
      }
      committedRangeRef.current = range;
      initialOverscanRef.current?.admission.committed();
      evaluateViewabilityRef.current();
      const versionChanged = range.layoutVersion !== lastCommittedLayoutVersionRef.current;
      lastCommittedLayoutVersionRef.current = range.layoutVersion;
      if (versionChanged) {
        updateAlignPadRef.current();
        updateEndSpaceRef.current();
        recomputeSnapOffsetsRef.current();
      }
      settleInitialTargetRef.current();
      if (versionChanged) syncOffsetAfterLayoutRef.current();
      if (!layoutWaiter) bumpCommitCounter();
      fireOnLoadIfReadyRef.current();
      maybeExpandDrawDistanceRef.current();
      if (getImageUris != null) {
        imagePrefetcherRef.current!.onRange(
          items,
          range.start,
          range.end,
          scrollVelocityRef.current.velocity,
          getImageUris,
          imagePrefetchConfig,
        );
      }
    },
  );

  const slotStoreRef = useRef<SlotStore | null>(null);
  if (slotStoreRef.current == null) slotStoreRef.current = new SlotStore();
  const slotStore = slotStoreRef.current;

  const imagePrefetcherRef = useRef<ImagePrefetcher<T> | null>(null);
  if (imagePrefetcherRef.current == null) imagePrefetcherRef.current = createImagePrefetcher<T>();

  const nativeHostIdRef = useRef<number>(-1);
  const lastDataRemappedRef = useRef(false);
  const lastInPlaceFixedUpdateRef = useRef(false);
  const pendingOffsetSyncRef = useRef(false);
  const pendingSlotOffsetSyncRef = useRef(false);
  const slotOffsetSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isNativeActivelyScrolling = (velocityDpS?: number): boolean => {
    const activity = scrollActivityRef.current;
    if (activity.dragging || activity.momentum) return true;
    const vel = velocityDpS ?? scrollVelocityRef.current.velocity;
    return Number.isFinite(vel) && Math.abs(vel) > 30;
  };
  const flushDeferredSlotOffsets = useStableCallback(stableCallbacks, () => {
    if (slotOffsetSettleTimerRef.current != null) {
      clearTimeout(slotOffsetSettleTimerRef.current);
      slotOffsetSettleTimerRef.current = null;
    }
    if (!pendingSlotOffsetSyncRef.current) return;
    pendingSlotOffsetSyncRef.current = false;
    if (nativeHostEligibleRef.current && !nativeTemplateActiveRef.current) {
      invalidateLayoutCache();
      slotStore.syncActiveSlotOffsets(readItemOffset, itemCountRef.current);
    }
  });
  const flushDeferredSlotOffsetsRef = useRef(flushDeferredSlotOffsets);
  commitBindings.push(() => {
    flushDeferredSlotOffsetsRef.current = flushDeferredSlotOffsets;
  });
  const clearSlotOffsetSettleTimer = useStableCallback(stableCallbacks, () => {
    if (slotOffsetSettleTimerRef.current != null) {
      clearTimeout(slotOffsetSettleTimerRef.current);
      slotOffsetSettleTimerRef.current = null;
    }
  });
  useEffect(() => clearSlotOffsetSettleTimer, [clearSlotOffsetSettleTimer]);
  const scheduleSlotOffsetSettleSync = useStableCallback(stableCallbacks, () => {
    pendingSlotOffsetSyncRef.current = true;
    if (slotOffsetSettleTimerRef.current != null) {
      clearTimeout(slotOffsetSettleTimerRef.current);
    }
    slotOffsetSettleTimerRef.current = setTimeout(() => {
      slotOffsetSettleTimerRef.current = null;
      scrollVelocityRef.current.velocity = 0;
      if (!scrollActivityRef.current.dragging && !scrollActivityRef.current.momentum) {
        flushDeferredSlotOffsetsRef.current();
      }
    }, 140);
  });
  const scheduleOffsetSync = useStableCallback(stableCallbacks, () => {
    if (pendingOffsetSyncRef.current) return;
    const hostId = nativeHostIdRef.current;
    if (hostId <= 0) return;
    if (Platform.OS === 'android' && isNativeActivelyScrolling()) return;
    pendingOffsetSyncRef.current = true;
    syncNativeHostNow(hostId);
    queueMicrotask(() => {
      pendingOffsetSyncRef.current = false;
    });
  });
  const nativeSlotsCtxRef = useRef<NitroListSlotsSharedContext | null>(null);
  if (nativeSlotsCtxRef.current == null) {
    nativeSlotsCtxRef.current = {
      items: items as ReadonlyArray<unknown>,
      itemCount,
      dataVersion: effectiveCellDataVersion,
      horizontal: isHorizontal,
      resolvedColumns,
      columnLayout,
      crossAxisGap,
      renderItem: renderItem as NitroListRenderItem<unknown>,
      ItemSeparatorComponent:
        ItemSeparatorComponent as React.ComponentType<{leadingItem: unknown}> | undefined,
      getItemType: getItemType as ((item: unknown, index: number) => ItemTypeKey) | undefined,
      getFixedItemSize: getFixedItemSize as
        | ((item: unknown, index: number, type: ItemTypeKey | undefined) => number | undefined)
        | undefined,
      itemsAreEqual: itemsAreEqual as ItemsAreEqualFn | undefined,
      adaptiveRenderMode: adaptiveRenderMode === true,
      hideRelatedCell,
      store,
      hostIdRef: nativeHostIdRef,
      readItemOffset,
      scheduleOffsetSync,
    };
  }
  commitBindings.push(() => {
    Object.assign(nativeSlotsCtxRef.current!, {
      items: items as ReadonlyArray<unknown>,
      itemCount,
      dataVersion: effectiveCellDataVersion,
      horizontal: isHorizontal,
      resolvedColumns,
      columnLayout,
      crossAxisGap,
      renderItem: renderItem as NitroListRenderItem<unknown>,
      ItemSeparatorComponent:
        ItemSeparatorComponent as React.ComponentType<{leadingItem: unknown}> | undefined,
      getItemType: getItemType as ((item: unknown, index: number) => ItemTypeKey) | undefined,
      getFixedItemSize: getFixedItemSize as
        | ((item: unknown, index: number, type: ItemTypeKey | undefined) => number | undefined)
        | undefined,
      itemsAreEqual: itemsAreEqual as ItemsAreEqualFn | undefined,
      adaptiveRenderMode: adaptiveRenderMode === true,
      hideRelatedCell,
      readItemOffset,
      scheduleOffsetSync,
    });
  });

  const handleNativeSlotRebindsImplRef = useRef<NativeSlotRebindsFn | null>(null);
  commitBindings.push(() => {
    handleNativeSlotRebindsImplRef.current = (
      slotCount: number,
      rangeStart: number,
      rangeEnd: number,
      layoutVersion: number,
      totalSize: number,
      stickyIndex: number,
      velocityDpS: number,
      deltas: ArrayBuffer,
    ) => {
      const layoutVersionChanged = layoutVersion !== lastSeenLayoutVersionRef.current;
      if (layoutVersionChanged) {
        lastSeenLayoutVersionRef.current = layoutVersion;
        invalidateLayoutCache();
        if (
          !userWantsJsScrollRef.current &&
          mvcpEnabledForHostRef.current &&
          !nativeTemplateActiveRef.current
        ) {
          const anchorShift = slotStore.measureAnchorShift(
            readItemOffset,
            itemCount,
            lastScrollOffsetRef.current - effectivePaddingStartRef.current,
          );
          if (Math.abs(anchorShift) > 0.1) {
            lastScrollOffsetRef.current = Math.max(0, lastScrollOffsetRef.current + anchorShift);
          }
        }
      }
      const prevRange = latestRangeRef.current;
      const rangeJumped =
        prevRange.end >= prevRange.start &&
        (rangeStart > prevRange.end || rangeEnd < prevRange.start);
      const urgent =
        preventBlankingMaxHoldMsRef.current > 0 ||
        rangeJumped ||
        Math.abs(velocityDpS) > 400;
      layout.setTotalSize(totalSize);
      slotStore.applyNativeDeltas(slotCount, deltas, 0, undefined, readItemOffset, urgent);
      if (layoutVersionChanged) {
        if (!rangeJumped && isNativeActivelyScrolling(velocityDpS)) {
          scheduleSlotOffsetSettleSync();
        } else {
          pendingSlotOffsetSyncRef.current = false;
          slotStore.syncActiveSlotOffsets(readItemOffset, itemCount);
        }
      }
      latestRangeRef.current = {start: rangeStart, end: rangeEnd};
      committedRangeRef.current = {start: rangeStart, end: rangeEnd, layoutVersion};
      if (sparseLayoutActiveRef.current && rangeEnd >= rangeStart) {
        materializeSparseWindowRef.current(rangeStart, rangeEnd);
      }
      if (
        !userWantsJsScrollRef.current && rangeEnd >= rangeStart &&
        !lastSyncedHostDataRef.current?.awaitingScroll
      ) {
        const rangeStartOff =
          rangeStart === 0 ? 0 : readItemOffset(rangeStart) + effectivePaddingStartRef.current;
        const rangeEndBottom =
          readItemOffset(rangeEnd) + readItemSize(rangeEnd) + effectivePaddingStartRef.current;
        if (lastScrollOffsetRef.current < rangeStartOff || lastScrollOffsetRef.current > rangeEndBottom) {
          const command = pendingScrollCommandRef.current;
          const pendingJump = Platform.OS === 'android' && command != null &&
            Math.abs(command.target - lastScrollOffsetRef.current) <= 0.5 &&
            Date.now() - command.time <= SCROLL_COMMAND_ECHO_MAX_AGE_MS;
          if (!pendingJump) {
            lastScrollOffsetRef.current =
              rangeEnd === itemCount - 1 && velocityDpS >= 0
                ? Math.max(0, effectivePaddingStartRef.current + totalSize - mainViewportRef.current)
                : Math.max(0, (rangeStartOff + rangeEndBottom) * 0.5 - mainViewportRef.current * 0.5);
          }
        }
      }
      store.set(
        'containerSize',
        nextContainerSize(
          store.get('containerSize'),
          totalSize,
          lastScrollOffsetRef.current - effectivePaddingStartRef.current,
          mainViewportRef.current,
        ),
      );
      applyStickyIndex(stickyIndex);
      bumpCommitCounter();
      scrollVelocityRef.current.velocity = velocityDpS;
      noteVelocityForAdaptive(velocityDpS);
      if (getImageUris != null) {
        imagePrefetcherRef.current!.onRange(
          items,
          rangeStart,
          rangeEnd,
          velocityDpS,
          getImageUris,
          imagePrefetchConfig,
        );
      }
      if (alignItemsAtEnd) {
        updateAlignPadRef.current();
      }
      if (onViewableItemsChanged != null) {
        evaluateViewabilityRef.current();
      }
      if (onEndReached != null || onStartReached != null || maintainEdgeEnabled) {
        checkEdgeCallbacksRef.current();
      }
      if (onFirstVisibleItemChangedRef.current != null) {
        emitFirstVisibleRef.current();
      }
      if (nativeTemplateActiveRef.current && islandControllerRef.current != null) {
        islandControllerRef.current.onRangeOrVelocity(rangeStart, rangeEnd, velocityDpS);
      }
      if (initialTargetRef.current != null && !initialTargetRef.current.settled) {
        settleInitialTargetRef.current();
      }
    };
  });
  const handleNativeSlotRebindsRef = useRef<NativeSlotRebindsFn | null>(null);
  if (handleNativeSlotRebindsRef.current == null) {
    handleNativeSlotRebindsRef.current = createNativeSlotRebindsForwarder(
      handleNativeSlotRebindsImplRef,
    );
  }
  const handleNativeSlotRebinds = handleNativeSlotRebindsRef.current;

  const handleNativeSlotsCommit = useStableCallback(stableCallbacks, () => {
    evaluateViewabilityRef.current();
    checkEdgeCallbacksRef.current();
    emitFirstVisibleRef.current();
    settleInitialTargetRef.current();
    fireOnLoadIfReadyRef.current();
    maybeExpandDrawDistanceRef.current();
  });

  const initialReconcileBufRef = useRef<Int32Array<ArrayBuffer> | null>(null);
  const initialBudgetPendingRef = useRef(false);
  const reconcileInitialSlotsSync = useStableCallback(
    stableCallbacks,
    (engine: NitroListEngine | null, force = false) => {
      if (
        !nativeHostEligible ||
        nativeTemplateActiveRef.current ||
        engine == null ||
        itemCount <= 0 ||
        (!force && slotStore.getSlotCount() > 0 && !initialBudgetPendingRef.current)
      ) {
        return;
      }
      let initW = viewportSizeRef.current.width;
      let initH = viewportSizeRef.current.height;
      const hasMeasuredViewport = initW > 0 || initH > 0;
      if (!hasMeasuredViewport) {
        if (
          initialTargetRef.current?.settled !== true ||
          alignItemsAtEnd ||
          initialScrollAtEnd ||
          maintainScrollAtEnd
        ) {
          return;
        }
        const flatStyle = style != null ? (StyleSheet.flatten(style) as Record<string, unknown>) : null;
        const styleW = typeof flatStyle?.width === 'number' && flatStyle.width > 0 ? flatStyle.width : 0;
        const styleH = typeof flatStyle?.height === 'number' && flatStyle.height > 0 ? flatStyle.height : 0;
        initW = styleW > 0 ? styleW : windowDimsRef.current.width;
        initH = styleH > 0 ? styleH : windowDimsRef.current.height;
        if (!(isHorizontal ? initW > 0 : initH > 0)) return;
        engine.setViewport(initW, initH);
      }

      if (initialReconcileBufRef.current == null) {
        initialReconcileBufRef.current = new Int32Array(NitroModules.createNativeArrayBuffer(512 * 4));
      }
      const initialBudget =
        !hasMeasuredViewport &&
        getFixedItemSize == null &&
        resolvedColumns === 1 &&
        !drawDistanceExpandedStateRef.current
          ? FIRST_PAINT_ITEMS
          : 0;
      initialBudgetPendingRef.current = initialBudget > 0;
      let buf = initialReconcileBufRef.current;
      let written = engine.reconcileSlots(emptyNativeBuffer(), initialBudget, buf.buffer);
      if (written < 0 && buf[7] > buf.length) {
        buf = new Int32Array(NitroModules.createNativeArrayBuffer(Math.max(buf.length * 2, buf[7] + 64) * 4));
        initialReconcileBufRef.current = buf;
        written = engine.reconcileSlots(emptyNativeBuffer(), initialBudget, buf.buffer);
      }
      if (written <= 0) return;

      const deltaCount = buf[0];
      const slotCount = buf[1];
      const rangeStart = buf[2];
      const rangeEnd = buf[3];
      const layoutVersion = buf[4];
      const stickyIndex = buf[5];
      if (slotCount <= 0) return;

      const layoutVersionChanged = layoutVersion !== lastSeenLayoutVersionRef.current;
      if (layoutVersionChanged) {
        lastSeenLayoutVersionRef.current = layoutVersion;
        invalidateLayoutCache();
      }
      slotStore.applyNativeDeltas(slotCount, buf.buffer, 8, deltaCount, readItemOffset);
      if (layoutVersionChanged) {
        slotStore.syncActiveSlotOffsets(readItemOffset, itemCount);
      }
      latestRangeRef.current = {start: rangeStart, end: rangeEnd};
      committedRangeRef.current = {start: rangeStart, end: rangeEnd, layoutVersion};
      if (sparseLayoutActiveRef.current && rangeEnd >= rangeStart) {
        materializeSparseWindowRef.current(rangeStart, rangeEnd);
      }
      const totalSize = engine.getTotalSize();
      layout.setTotalSize(totalSize);
      store.set(
        'containerSize',
        nextContainerSize(
          store.get('containerSize'),
          totalSize,
          lastScrollOffsetRef.current - effectivePaddingStartRef.current,
          isHorizontal ? initW : initH,
        ),
      );
      applyStickyIndex(stickyIndex);
      bumpCommitCounter();
      if (getImageUris != null) {
        imagePrefetcherRef.current!.onRange(
          items,
          rangeStart,
          rangeEnd,
          0,
          getImageUris,
          imagePrefetchConfig,
        );
      }
    },
  );
  const reconcileInitialSlotsSyncRef = useRef(reconcileInitialSlotsSync);
  commitBindings.push(() => {
    reconcileInitialSlotsSyncRef.current = reconcileInitialSlotsSync;
  });

  const prewarmExtraBufRef = useRef<Int32Array<ArrayBuffer> | null>(null);
  const reconcilePrewarmSlotsSync = useStableCallback(
    stableCallbacks,
    (targetIndex: number) => {
      const engine = engineRef.current;
      const count = itemCountRef.current;
      if (!nativeHostEligibleRef.current || engine == null || count <= 0) return;
      if (nativeTemplateActiveRef.current) {
        packNativeTemplateAroundIndexRef.current(targetIndex);
        if (sparseLayoutActiveRef.current && prewarmFocusRef.current != null) {
          const {start, end} = prewarmFocusRef.current.focus;
          if (end >= start) materializeSparseWindowRef.current(start, end);
        }
        return;
      }
      if (prewarmExtraBufRef.current == null || prewarmExtraBufRef.current.length < 64) {
        prewarmExtraBufRef.current = new Int32Array(NitroModules.createNativeArrayBuffer(64 * 4));
      }
      const extra = prewarmExtraBufRef.current;
      extra.fill(-1);
      let cursor = 0;
      const clampedTarget = Math.max(0, Math.min(count - 1, Math.trunc(targetIndex)));
      extra[cursor++] = clampedTarget;

      // Pin visible origin items so SlotPool never blanks the origin while prewarming the destination.
      const originViewport = mainViewportRef.current;
      if (originViewport > 0) {
        const originEngineTop = Math.max(0, lastScrollOffsetRef.current - effectivePaddingStartRef.current);
        const keepStart = Math.max(0, indexAtOffset(originEngineTop) - 1);
        const keepEnd = Math.min(count - 1, Math.max(keepStart, indexAtOffset(originEngineTop + originViewport) + 1));
        const keepLimit = Math.min(keepEnd, keepStart + 23);
        for (let i = keepStart; i <= keepLimit && cursor < extra.length; i++) {
          extra[cursor++] = i;
        }
      }

      // Pin destination glide window so all approach rows mount and measure before jumping.
      const focus = prewarmFocusRef.current?.focus;
      if (focus != null && focus.end >= focus.start) {
        const fStart = Math.max(0, Math.min(count - 1, focus.start));
        const fEnd = Math.max(fStart, Math.min(count - 1, focus.end));
        for (let i = fStart; i <= fEnd && cursor < extra.length; i++) {
          extra[cursor++] = i;
        }
      }

      if (initialReconcileBufRef.current == null) {
        initialReconcileBufRef.current = new Int32Array(NitroModules.createNativeArrayBuffer(512 * 4));
      }
      let buf = initialReconcileBufRef.current;
      let written = engine.reconcileSlots(extra.buffer, 0, buf.buffer);
      if (written < 0 && buf[7] > buf.length) {
        buf = new Int32Array(NitroModules.createNativeArrayBuffer(Math.max(buf.length * 2, buf[7] + 64) * 4));
        initialReconcileBufRef.current = buf;
        written = engine.reconcileSlots(extra.buffer, 0, buf.buffer);
      }
      if (written < 0) return;

      const deltaCount = buf[0];
      const slotCount = buf[1];
      const rangeStart = buf[2];
      const rangeEnd = buf[3];
      const layoutVersion = buf[4];
      const stickyIndex = buf[5];
      if (slotCount <= 0) return;

      const layoutVersionChanged = layoutVersion !== lastSeenLayoutVersionRef.current;
      if (layoutVersionChanged) {
        lastSeenLayoutVersionRef.current = layoutVersion;
        invalidateLayoutCache();
      }
      if (!nativeTemplateActiveRef.current) {
        slotStore.applyNativeDeltas(slotCount, buf.buffer, 8, deltaCount, readItemOffset);
        if (layoutVersionChanged) {
          slotStore.syncActiveSlotOffsets(readItemOffset, itemCountRef.current);
        }
      } else {
        packNativeTemplateAroundIndexRef.current(targetIndex);
      }
      latestRangeRef.current = {start: rangeStart, end: rangeEnd};
      committedRangeRef.current = {start: rangeStart, end: rangeEnd, layoutVersion};
      if (sparseLayoutActiveRef.current && rangeEnd >= rangeStart) {
        materializeSparseWindowRef.current(rangeStart, rangeEnd);
      }
      const totalSize = engine.getTotalSize();
      layout.setTotalSize(totalSize);
      store.set('containerSize', totalSize);
      applyStickyIndex(stickyIndex);
      bumpCommitCounter();
      if (nativeHostIdRef.current > 0) {
        syncNativeHostNow(nativeHostIdRef.current);
      }
    },
  );
  commitBindings.push(() => {
    reconcilePrewarmSlotsSyncRef.current = reconcilePrewarmSlotsSync;
  });

  const handleNativeContentSize = useStableCallback(
    stableCallbacks,
    (totalSize: number, layoutVersion: number) => {
      if (layoutVersion !== lastSeenLayoutVersionRef.current) {
        lastSeenLayoutVersionRef.current = layoutVersion;
        invalidateLayoutCache();
        layout.setTotalSize(totalSize);
        if (nativeHostEligibleRef.current && !nativeTemplateActiveRef.current) {
          if (!userWantsJsScrollRef.current && mvcpEnabledForHostRef.current) {
            const anchorShift = slotStore.measureAnchorShift(
              readItemOffset,
              itemCountRef.current,
              lastScrollOffsetRef.current - effectivePaddingStartRef.current,
            );
            if (Math.abs(anchorShift) > 0.1) {
              lastScrollOffsetRef.current = Math.max(0, lastScrollOffsetRef.current + anchorShift);
            }
          }
          if (isNativeActivelyScrolling()) {
            scheduleSlotOffsetSettleSync();
          } else {
            pendingSlotOffsetSyncRef.current = false;
            slotStore.syncActiveSlotOffsets(readItemOffset, itemCountRef.current);
          }
        }
      } else {
        layout.setTotalSize(totalSize);
      }
      store.set(
        'containerSize',
        isPrewarmingRangeRef.current || nativeTemplateActiveRef.current
          ? totalSize
          : nextContainerSize(
              store.get('containerSize'),
              totalSize,
              lastScrollOffsetRef.current - effectivePaddingStartRef.current,
              mainViewportRef.current,
            ),
      );
      if (nativeTemplateActiveRef.current && itemCountRef.current > 0) {
        if (committedRangeRef.current.end < committedRangeRef.current.start) {
          committedRangeRef.current = {start: 0, end: 0, layoutVersion};
        }
        settleInitialTargetRef.current();
        fireOnLoadIfReadyRef.current();
        maybeExpandDrawDistanceRef.current();
      }
      flushWaiters(nativeMeasureWaitersRef.current);
      updateAlignPadRef.current();
      updateEndSpaceRef.current();
      recomputeSnapOffsetsRef.current();
      const prevStickImmediate = stickImmediateRef.current;
      stickImmediateRef.current = true;
      try {
        checkEdgeCallbacksRef.current();
      } finally {
        stickImmediateRef.current = prevStickImmediate;
      }
    },
  );

  const compiledNativeTemplate = useMemo<CompiledNativeTemplate | null>(
    () => (nativeTemplateActive && nativeTemplate != null ? compileNativeTemplate(nativeTemplate) : null),
    [nativeTemplateActive, nativeTemplate],
  );
  const nativeSlotContainerTagRef = useRef(-1);
  const islandControllerRef = useRef<IslandLayerController | null>(null);
  const lastTemplateSchemaRef = useRef<string | null>(null);
  const lastTemplateDataRef = useRef<{
    items: ReadonlyArray<T>;
    dataVersion: unknown;
    schema: string;
    hostId: number;
  } | null>(null);
  const packedNativeRangeRef = useRef<PackedTemplateWindow | null>(null);
  const nativeTemplatePressRef = useRef<{
    onPress?: (index: number, action: string) => void;
    onLongPress?: (index: number, action: string) => void;
    onPressIn?: (index: number, action: string) => void;
    onPressOut?: (index: number, action: string) => void;
  }>({});
  commitBindings.push(() => {
    nativeTemplatePressRef.current = {
      onPress: nativeTemplate?.onPress,
      onLongPress: nativeTemplate?.onLongPress,
      onPressIn: nativeTemplate?.onPressIn,
      onPressOut: nativeTemplate?.onPressOut,
    };
  });
  const nativeTemplatePressForwarder = useStableCallback(
    stableCallbacks,
    (index: number, action: string) => {
      const handlers = nativeTemplatePressRef.current;
      if (action.length >= 4 && action.charCodeAt(0) === 1) {
        const kind = action.slice(1, 3);
        const payload = action.slice(4);
        if (kind === 'lp') {
          handlers.onLongPress?.(index, payload);
        } else if (kind === 'pi') {
          handlers.onPressIn?.(index, payload);
        } else if (kind === 'po') {
          handlers.onPressOut?.(index, payload);
        } else if (kind === 'ih') {
          islandControllerRef.current?.onNativeIslandPressHydrate(index, payload);
        } else if (kind === 'il') {
          islandControllerRef.current?.onNativeIslandLayout(index, payload);
        }
        return;
      }
      handlers.onPress?.(index, action);
    },
  );
  const patchTemplateFieldsImpl = useStableCallback(
    stableCallbacks,
    (patches: ReadonlyArray<NativeTemplateFieldPatch>) => {
      const hostId = nativeHostIdRef.current;
      const compiled = compiledNativeTemplate;
      if (!nativeTemplateActive || hostId <= 0 || compiled == null || patches.length === 0) {
        return;
      }
      const packed = packNativeTemplatePatches(patches, compiled);
      if (packed == null) return;
      patchNativeTemplateFields(
        hostId,
        packed.patchCount,
        packed.preserveLayout,
        packed.buffer,
      );
    },
  );
  const handleNativeDataRequest = useStableCallback(
    stableCallbacks,
    (reqStart: number, reqCount: number) => {
      const hostId = nativeHostIdRef.current;
      const compiled = compiledNativeTemplate;
      const liveItems = dataSource != null ? dataSourceLiveRef.current.view : items;
      const liveCount = itemCountRef.current;
      if (
        !nativeTemplateActive ||
        hostId <= 0 ||
        compiled == null ||
        nativeTemplate == null ||
        liveCount <= 0
      ) {
        return;
      }
      const start = Math.max(0, Math.min(liveCount - 1, Math.trunc(reqStart)));
      const count = Math.min(
        liveCount - start,
        Math.max(1, Math.min(2048, Math.trunc(reqCount))),
      );
      if (count <= 0) return;
      const buf = packNativeTemplateChunk(liveItems, start, count, compiled, nativeTemplate);
      setNativeTemplateData(hostId, start, count, liveCount, false, buf);
      packedNativeRangeRef.current = {start, end: start + count, packets: 1};
    },
  );

  const packNativeTemplateAroundIndex = useStableCallback(
    stableCallbacks,
    (centerIndex: number) => {
      const hostId = nativeHostIdRef.current;
      const compiled = compiledNativeTemplate;
      const liveItems = dataSource != null ? dataSourceLiveRef.current.view : items;
      const liveCount = itemCountRef.current;
      if (
        !nativeTemplateActive ||
        hostId <= 0 ||
        compiled == null ||
        nativeTemplate == null ||
        liveCount <= 0
      ) {
        return;
      }
      const range = packedNativeRangeRef.current;
      if (
        dataSource == null &&
        range != null &&
        range.start <= Math.max(0, centerIndex - TEMPLATE_JUMP_MARGIN) &&
        range.end >= Math.min(liveCount, centerIndex + TEMPLATE_JUMP_MARGIN + 1)
      ) {
        return;
      }
      const tailWindow = liveCount > 2048 ? 192 : 128;
      const start = Math.max(0, Math.min(centerIndex - 64, liveCount - tailWindow));
      const end = Math.min(liveCount, centerIndex + 192);
      const count = end - start;
      if (count <= 0) return;
      const buf = packNativeTemplateChunk(liveItems, start, count, compiled, nativeTemplate);
      setNativeTemplateData(hostId, start, count, liveCount, false, buf);
      packedNativeRangeRef.current = {start, end, packets: 1};
    },
  );
  const packNativeTemplateAroundIndexRef = useRef(packNativeTemplateAroundIndex);
  commitBindings.push(() => {
    packNativeTemplateAroundIndexRef.current = packNativeTemplateAroundIndex;
  });

  const attachNativeSlotContainerView = useStableCallback(
    stableCallbacks,
    (view: View | null) => {
      if (view == null) {
        nativeSlotContainerTagRef.current = -1;
        return;
      }
      const tag = findNodeHandle(view);
      if (tag != null && tag > 0) {
        nativeSlotContainerTagRef.current = tag;
        const hostId = nativeHostIdRef.current;
        if (hostId > 0 && nativeTemplateActiveRef.current) {
          attachNativeSlotContainer(hostId, tag, resolvedColumns, crossAxisGap);
        }
      }
    },
  );

  const syncNativeTemplateBindings = useStableCallback(stableCallbacks, () => {
    const hostId = nativeHostIdRef.current;
    if (!nativeTemplateActive || compiledNativeTemplate == null || nativeTemplate == null) {
      if (lastTemplateSchemaRef.current != null && hostId > 0) {
        clearNativeTemplate(hostId);
      }
      lastTemplateSchemaRef.current = null;
      lastTemplateDataRef.current = null;
      packedNativeRangeRef.current = null;
      return;
    }
    if (hostId <= 0) return;

    const schemaJson = compiledNativeTemplate.schemaJson;
    if (lastTemplateSchemaRef.current !== schemaJson || lastTemplateDataRef.current?.hostId !== hostId) {
      setNativeTemplateSchema(hostId, schemaJson);
      lastTemplateSchemaRef.current = schemaJson;
    }
    if (nativeSlotContainerTagRef.current > 0) {
      attachNativeSlotContainer(hostId, nativeSlotContainerTagRef.current, resolvedColumns, crossAxisGap);
    }
    if (
      compiledNativeTemplate.hasIslands ||
      nativeTemplate.onPress != null ||
      nativeTemplate.onLongPress != null ||
      nativeTemplate.onPressIn != null ||
      nativeTemplate.onPressOut != null
    ) {
      setNativePressHandler(hostId, nativeTemplatePressForwarder);
    }
    setNativeDataRequestHandler(hostId, handleNativeDataRequest);
  });

  const syncNativeTemplateEffect = useStableCallback(stableCallbacks, () => {
    const hostId = nativeHostIdRef.current;
    if (hostId <= 0 || !nativeTemplateActive || compiledNativeTemplate == null || nativeTemplate == null) {
      return;
    }
    const schemaJson = compiledNativeTemplate.schemaJson;
    const prev = lastTemplateDataRef.current;
    if (
      prev != null &&
      prev.items === items &&
      Object.is(prev.dataVersion, dataVersion) &&
      prev.schema === schemaJson &&
      prev.hostId === hostId
    ) {
      return;
    }
    lastTemplateDataRef.current = {items, dataVersion, schema: schemaJson, hostId};
    if (itemCount <= 0) {
      packedNativeRangeRef.current = null;
      return;
    }

    if (
      prev != null &&
      !dataAnalysis.versionChanged &&
      prev.schema === schemaJson &&
      prev.hostId === hostId &&
      prev.items.length > 0 &&
      itemCount > prev.items.length
    ) {
      const prevLen = prev.items.length;
      const delta = itemCount - prevLen;
      if (
        dataSource == null &&
        items[delta] === prev.items[0] &&
        detectFastArraySplice(prev.items, items)?.index === 0
      ) {
        shiftNativeTemplateData(hostId, delta, itemCount);
        const packCount = Math.min(delta, 256);
        const buf = packNativeTemplateChunk(items, 0, packCount, compiledNativeTemplate, nativeTemplate);
        setNativeTemplateData(hostId, 0, packCount, itemCount, false, buf);
        const range = packedNativeRangeRef.current;
        packedNativeRangeRef.current =
          range != null && range.start === 0 && packCount === delta &&
          range.packets < TEMPLATE_WINDOW_PACKETS
            ? {start: 0, end: range.end + delta, packets: range.packets + 1}
            : {start: 0, end: packCount, packets: 1};
        return;
      }
      if (dataAnalysis.firstChanged >= prevLen && items[prevLen - 1] === prev.items[prevLen - 1]) {
        const range = packedNativeRangeRef.current;
        const packStart =
          range != null && range.end < prevLen && itemCount - range.end <= TEMPLATE_JUMP_MARGIN &&
          range.packets < TEMPLATE_WINDOW_PACKETS
            ? range.end
            : Math.max(prevLen, itemCount - 256);
        const packCount = itemCount - packStart;
        if (packCount > 0) {
          const buf = packNativeTemplateChunk(
            items,
            packStart,
            packCount,
            compiledNativeTemplate,
            nativeTemplate,
          );
          setNativeTemplateData(hostId, packStart, packCount, itemCount, false, buf);
        }
        packedNativeRangeRef.current =
          range != null && range.end === packStart && range.packets < TEMPLATE_WINDOW_PACKETS
            ? {start: range.start, end: itemCount, packets: range.packets + 1}
            : {start: packStart, end: itemCount, packets: 1};
        return;
      }
    }

    const WINDOW_SLICE = 256;
    if (itemCount <= WINDOW_SLICE) {
      const buf = packNativeTemplateChunk(items, 0, itemCount, compiledNativeTemplate, nativeTemplate);
      setNativeTemplateData(hostId, 0, itemCount, itemCount, true, buf);
      packedNativeRangeRef.current = {start: 0, end: itemCount, packets: 1};
      return;
    }

    const startAtEnd = Boolean(alignItemsAtEnd || initialScrollAtEnd || maintainScrollAtEnd);
    const initIdx = initialTargetRef.current?.index;
    if (startAtEnd) {
      const tailStart = Math.max(0, itemCount - WINDOW_SLICE);
      const tailCount = itemCount - tailStart;
      const tailBuf = packNativeTemplateChunk(
        items,
        tailStart,
        tailCount,
        compiledNativeTemplate,
        nativeTemplate,
      );
      setNativeTemplateData(hostId, tailStart, tailCount, itemCount, true, tailBuf);
      packedNativeRangeRef.current = {start: tailStart, end: itemCount, packets: 1};
      return;
    }
    if (initIdx != null && initIdx >= WINDOW_SLICE) {
      const start = Math.max(0, Math.min(itemCount - WINDOW_SLICE, initIdx - 64));
      const count = Math.min(WINDOW_SLICE, itemCount - start);
      const initBuf = packNativeTemplateChunk(items, start, count, compiledNativeTemplate, nativeTemplate);
      setNativeTemplateData(hostId, start, count, itemCount, true, initBuf);
      packedNativeRangeRef.current = {start, end: start + count, packets: 1};
      return;
    }
    const headBuf = packNativeTemplateChunk(items, 0, WINDOW_SLICE, compiledNativeTemplate, nativeTemplate);
    setNativeTemplateData(hostId, 0, WINDOW_SLICE, itemCount, true, headBuf);
    packedNativeRangeRef.current = {start: 0, end: WINDOW_SLICE, packets: 1};
  });

  const userWantsJsScroll = userOnScroll != null || scrollOffsetSharedValue != null;
  const userWantsJsScrollRef = useRef(userWantsJsScroll);
  const mvcpEnabledForHostRef = useRef(mvcpEnabled);
  commitBindings.push(() => {
    userWantsJsScrollRef.current = userWantsJsScroll;
    mvcpEnabledForHostRef.current = mvcpEnabled;
  });
  const stickyConfigBufRef = useRef<Int32Array<ArrayBuffer> | null>(null);
  const lastSyncedHostDataRef = useRef<{
    items: ReadonlyArray<T>;
    dataVersion: unknown;
    paddingStart: number;
    mainAxisGap: number;
    drawDistance: number;
    awaitingScroll?: boolean;
  } | null>(null);

  const syncNativeHostConfig = useStableCallback(stableCallbacks, () => {
    if (!nativeHostEligible) return;
    const engine = engineRef.current;
    if (engine == null) return;
    const currentPaddingStart = effectivePaddingStartRef.current;
    engine.configureSlots(MAX_PARKED_CELLS, mainAxisGap, currentPaddingStart);
    const len = stickyIndices.length;
    if (len > 0) {
      if (stickyConfigBufRef.current == null || stickyConfigBufRef.current.length !== len) {
        stickyConfigBufRef.current = new Int32Array(NitroModules.createNativeArrayBuffer(len * 4));
      }
      for (let i = 0; i < len; i++) stickyConfigBufRef.current[i] = stickyIndices[i];
      engine.setStickyConfig(
        stickyConfigBufRef.current.buffer,
        stickyOffset,
        stickySize ?? stickyOverlaySizeRef.current,
      );
    } else {
      engine.setStickyConfig(emptyNativeBuffer(), stickyOffset, 0);
    }
    engine.setMvcpConfig(
      mvcpEnabled,
      mvcpAnchor === 'end' ? (mvcpDataEnabled ? -3 : -4) : (mvcpDataEnabled ? -1 : -2),
    );

    const prevSynced = lastSyncedHostDataRef.current;
    const geometryChanged =
      prevSynced != null &&
      (prevSynced.paddingStart !== currentPaddingStart || prevSynced.mainAxisGap !== mainAxisGap);
    const dataChanged =
      prevSynced != null &&
      (prevSynced.items !== items || !Object.is(prevSynced.dataVersion, dataVersion));
    const drawDistanceChanged =
      prevSynced != null && prevSynced.drawDistance !== effectiveDrawDistance;
    lastSyncedHostDataRef.current = {
      items,
      dataVersion,
      paddingStart: currentPaddingStart,
      mainAxisGap,
      drawDistance: effectiveDrawDistance,
    };

    const hostId = nativeHostIdRef.current;
    if (hostId > 0) {
      setNativeHostMvcpEnabled(hostId, mvcpEnabled);
      setNativeHostRenderOptions(
        hostId,
        resolvedHideItemsUntilMeasured,
        resolvedPreventBlankingMaxHoldMs,
      );
      if (dataChanged || geometryChanged) {
        if (nativeTemplateActiveRef.current && dataChanged && !geometryChanged) {
          lastDataRemappedRef.current = false;
          lastInPlaceFixedUpdateRef.current = false;
          nativeCarriedInPlaceRef.current = null;
        } else if (lastDataRemappedRef.current && !geometryChanged) {
          lastDataRemappedRef.current = false;
          lastInPlaceFixedUpdateRef.current = false;
          nativeCarriedInPlaceRef.current = null;
          syncNativeHostNow(hostId);
        } else if (lastInPlaceFixedUpdateRef.current && !geometryChanged) {
          lastInPlaceFixedUpdateRef.current = false;
          nativeCarriedInPlaceRef.current = null;
          slotStore.bumpAllActiveSlots(readItemOffset);
          syncNativeHostNow(hostId);
        } else if (
          nativeCarriedInPlaceRef.current != null &&
          !nativeCarriedInPlaceRef.current.engineUpdated &&
          !geometryChanged
        ) {
          const carried = nativeCarriedInPlaceRef.current;
          nativeCarriedInPlaceRef.current = null;
          lastInPlaceFixedUpdateRef.current = false;
          slotStore.bumpItemsInRange(carried.first, carried.last, carried.previous, items);
          if (Platform.OS !== 'android') {
            syncNativeHostNow(hostId);
          }
        } else {
          lastInPlaceFixedUpdateRef.current = false;
          nativeCarriedInPlaceRef.current = null;
          const command = pendingScrollCommandRef.current;
          if (
            Platform.OS === 'ios' && command != null && dataChanged && !geometryChanged &&
            dataAnalysis.keysChanged && !dataAnalysis.versionChanged && !mvcpEnabled &&
            !nativeTemplateActiveRef.current &&
            itemCount > 0 && mainViewportRef.current > 0 &&
            Date.now() - command.time <= SCROLL_COMMAND_ECHO_MAX_AGE_MS &&
            Math.abs(command.target - lastScrollOffsetRef.current) <= 0.5
          ) {
            const offset = command.target - currentPaddingStart;
            engine.setScrollOffset(offset);
            reconcilePrewarmSlotsSyncRef.current(indexAtOffset(Math.max(0, offset)));
            const synced = lastSyncedHostDataRef.current;
            synced.awaitingScroll = true;
            void waitForLayoutPass().then(() => {
              synced.awaitingScroll = false;
              if (
                nativeHostIdRef.current === hostId && engineRef.current === engine &&
                lastSyncedHostDataRef.current === synced
              ) {
                notifyNativeHostDataCommit(hostId, currentPaddingStart, mainAxisGap);
              }
            });
            return;
          }
          notifyNativeHostDataCommit(hostId, currentPaddingStart, mainAxisGap);
          if (lastDataRemappedRef.current) {
            lastDataRemappedRef.current = false;
          } else {
            if (!userWantsJsScrollRef.current && mvcpEnabledForHostRef.current && !nativeTemplateActiveRef.current) {
              const anchorShift = slotStore.measureAnchorShift(
                readItemOffset,
                itemCount,
                lastScrollOffsetRef.current - effectivePaddingStartRef.current,
              );
              if (Math.abs(anchorShift) > 0.1) {
                lastScrollOffsetRef.current = Math.max(0, lastScrollOffsetRef.current + anchorShift);
              }
            }
            slotStore.bumpAllActiveSlots(readItemOffset);
          }
        }
      } else if (drawDistanceChanged) {
        if (!nativeTemplateActiveRef.current && effectiveDrawDistance > 0) {
          const target = prewarmFocusRef.current?.targetIndex;
          if (isPrewarmingRangeRef.current && target != null) {
            reconcilePrewarmSlotsSyncRef.current(target);
            return;
          }
          reconcileInitialSlotsSyncRef.current(engine, true);
        }
        syncNativeHostNow(hostId);
      }
    }
  });

  const attachNativeHostEffect = useStableCallback(stableCallbacks, () => {
    const cleanup = attachNativeHostSession(
      nativeHostEligible,
      engineRef.current,
      scrollRef,
      nativeHostIdRef,
      isHorizontal,
      userWantsJsScrollRef,
      mvcpEnabledForHostRef,
      handleNativeSlotRebinds,
      handleNativeContentSize,
      imagePrefetcherRef,
    );
    if (nativeHostEligible && engineRef.current != null) {
      if (nativeHostIdRef.current > 0) {
        setNativeHostRenderOptions(
          nativeHostIdRef.current,
          resolvedHideItemsUntilMeasured,
          resolvedPreventBlankingMaxHoldMs,
        );
      }
      reconcileInitialSlotsSync(engineRef.current);
    }
    return cleanup;
  });

  const syncUserScrollEffect = useStableCallback(stableCallbacks, () => {
    if (nativeHostIdRef.current > 0) {
      setNativeHostUserHasOnScroll(nativeHostIdRef.current, userWantsJsScroll);
    }
  });
  useEffect(syncUserScrollEffect, [syncUserScrollEffect, userWantsJsScroll]);

  const scrollIndexIntoViewImpl = useStableCallback(
    stableCallbacks,
    (index: number, animated: boolean, viewOffset: number): Promise<void> => {
      if (index < 0 || index >= itemCount) return Promise.resolve();
      const viewportMain = mainViewportRef.current;
      ensureLayout(index);
      const itemTop = effectivePaddingStartRef.current + readItemOffset(index);
      const itemBottom = itemTop + readItemSize(index);
      const visibleTop = lastScrollOffsetRef.current + viewOffset;
      const visibleBottom =
        lastScrollOffsetRef.current + viewportMain - contentInsetBottomRef.current;
      if (itemTop >= visibleTop && itemBottom <= visibleBottom) {
        return Promise.resolve();
      }
      const alignToEnd = itemBottom > visibleBottom && itemTop >= visibleTop;
      return scrollToIndexPrecisely({
        index,
        animated,
        viewPosition: alignToEnd ? 1 : 0,
        viewOffset: alignToEnd ? contentInsetBottomRef.current : viewOffset,
      });
    },
  );

  const cancelScrollImpl = useStableCallback(stableCallbacks, () => {
    beginScrollCommand();
    isPrewarmingRangeRef.current = false;
    lastPrewarmRangeRef.current = null;
    prewarmFocusRef.current = null;
    cancelFlingPrewarm();
    setPrewarmRangeTracked(null);
    endProgrammaticAnimatedScroll();
    scrollToNativeOffset(scrollRef.current, lastScrollOffsetRef.current, isHorizontalRef.current, false);
  });

  const anchorVisibleContentImpl = useStableCallback(stableCallbacks, () => {
    if (itemCountRef.current <= 0) return null;
    const engineOffset = lastScrollOffsetRef.current - effectivePaddingStartRef.current;
    captureMvcpAnchor(engineOffset);
    let anchorIndex = mvcpStateRef.current.anchor?.index ?? -1;
    if (anchorIndex < 0 || anchorIndex >= itemCountRef.current) {
      const r = latestRangeRef.current;
      const low = Math.max(0, r.start);
      const high = Math.min(itemCountRef.current - 1, r.end);
      if (high >= low) {
        if (mvcpResolvedRef.current.anchor === 'end') {
          const vpEnd = engineOffset + Math.max(1, mainViewportRef.current);
          let i = high;
          while (i > low && readItemOffset(i) >= vpEnd) i--;
          anchorIndex = i;
        } else {
          let i = low;
          while (i < high && readItemOffset(i) + readItemSize(i) <= engineOffset) i++;
          anchorIndex = i;
        }
      } else {
        anchorIndex = Math.max(0, Math.min(itemCountRef.current - 1, indexAtOffset(Math.max(0, engineOffset))));
      }
    }
    if (anchorIndex < 0 || anchorIndex >= itemCountRef.current) return null;
    const key =
      dataSource != null
        ? dataSource.getKey(anchorIndex)
        : keyExtractor != null
          ? keyExtractor(items[anchorIndex], anchorIndex)
          : String(anchorIndex);
    const viewOffset = readItemOffset(anchorIndex) + effectivePaddingStartRef.current - lastScrollOffsetRef.current;
    const engine = engineRef.current;
    if (engine != null && nativeHostEligibleRef.current && mvcpStateRef.current.enabled) {
      engine.setMvcpConfig(true, anchorIndex);
    }
    return {key, index: anchorIndex, viewOffset};
  });

  const handleCtxRef = useRef<HandleCtx<T> | null>(null);
  if (handleCtxRef.current == null) {
    handleCtxRef.current = {} as HandleCtx<T>;
  }
  commitBindings.push(() => {
    Object.assign(handleCtxRef.current!, {
      columnLayout,
      resolvedColumns,
      crossPadding,
      mainAxisGap,
      items,
      dataSource,
      itemCount,
      keyExtractor,
      effectivePaddingStartRef,
      engineRef: hybridRef,
      scrollRef,
      typeIdMapRef,
      viewportSizeRef,
      crossViewportRef,
      isHorizontalRef,
      lastScrollOffsetRef,
      contentInsetBottomRef,
      isPrewarmingRangeRef,
      lastPrewarmRangeRef,
      animatedScrollResolverRef,
      checkEdgeCallbacksRef,
      readItemOffset,
      readItemSize,
      ensureLayout,
      readTotalSize,
      beginScrollCommand,
      trackScrollCommand,
      resolveScrollCommand,
      cancelFlingPrewarm,
      setPrewarmRangeTracked,
      scrollToAbsoluteOffset,
      scrollToOffsetImpl: sti.toOffset,
      scrollToIndexPrecisely,
      scrollToEndPrecisely,
      cancelScrollImpl,
      anchorVisibleContentImpl,
      scrollIndexIntoViewImpl,
      patchTemplateFieldsImpl,
    } satisfies HandleCtx<T>);
  });
  const imperativeHandleRef = useRef<NitroListHandle | null>(null);
  if (imperativeHandleRef.current == null) {
    imperativeHandleRef.current = createNitroListHandle(handleCtxRef.current);
  }
  useImperativeHandle(ref, () => imperativeHandleRef.current as NitroListHandle, []);

  const alwaysRenderKeysJoined = alwaysRender?.keys != null ? alwaysRender.keys.join('\0') : '';
  const alwaysRenderKeyIndices = useMemo<number[] | null>(() => {
    const keys = alwaysRender?.keys;
    if (keys == null || keys.length === 0 || keyExtractor == null) return null;
    const wanted = new Set(keys);
    const found: number[] = [];
    for (let i = 0; i < items.length && found.length < wanted.size; i++) {
      if (wanted.has(keyExtractor(items[i], i))) found.push(i);
    }
    return found;
  }, [alwaysRenderKeysJoined, items, dataVersion, hasKeyExtractor]);

  const attachedRangeCallbackRef = useRef<typeof handleRangeChange | null>(null);
  useLayoutEffect(() => {
    let engine = engineRef.current;
    const first = engine == null;
    if (engine == null) {
      engine = createNitroListEngine();
      engineRef.current = engine;
      reportedMemoryCountRef.current = 0;
      nativeMeasurementRevisionRef.current = null;
      itemTypes.forgetSent();
    }
    engine.setSparseMode(sparseLayoutActive);
    const dataKeyChanged = !first && !Object.is(layoutDataKeyRef.current, dataKey);
    if (dataKeyChanged) {
      layoutDataKeyRef.current = dataKey;
      beginScrollCommand();
      cancelPendingStickToEnd();
      cancelFlingPrewarm();
      measurement.cancelPending();
      mvcpStateRef.current.anchor = null;
      estimateDriftStatsRef.current = null;
      itemTypes.forgetSent();
      itemTypes.forgetSeeds();
      sparseFixedResolvedRef.current.clear();
      const nextTarget = resolveInitialTarget();
      initialTargetRef.current = nextTarget;
      setInitialRevealPending(nextTarget.settled === false);
    }
    const alreadyCommittedDataSource =
      !first &&
      !dataKeyChanged &&
      dataSource != null &&
      dataSourceCommittedRevRef.current.source === dataSource &&
      dataSourceCommittedRevRef.current.revision === dataSourceLiveRef.current.revision;
    const follows =
      !first && !dataKeyChanged && cellBridgeRef.current.followIndex >= 0 && stickToEndRef.current.wasAtEnd;
    stickImmediateRef.current = follows;
    inDataLayoutEffectRef.current = true;
    try {
      if (alreadyCommittedDataSource) {
        previousItemsRef.current = items;
        previousDataVersionRef.current = dataVersion;
        previousDataKeyRef.current = dataKey;
      } else {
        onDataMaybeChanged();
        if (dataSource != null) {
          dataSourceCommittedRevRef.current = {
            source: dataSource,
            revision: dataSourceLiveRef.current.revision,
          };
        }
      }
      if (pendingSizesRef.current.count > 0) flushPendingItemSizes();
      store.set('dataItems', items as ReadonlyArray<unknown>);
    } finally {
      inDataLayoutEffectRef.current = false;
      stickImmediateRef.current = false;
    }
    if (first) {
      attachEngineRef.current(engine);
      rearmMountedCells(0);
    } else if (dataKeyChanged) {
      const target = initialTargetRef.current;
      if (target == null || target.settled) {
        scrollToAbsoluteOffset(0, false);
        applyScrollOffsetSync(0 - effectivePaddingStartRef.current);
      } else {
        applyScrollOffsetSync(Math.max(0, target.offset - effectivePaddingStartRef.current));
        settleInitialTargetRef.current();
      }
      rearmMountedCells(0);
    }
    itemTypes.seedTypeMeans();
  }, [items, dataVersion, dataKey, measurementRevision, itemCount, estimatedItemSize,
    effectiveDrawDistance, isHorizontal, resolvedColumns, columnLayout,
    onDataMaybeChanged, itemTypes, rearmMountedCells]);

  const applyDataSourceBatch = useStableCallback(
    stableCallbacks,
    (source: NitroListDataSource<T>, batch: DataSourceMutationBatch) => {
      const engine = engineRef.current;
      if (engine == null || dataSourceLiveRef.current.source !== source) return;
      const prevLen = dataSourceLiveRef.current.length;
      const prevRev = dataSourceLiveRef.current.revision;
      const validated = validateDataSourceBatch(
        batch,
        prevRev,
        prevLen,
        source.getLength(),
        source.getRevision(),
      );
      if (validated.valid && validated.operations.length === 0) {
        dataSourceLiveRef.current.revision = validated.revision;
        dataSourceCommittedRevRef.current = {source, revision: validated.revision};
        return;
      }

      const nextLen = validated.length;
      const nextRev = validated.revision;
      const nextView = createDataSourceArrayView(source, nextLen, nextRev);
      const {buffer, opCount} = packMutationOps(
        validated.operations,
        nextLen,
        mutationOpsCacheRef.current,
      );
      if (opCount <= 0) return;

      const mvcpAnchorBefore =
        !validated.isReset && mvcpStateRef.current.enabled && mvcpResolvedRef.current.data
          ? mvcpStateRef.current.anchor
          : null;
      const anchorIndexForEngine =
        !nativeHostEligibleRef.current && mvcpAnchorBefore != null ? mvcpAnchorBefore.index : -1;

      sparseFixedResolvedRef.current.clear();
      itemTypes.forgetSent();
      invalidateLayoutCache();
      const anchorDeltaDp = engine.applyMutations(
        buffer.buffer,
        nextLen,
        ++nativeDataRevisionRef.current,
        anchorIndexForEngine,
      );

      dataSourceLiveRef.current = {source, revision: nextRev, length: nextLen, view: nextView};
      dataSourceCommittedRevRef.current = {source, revision: nextRev};
      itemCountRef.current = nextLen;
      previousItemsRef.current = nextView;
      if (nativeSlotsCtxRef.current != null) {
        nativeSlotsCtxRef.current.items = nextView as ReadonlyArray<unknown>;
        nativeSlotsCtxRef.current.itemCount = nextLen;
      }
      if (dataChangeCtxRef.current != null) {
        dataChangeCtxRef.current.items = nextView;
      }
      if (itemTypesCtxRef.current != null) {
        itemTypesCtxRef.current.items = nextView;
        itemTypesCtxRef.current.itemCount = nextLen;
      }
      if (measurementCtxRef.current != null) {
        measurementCtxRef.current.items = nextView;
      }

      const totalSize = engine.getTotalSize();
      layout.setTotalSize(totalSize);
      store.set(
        'containerSize',
        nextContainerSize(
          store.get('containerSize'),
          totalSize,
          lastScrollOffsetRef.current - effectivePaddingStartRef.current,
          mainViewportRef.current,
        ),
      );
      updateAlignPadRef.current();

      if (mvcpAnchorBefore != null) {
        const nextAnchorIdx = transformIndexThroughOps(
          mvcpAnchorBefore.index,
          prevLen,
          validated.operations,
        );
        if (nextAnchorIdx >= 0 && nextAnchorIdx < nextLen) {
          const offsetAfter =
            readItemOffset(nextAnchorIdx) +
            (mvcpResolvedRef.current.anchor === 'end' ? readItemSize(nextAnchorIdx) : 0);
          mvcpStateRef.current.anchor = {
            index: nextAnchorIdx,
            key: source.getKey(nextAnchorIdx),
            offset: offsetAfter,
          };
          if (!nativeHostEligibleRef.current && Math.abs(anchorDeltaDp) > MVCP_POSITION_EPSILON) {
            applyMvcpCorrectionRef.current(anchorDeltaDp, false);
          }
        } else {
          mvcpStateRef.current.anchor = null;
        }
      } else if (validated.isReset) {
        mvcpStateRef.current.anchor = null;
      }

      viewableMapRef.current = new Map();
      pendingMapRef.current = new Map();
      isPrewarmingRangeRef.current = false;
      lastPrewarmRangeRef.current = null;
      cancelFlingPrewarm();
      setPrewarmRangeTracked(null);
      lastViewabilityEvalRef.current = {
        offset: Number.NaN,
        start: -1,
        end: -2,
        layoutVersion: -1,
      };
      if (viewabilityTimerRef.current != null) {
        clearTimeout(viewabilityTimerRef.current);
        viewabilityTimerRef.current = null;
      }

      const emptyFlipped = (prevLen === 0) !== (nextLen === 0);
      if (nativeHostEligibleRef.current) {
        const hostId = nativeHostIdRef.current;
        if (nativeTemplateActiveRef.current && hostId > 0 && compiledNativeTemplate != null && nativeTemplate != null) {
          const singleOp =
            !validated.isReset && validated.operations.length === 1
              ? validated.operations[0]
              : null;
          if (singleOp != null && singleOp.type === 'splice' && singleOp.index === 0) {
            const delta = singleOp.insertCount - singleOp.deleteCount;
            shiftNativeTemplateData(hostId, delta, nextLen);
            if (singleOp.insertCount > 0) {
              const packCount = Math.min(singleOp.insertCount, 1024);
              const buf = packNativeTemplateChunk(
                nextView,
                0,
                packCount,
                compiledNativeTemplate,
                nativeTemplate,
              );
              setNativeTemplateData(hostId, 0, packCount, nextLen, false, buf);
            }
          } else if (singleOp != null && singleOp.type === 'update') {
            const updStart = Math.max(0, Math.min(nextLen - 1, singleOp.index));
            const updCount = Math.min(nextLen - updStart, Math.max(1, Math.min(2048, singleOp.count)));
            const vis = latestRangeRef.current;
            const inActiveWindow =
              vis.end >= vis.start &&
              updStart <= vis.end + 16 &&
              updStart + updCount >= vis.start - 16;
            if (updCount > 0 && updCount <= 16 && inActiveWindow) {
              const patches: NativeTemplateFieldPatch[] = [];
              for (let k = 0; k < updCount; k++) {
                const idx = updStart + k;
                const item = nextView[idx];
                if (item != null) {
                  patches.push({
                    index: idx,
                    fields: nativeTemplate.extractFields(item, idx),
                    layout: singleOp.layout === 'invalidate' ? 'invalidate' : 'preserve',
                  });
                }
              }
              const packed = packNativeTemplatePatches(patches, compiledNativeTemplate);
              if (packed != null) {
                patchNativeTemplateFields(
                  hostId,
                  packed.patchCount,
                  packed.preserveLayout,
                  packed.buffer,
                );
              }
            } else if (updCount > 0) {
              const buf = packNativeTemplateChunk(
                nextView,
                updStart,
                updCount,
                compiledNativeTemplate,
                nativeTemplate,
              );
              setNativeTemplateData(hostId, updStart, updCount, nextLen, false, buf);
              syncNativeHostNow(hostId);
            }
          } else {
            const anchorCenter = Math.max(0, Math.min(nextLen - 1, latestRangeRef.current.start));
            const winStart = nextLen <= 1024 ? 0 : Math.max(0, anchorCenter - 256);
            const winCount = Math.min(nextLen - winStart, 1024);
            if (winCount > 0) {
              const buf = packNativeTemplateChunk(
                nextView,
                winStart,
                winCount,
                compiledNativeTemplate,
                nativeTemplate,
              );
              setNativeTemplateData(hostId, winStart, winCount, nextLen, true, buf);
            }
            syncNativeHostNow(hostId);
          }
          if (singleOp != null && singleOp.type === 'splice' && singleOp.index === 0) {
            syncNativeHostNow(hostId);
          }
        } else {
          slotStore.applyMutations(validated.operations, nextLen, readItemOffset);
          if (hostId > 0) {
            syncNativeHostNow(hostId);
          }
        }
        if (emptyFlipped) {
          setDataSourceState({source, revision: nextRev, length: nextLen, view: nextView});
        }
      } else {
        for (const record of cellBridgeRef.current.cells) {
          if (validated.isReset) {
            record.rearm = true;
            record.raw = -1;
          } else if (record.identity != null) {
            const curIdx = record.identity.index;
            let invalidated = false;
            for (const op of validated.operations) {
              if (
                op.type === 'update' &&
                op.layout === 'invalidate' &&
                curIdx >= op.index &&
                curIdx < op.index + op.count
              ) {
                invalidated = true;
                break;
              }
            }
            const nextIdx = transformIndexThroughOps(curIdx, prevLen, validated.operations);
            if (nextIdx < 0 || invalidated) {
              record.rearm = true;
              record.raw = -1;
            }
          }
        }
        store.set('dataItems', nextView as ReadonlyArray<unknown>);
        applyScrollOffsetSync(lastScrollOffsetRef.current - effectivePaddingStartRef.current);
        setDataSourceState({source, revision: nextRev, length: nextLen, view: nextView});
      }

      if (
        maintainScrollAtEnd &&
        stickToEndRef.current.wasAtEnd &&
        nextLen > prevLen &&
        !validated.isReset
      ) {
        const endAnimated =
          typeof maintainScrollAtEnd === 'object' ? maintainScrollAtEnd.animated === true : false;
        void scrollToEndPrecisely(endAnimated);
      }
      evaluateViewabilityRef.current();
      checkEdgeCallbacksRef.current();
    },
  );

  useEffect(() => {
    if (dataSource == null) return;
    const liveRev = dataSource.getRevision();
    const liveLen = Math.max(0, Math.trunc(dataSource.getLength()));
    if (
      liveRev !== dataSourceLiveRef.current.revision ||
      liveLen !== dataSourceLiveRef.current.length
    ) {
      applyDataSourceBatch(dataSource, {
        previousRevision: dataSourceLiveRef.current.revision,
        revision: liveRev,
        previousLength: dataSourceLiveRef.current.length,
        length: liveLen,
        operations: [{type: 'reset'}],
      });
    }
    return dataSource.subscribe((batch) => {
      applyDataSourceBatch(dataSource, batch);
    });
  }, [dataSource, applyDataSourceBatch]);
  useLayoutEffect(syncNativeHostConfig, [
    syncNativeHostConfig,
    nativeHostEligible,
    items,
    dataVersion,
    dataKey,
    itemCount,
    effectiveDrawDistance,
    mainAxisGap,
    paddingStart,
    headerSize,
    stickyIndices,
    stickyOffset,
    stickySize,
    mvcpEnabled,
    mvcpAnchor,
    resolvedHideItemsUntilMeasured,
    resolvedPreventBlankingMaxHoldMs,
    slotStore,
  ]);
  useLayoutEffect(attachNativeHostEffect, [
    attachNativeHostEffect,
    nativeHostEligible,
    isHorizontal,
    scrollDriverKey,
    handleNativeSlotRebinds,
    handleNativeContentSize,
  ]);
  useLayoutEffect(syncNativeTemplateBindings, [
    syncNativeTemplateBindings,
    nativeHostEligible,
    isHorizontal,
    scrollDriverKey,
    nativeTemplateActive,
    compiledNativeTemplate,
    resolvedColumns,
    crossAxisGap,
  ]);
  useLayoutEffect(syncNativeTemplateEffect, [
    syncNativeTemplateEffect,
    nativeHostEligible,
    isHorizontal,
    scrollDriverKey,
    nativeTemplateActive,
    compiledNativeTemplate,
    items,
    dataVersion,
    itemCount,
  ]);
  useLayoutEffect(() => {
    const engine = engineRef.current;
    if (engine == null || attachedRangeCallbackRef.current === handleRangeChange) return;
    attachedRangeCallbackRef.current = handleRangeChange;
    engine.onRangeChange = handleRangeChange;
  }, [handleRangeChange]);
  const detachEngine = useStableCallback(stableCallbacks, () => {
    const engine = engineRef.current;
    engineRef.current = null;
    attachedRangeCallbackRef.current = null;
    attachEngineRef.current(null);
    if (engine != null) {
      engine.onRangeChange = undefined;
      engine.dispose();
    }
  });
  useLayoutEffect(() => detachEngine, [detachEngine]);

  const anchoredEndSpaceAnchor =
    anchoredEndSpace != null ? Math.trunc(anchoredEndSpace.anchorIndex) : null;
  const UiThread = uiValues != null ? loadUiThread() : null;
  const scrollProps: NitroListRenderScrollComponentProps = {
    ref: scrollRef,
    horizontal: isHorizontal,
    snapToOffsets: snapOffsets,
    onScroll: handleOuterScroll,
    onScrollBeginDrag: handleScrollBeginDrag,
    onScrollEndDrag: handleScrollEndDrag,
    onMomentumScrollBegin: handleMomentumScrollBegin,
    onMomentumScrollEnd: handleMomentumScrollEnd,
    onLayout: handleOuterLayout,
    scrollEventThrottle:
      experimentalUiThreadScroll === true || NitroListDevFlags.jsScrollEventThrottle1
        ? 1
        : nativeHostEligible && !userWantsJsScroll && renderScrollComponent == null && Platform.OS === 'ios'
          ? 1_000_000_000
          : 16,
    contentContainerStyle,
    contentOffset: scrollMountOffset,
    maintainVisibleContentPosition: mvcpEnabled && !nativeHostEligible ? MVCP_SCROLL_VIEW_CONFIG : undefined,
    children: (
      <>
        {mvcpEnabled && !nativeHostEligible ? (
          <MvcpAdjustAnchorSlot store={store} horizontal={isHorizontal}
            contentExtra={paddingStart + headerSize + footerSize + paddingEnd + contentInsetBottomRef.current} />
        ) : null}
        <AlignPadSpacer store={store} horizontal={isHorizontal} />
        {ListHeaderComponent != null ? (
          <View onLayout={handleHeaderLayout}>{renderSlot(ListHeaderComponent)}</View>
        ) : null}
        {itemCount === 0 ? renderSlot(ListEmptyComponent) : null}
        <ListContainer store={store} horizontal={isHorizontal}>
          {Platform.OS === 'android' && !nativeHostEligible && !NitroListDevFlags.experimentalSlotPublication ? (
            <MountMarkerSlot store={store} onMarker={handleMountMarker} />
          ) : null}
          {nativeTemplateActive ? (
            <>
              <View
                ref={attachNativeSlotContainerView}
                collapsable={false}
                pointerEvents="box-none"
                style={StyleSheet.absoluteFill}
              />
              {compiledNativeTemplate != null &&
              compiledNativeTemplate.hasIslands &&
              nativeTemplate?.renderIsland != null ? (
                <NitroListIslandLayer
                  compiled={compiledNativeTemplate}
                  config={nativeTemplate}
                  items={items}
                  itemCount={itemCount}
                  horizontal={isHorizontal}
                  crossViewportSize={crossViewportRef.current}
                  readItemOffset={readItemOffset}
                  readItemSize={readItemSize}
                  controllerRef={islandControllerRef}
                />
              ) : null}
            </>
          ) : nativeHostEligible ? (
            <NitroListSlots
              slotStore={slotStore}
              ctxRef={nativeSlotsCtxRef as {current: NitroListSlotsSharedContext}}
              onSlotsCommit={handleNativeSlotsCommit}
            />
          ) : (
            <NitroListCells
              firstPaintLimit={
                initialOverscanRef.current != null &&
                initialOverscanRef.current.items === items &&
                Object.is(initialOverscanRef.current.dataVersion, dataVersion) &&
                initialOverscanRef.current.revision === measurementRevision &&
                initialOverscanRef.current.geometry === measurementGeometry &&
                initialOverscanRef.current.renderer === renderItem
                  ? initialOverscanLimit :
                !drawDistanceExpanded &&
                !(NitroListDevFlags.experimentalProgressiveFirstViewport && initialSampleConsumed) &&
                getFixedItemSize == null &&
                initialTargetRef.current?.index == null &&
                initialTargetRef.current?.offset === 0
                  ? FIRST_PAINT_ITEMS
                  : 0
              }
              dataVersion={effectiveCellDataVersion}
              measurementRevision={measurementRevision}
              measurementGeometry={measurementGeometry}
              store={store}
              items={items as ReadonlyArray<unknown>}
              itemCount={itemCount}
              keyExtractor={keyExtractor as NitroListCellsProps['keyExtractor']}
              getItemType={getItemType as NitroListCellsProps['getItemType']}
              getFixedItemSize={getFixedItemSize as NitroListCellsProps['getFixedItemSize']}
              alwaysRender={alwaysRender}
              alwaysRenderKeyIndices={alwaysRenderKeyIndices}
              anchoredEndSpaceAnchor={anchoredEndSpaceAnchor}
              adaptiveRenderMode={adaptiveRenderMode === true}
              hideRelatedCell={hideRelatedCell}
              horizontal={isHorizontal}
              columnLayout={columnLayout}
              resolvedColumns={resolvedColumns}
              mainAxisGap={mainAxisGap}
              crossAxisGap={crossAxisGap}
              renderItem={renderItem as NitroListRenderItem<unknown>}
              recycleItems={recycleItems === true}
              clipItems={Platform.OS === 'android' && clipItemsToBounds !== false}
              hideItemsUntilMeasured={resolvedHideItemsUntilMeasured}
              ItemSeparatorComponent={
                ItemSeparatorComponent as React.ComponentType<{leadingItem: unknown}> | undefined
              }
              enqueueItemSize={enqueueItemSize}
              cellBridge={cellBridgeRef.current}
              itemsAreEqual={itemsAreEqual as ItemsAreEqualFn | undefined}
              readItemOffset={readItemOffset}
              ensureLayout={ensureLayout}
              onCommit={handleCellsCommit}
              onMountMarker={NitroListDevFlags.experimentalSlotPublication ? handleMountMarker : undefined}
            />
          )}
        </ListContainer>
        {ListFooterComponent != null ? (
          <View onLayout={handleFooterLayout}>{renderSlot(ListFooterComponent)}</View>
        ) : null}
        <EndSpaceSpacer store={store} horizontal={isHorizontal} />
      </>
    ),
  };

  return (
    <View
      style={[
        orchestratorStyles.wrapper,
        style,
        initialRevealPending ? orchestratorStyles.hiddenUntilReveal : null,
      ]}>
      {UiThread != null && uiScrollInputs != null ? (
        <UiThread.UiThreadScroll
          key={scrollDriverKey}
          render={resolvedRenderScrollComponent}
          props={scrollProps}
          inputs={uiScrollInputs}
        />
      ) : (
        React.cloneElement(resolvedRenderScrollComponent(scrollProps), {key: scrollDriverKey})
      )}
      {nativeHostEligible && stickyIndices.length > 0 ? (
        <NativeHostStickySlot
          store={store}
          items={items as ReadonlyArray<unknown>}
          itemCount={itemCount}
          renderItem={renderItem as NitroListRenderItem<unknown>}
          adaptiveRenderMode={adaptiveRenderMode === true}
          horizontal={isHorizontal}
          hostIdRef={nativeHostIdRef}
          onLayout={handleStickyOverlayLayout}
        />
      ) : nativeSticky && stickyScrollValueRef.current != null ? (
        <NativeStickyHeaderSlot
          store={store}
          items={items as ReadonlyArray<unknown>}
          itemCount={itemCount}
          renderItem={renderItem as NitroListRenderItem<unknown>}
          adaptiveRenderMode={adaptiveRenderMode === true}
          scrollValue={stickyScrollValueRef.current}
          stickyOffset={stickyOffset}
          horizontal={isHorizontal}
          onLayout={handleStickyOverlayLayout}
        />
      ) : UiThread != null && uiValues != null && stickyIndices.length > 0 ? (
        <UiThread.StickyHeaderSlot
          store={store}
          items={items as ReadonlyArray<unknown>}
          itemCount={itemCount}
          renderItem={renderItem as NitroListRenderItem<unknown>}
          adaptiveRenderMode={adaptiveRenderMode === true}
          translateY={uiValues.stickyTranslateY}
          horizontal={isHorizontal}
          onLayout={handleStickyOverlayLayout}
        />
      ) : null}
    </View>
  );
}

const orchestratorStyles = StyleSheet.create({
  wrapper: {
    flex: 1,
    overflow: 'hidden',
  },
  hiddenUntilReveal: {
    opacity: 0,
  },
});

export type NitroListComponent = (<T>(
  props: NitroListProps<T> & {ref?: React.Ref<NitroListHandle>},
) => React.ReactElement | null) &
  typeof NitroListTemplatePrimitives;

export const NitroList: NitroListComponent = Object.assign(
  forwardRef(NitroListInner),
  NitroListTemplatePrimitives,
) as NitroListComponent;
