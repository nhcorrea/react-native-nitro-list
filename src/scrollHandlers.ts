import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView,
} from 'react-native';

import {NitroListDevFlags} from './devFlags';
import {MVCP_POSITION_EPSILON} from './measurement';
import {setNativeScrollEventThrottle} from './nativeScroll';
import {NITRO_LIST_PERF_COMPILED, NitroListPerfMonitor} from './PerfMonitor';
import {
  classifyScrollEcho,
  classifyScrollEvent,
  type NitroListScrollCommandEcho,
} from './scrollEvents';
import {scrollEventTimestamp} from './scrollCorrections';
import {
  estimateDirectionalVelocity,
  pushVelocitySample,
  resetVelocityRing,
  type VelocityRing,
} from './scrollVelocity';

export const SCROLL_ECHO_EPSILON_DP = 0.5;
export const SCROLL_COMMAND_ECHO_MAX_AGE_MS = 250;
export const FLING_MIN_VELOCITY_DP_S = 1500;
export const SCROLL_RHYTHM_RESTORE = 0;
export const SCROLL_RHYTHM_SLOW_MS = 48;
export const SCROLL_RHYTHM_SLOW_VELOCITY_DP_S = 750;
export const SCROLL_RHYTHM_FAST_VELOCITY_DP_S = 1100;
export const SCROLL_RHYTHM_TOUCH_HOLD_MS = 160;
export const SCROLL_RHYTHM_CALM_EVENTS = 4;

type Ref<V> = {current: V};
type SharedValue<V> = {value: V};
type RangeState = {start: number; end: number; layoutVersion: number};

export interface ScrollHandlersCtx {
  userOnScroll?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onScrollBeginDrag?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onScrollEndDrag?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onMomentumScrollBegin?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onMomentumScrollEnd?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  scrollOffsetSharedValue?: SharedValue<number> | null;
  uiValuesRef: {current: {scrollOffset: SharedValue<number>} | null};
  applyMvcpCorrectionRef: Ref<(diff: number) => void>;
  captureMvcpAnchorRef: Ref<(engineOffset: number) => void>;
  checkEdgeCallbacksRef: Ref<(scrollOnly?: boolean) => void>;
  crossViewportRef: Ref<number>;
  effectivePaddingStartRef: Ref<number>;
  emitFirstVisibleRef: Ref<() => void>;
  evaluateViewabilityRef: Ref<() => void>;
  hasInteractedRef: Ref<boolean>;
  isHorizontalRef: Ref<boolean>;
  isPrewarmingRangeRef: Ref<boolean>;
  lastPrewarmRangeRef: Ref<RangeState | null>;
  lastPushedEngineOffsetRef: Ref<number | null>;
  lastScrollOffsetRef: Ref<number>;
  lastViewabilityEvalRef: Ref<{offset: number}>;
  latestRangeRef: Ref<{start: number; end: number}>;
  mainViewportRef: Ref<number>;
  mvcpStateRef: Ref<{
    enabled: boolean;
    anchor: {index: number; key: string | null; offset: number} | null;
  }>;
  pendingScrollCommandRef: Ref<NitroListScrollCommandEcho | null>;
  pendingSizesRef: Ref<{count: number}>;
  prewarmFlingDestinationRef: Ref<() => void>;
  programmaticAnimatedScrollSeenRef: Ref<boolean>;
  recordFlingOutcomeRef: Ref<(finalAbsoluteY: number) => void>;
  scrollActivityRef: Ref<{
    dragging: boolean;
    momentum: boolean;
    programmaticAnimated: boolean;
    pendingAdjust: number;
  }>;
  scrollVelocityRef: Ref<{offset: number; time: number; velocity: number}>;
  suppressEdgeRearmRef: Ref<boolean>;
  uiThreadDriverActiveRef: Ref<boolean>;
  nativeHostIdRef: Ref<number>;
  updateAlignPadRef: Ref<() => number | void>;
  updateEndSpaceRef: Ref<() => void>;
  velocityRingRef: Ref<VelocityRing>;
  viewportSizeRef: Ref<{width: number; height: number}>;
  mountTimestampRef: Ref<number>;
  applyScrollOffsetSync: (engineOffset: number) => void;
  beginScrollCommand: () => number;
  cancelFlingPrewarm: () => void;
  cancelPendingStickToEnd: () => void;
  correctionShift: (eventTimestamp: number | undefined) => number;
  holdGestureEstimates: () => void;
  releaseGestureEstimates: () => void;
  captureMvcpAnchor: (engineOffset: number) => void;
  endProgrammaticAnimatedScroll: () => void;
  flushPendingItemSizes: (emitRange?: boolean) => void;
  getMaxScrollOffset: () => number;
  noteVelocityForAdaptive: (velocityDpS: number) => void;
  readItemOffset: (index: number) => number;
  readItemSize: (index: number) => number;
  readTotalSize: () => number;
  resetScrollVelocity: () => void;
  seedTypeMeansFromCache: () => void;
  setPrewarmRangeTracked: (next: RangeState | null) => void;
  setEngineViewport: (width: number, height: number) => void;
  remeasureHiddenCells?: () => void;
  updateSticky: (offset: number) => void;
  userOnScrollRef: Ref<
    ((e: NativeSyntheticEvent<NativeScrollEvent>) => void) | undefined
  >;
  scrollRhythmEligible: boolean;
  scrollViewRef: Ref<ScrollView | null>;
}

export interface ScrollHandlersApi {
  settleScrollPosition: (target: number, engineOffset: number) => void;
  settleProgrammaticAnimatedScroll: (target: number) => void;
  flushPendingMvcpAdjust: () => void;
  handleOuterScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  handleOuterLayout: (e: LayoutChangeEvent) => void;
  handleScrollBeginDrag: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  handleScrollEndDrag: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  handleMomentumScrollBegin: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  handleMomentumScrollEnd: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  settleUiViewabilityTick: (absoluteY: number) => void;
  settleUiEndDrag: (velocityDpS: number, absoluteY: number) => void;
  emitUserScrollFromUi: (y: number) => void;
}

export function createScrollHandlers(ctx: ScrollHandlersCtx): ScrollHandlersApi {
  const settleScrollPosition = (target: number, engineOffset: number): void => {
    ctx.lastScrollOffsetRef.current = target;
    const uiValues = ctx.uiValuesRef.current;
    if (uiValues != null) uiValues.scrollOffset.value = engineOffset;
    ctx.applyScrollOffsetSync(engineOffset);
    ctx.updateSticky(engineOffset);
    ctx.evaluateViewabilityRef.current();
    ctx.checkEdgeCallbacksRef.current();
    ctx.captureMvcpAnchorRef.current(engineOffset);
  };

  const settleProgrammaticAnimatedScroll = (target: number): void => {
    ctx.resetScrollVelocity();
    settleScrollPosition(target, target - ctx.effectivePaddingStartRef.current);
  };

  const flushPendingMvcpAdjust = (): void => {
  const activity = ctx.scrollActivityRef.current;
  const pending = activity.pendingAdjust;
  if (pending === 0) return;
  activity.pendingAdjust = 0;
  if (Math.abs(pending) > MVCP_POSITION_EPSILON) {
    const anchor = ctx.mvcpStateRef.current.anchor;
    if (anchor != null) anchor.offset -= pending;
    ctx.applyMvcpCorrectionRef.current(pending);
  }
  };

  const rhythm = {slow: false, switches: 0, calm: 0, touchAt: 0};
  const switchScrollRhythm = (slow: boolean): void => {
    rhythm.slow = slow;
    rhythm.switches++;
    rhythm.calm = 0;
    setNativeScrollEventThrottle(ctx.scrollViewRef.current, slow ? SCROLL_RHYTHM_SLOW_MS : SCROLL_RHYTHM_RESTORE);
  };
  const adaptScrollRhythm = (velocity: number, nowMs: number): void => {
    if (!ctx.scrollRhythmEligible) {
      if (rhythm.slow) switchScrollRhythm(false);
      return;
    }
    const speed = Math.abs(velocity);
    if (rhythm.slow) {
      if (speed >= SCROLL_RHYTHM_FAST_VELOCITY_DP_S || !ctx.scrollActivityRef.current.dragging) {
        switchScrollRhythm(false);
      }
      return;
    }
    if (!ctx.scrollActivityRef.current.dragging || rhythm.switches > 0 || speed >= SCROLL_RHYTHM_SLOW_VELOCITY_DP_S) {
      rhythm.calm = 0;
      return;
    }
    rhythm.calm++;
    if (rhythm.calm >= SCROLL_RHYTHM_CALM_EVENTS && nowMs - rhythm.touchAt >= SCROLL_RHYTHM_TOUCH_HOLD_MS) {
      switchScrollRhythm(true);
    }
  };
  const beginScrollRhythmGesture = (): void => {
    if (rhythm.slow) switchScrollRhythm(false);
    rhythm.switches = 0;
    rhythm.calm = 0;
    rhythm.touchAt = Date.now();
  };
  const endScrollRhythmGesture = (): void => {
    if (rhythm.slow) switchScrollRhythm(false);
  };

  const handleOuterScroll = (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
    let scrollY =
      (ctx.isHorizontalRef.current ? e.nativeEvent.contentOffset.x : e.nativeEvent.contentOffset.y) +
      ctx.correctionShift(scrollEventTimestamp(e.nativeEvent));
    const nowMs = Date.now();
    if (NitroListDevFlags.scrollEchoGuard) {
      const command = ctx.pendingScrollCommandRef.current;
      const echo = classifyScrollEcho(
        scrollY,
        command,
        nowMs,
        SCROLL_ECHO_EPSILON_DP,
        SCROLL_COMMAND_ECHO_MAX_AGE_MS,
      );
      if (echo === 'stale' && command != null) {
        command.staleOffset = scrollY;
        scrollY = command.target;
      } else if (echo === 'resolved') {
        ctx.pendingScrollCommandRef.current = null;
      }
    }
    if (!ctx.uiThreadDriverActiveRef.current && ctx.pendingSizesRef.current.count > 0) {
      ctx.flushPendingItemSizes(false);
    }
    const kind = classifyScrollEvent(
      scrollY,
      ctx.lastScrollOffsetRef.current,
      ctx.mainViewportRef.current,
      ctx.scrollActivityRef.current.programmaticAnimated,
    );
    if (kind === 'programmatic') {
      ctx.programmaticAnimatedScrollSeenRef.current = true;
    }
    if (ctx.isPrewarmingRangeRef.current) {
      ctx.isPrewarmingRangeRef.current = false;
      ctx.lastPrewarmRangeRef.current = null;
      ctx.setPrewarmRangeTracked(null);
    }
    const velocitySample = ctx.scrollVelocityRef.current;
    if (kind === 'large-jump') {
      velocitySample.velocity = 0;
      resetVelocityRing(ctx.velocityRingRef.current);
      ctx.cancelFlingPrewarm();
      ctx.suppressEdgeRearmRef.current = true;
    } else {
      const dtMs = nowMs - velocitySample.time;
      if (dtMs > 200) {
        velocitySample.velocity = 0;
      } else if (dtMs >= 1) {
        velocitySample.velocity = ((scrollY - velocitySample.offset) / dtMs) * 1000;
      }
      pushVelocitySample(ctx.velocityRingRef.current, scrollY, nowMs);
    }
    velocitySample.offset = scrollY;
    velocitySample.time = nowMs;
    if (ctx.scrollRhythmEligible || rhythm.slow) adaptScrollRhythm(velocitySample.velocity, nowMs);
    ctx.noteVelocityForAdaptive(velocitySample.velocity);
    ctx.lastScrollOffsetRef.current = scrollY;
    if (ctx.scrollOffsetSharedValue != null) {
      ctx.scrollOffsetSharedValue.value = scrollY;
    }
    const engineOffset = scrollY - ctx.effectivePaddingStartRef.current;
    if (NITRO_LIST_PERF_COMPILED && NitroListPerfMonitor.enabled) {
      NitroListPerfMonitor.markScrollDispatch();
    }
    if (!ctx.uiThreadDriverActiveRef.current && ctx.nativeHostIdRef.current <= 0) {
      const pushed = ctx.lastPushedEngineOffsetRef.current;
      if (
        NitroListDevFlags.scrollEchoGuard &&
        pushed != null &&
        Math.abs(engineOffset - pushed) <= SCROLL_ECHO_EPSILON_DP
      ) {
        if (NITRO_LIST_PERF_COMPILED) NitroListPerfMonitor.clearScrollDispatchMark();
      } else {
        ctx.applyScrollOffsetSync(engineOffset);
      }
    }
    ctx.updateSticky(engineOffset);
    ctx.evaluateViewabilityRef.current();
    ctx.checkEdgeCallbacksRef.current(true);
    ctx.captureMvcpAnchor(engineOffset);
    ctx.emitFirstVisibleRef.current();
    if (NITRO_LIST_PERF_COMPILED && NitroListPerfMonitor.enabled) {
      const viewportH = ctx.mainViewportRef.current;
      if (viewportH > 0) {
        const visTop = Math.max(0, engineOffset);
        const visBottom = Math.min(engineOffset + viewportH, ctx.readTotalSize());
        if (visBottom > visTop) {
          const r = ctx.latestRangeRef.current;
          let blankPx: number;
          if (r.end < r.start) {
            blankPx = visBottom - visTop;
          } else {
            const coveredTop = ctx.readItemOffset(r.start);
            const coveredBottom = ctx.readItemOffset(r.end) + ctx.readItemSize(r.end);
            blankPx =
              Math.max(0, coveredTop - visTop) + Math.max(0, visBottom - coveredBottom);
          }
          NitroListPerfMonitor.recordScrollSample(blankPx);
        }
      }
    }
    ctx.userOnScroll?.(e);
  };

  const handleOuterLayout = (e: LayoutChangeEvent): void => {
    const {width, height} = e.nativeEvent.layout;
    const prev = ctx.viewportSizeRef.current;
    const wasHidden = prev.width <= 0 || prev.height <= 0;
    ctx.viewportSizeRef.current = {width, height};
    ctx.mainViewportRef.current = ctx.isHorizontalRef.current ? width : height;
    ctx.crossViewportRef.current = ctx.isHorizontalRef.current ? height : width;
    ctx.setEngineViewport(width, height);
    if (wasHidden && width > 0 && height > 0) {
      ctx.remeasureHiddenCells?.();
    }
    ctx.seedTypeMeansFromCache();
    ctx.updateAlignPadRef.current();
    ctx.updateEndSpaceRef.current();
    ctx.updateSticky(ctx.lastScrollOffsetRef.current - ctx.effectivePaddingStartRef.current);
    ctx.evaluateViewabilityRef.current();
    ctx.checkEdgeCallbacksRef.current();
    ctx.emitFirstVisibleRef.current();
  };

  const handleScrollBeginDrag = (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const rawOffset = ctx.isHorizontalRef.current
      ? e?.nativeEvent?.contentOffset?.x
      : e?.nativeEvent?.contentOffset?.y;
    if (typeof rawOffset === 'number' && Number.isFinite(rawOffset)) {
      ctx.lastScrollOffsetRef.current = rawOffset;
    }
    const interruptsCommand = ctx.scrollActivityRef.current.programmaticAnimated;
    ctx.endProgrammaticAnimatedScroll();
    ctx.pendingScrollCommandRef.current = null;
    flushPendingMvcpAdjust();
    ctx.beginScrollCommand();
    ctx.cancelPendingStickToEnd();
    const activity = ctx.scrollActivityRef.current;
    activity.dragging = true;
    activity.momentum = false;
    if (ctx.scrollRhythmEligible || rhythm.slow) beginScrollRhythmGesture();
    ctx.holdGestureEstimates();
    ctx.cancelFlingPrewarm();
    if (ctx.uiThreadDriverActiveRef.current && ctx.isPrewarmingRangeRef.current) {
      ctx.isPrewarmingRangeRef.current = false;
      ctx.lastPrewarmRangeRef.current = null;
    }
    if (interruptsCommand && !ctx.isPrewarmingRangeRef.current) {
      ctx.setPrewarmRangeTracked(null);
    }
    if (!ctx.hasInteractedRef.current) {
      ctx.hasInteractedRef.current = true;
      ctx.lastViewabilityEvalRef.current.offset = Number.NaN;
      ctx.evaluateViewabilityRef.current();
    }
    ctx.onScrollBeginDrag?.(e);
  };

  const handleScrollEndDrag = (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const activity = ctx.scrollActivityRef.current;
    activity.dragging = false;
    if (rhythm.slow) endScrollRhythmGesture();
    const rawOffset = ctx.isHorizontalRef.current
      ? e?.nativeEvent?.contentOffset?.x
      : e?.nativeEvent?.contentOffset?.y;
    const nativeDriven = ctx.nativeHostIdRef.current > 0;
    if (ctx.uiThreadDriverActiveRef.current) {
      if (typeof rawOffset === 'number' && Number.isFinite(rawOffset)) {
        ctx.lastScrollOffsetRef.current = rawOffset;
      }
    } else if (nativeDriven) {
      if (typeof rawOffset === 'number' && Number.isFinite(rawOffset)) {
        ctx.lastScrollOffsetRef.current = rawOffset;
      }
      const nativeVel = ctx.isHorizontalRef.current
        ? e?.nativeEvent?.velocity?.x
        : e?.nativeEvent?.velocity?.y;
      const hostVel = ctx.scrollVelocityRef.current.velocity;
      const isFling =
        Math.abs(hostVel) >= FLING_MIN_VELOCITY_DP_S ||
        (typeof nativeVel === 'number' && Number.isFinite(nativeVel) && Math.abs(nativeVel) >= 0.15);
      if (!isFling) {
        flushPendingMvcpAdjust();
        ctx.releaseGestureEstimates();
      }
    } else {
      const launchVelocity = estimateDirectionalVelocity(ctx.velocityRingRef.current, Date.now());
      ctx.scrollVelocityRef.current.velocity = launchVelocity;
      if (Math.abs(launchVelocity) >= FLING_MIN_VELOCITY_DP_S) {
        ctx.prewarmFlingDestinationRef.current();
      } else {
        flushPendingMvcpAdjust();
        ctx.releaseGestureEstimates();
      }
    }
    ctx.onScrollEndDrag?.(e);
  };

  const handleMomentumScrollBegin = (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const rawOffset = ctx.isHorizontalRef.current
      ? e?.nativeEvent?.contentOffset?.x
      : e?.nativeEvent?.contentOffset?.y;
    if (typeof rawOffset === 'number' && Number.isFinite(rawOffset)) {
      ctx.lastScrollOffsetRef.current = rawOffset;
    }
    ctx.scrollActivityRef.current.momentum = true;
    ctx.holdGestureEstimates();
    ctx.onMomentumScrollBegin?.(e);
  };

  const handleMomentumScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const activity = ctx.scrollActivityRef.current;
    activity.momentum = false;
    const momentumOffset =
      (ctx.isHorizontalRef.current ? e.nativeEvent.contentOffset.x : e.nativeEvent.contentOffset.y) +
      ctx.correctionShift(scrollEventTimestamp(e.nativeEvent));
    const settleProgrammatic = activity.programmaticAnimated;
    ctx.endProgrammaticAnimatedScroll();
    if (settleProgrammatic) settleProgrammaticAnimatedScroll(momentumOffset);
    ctx.noteVelocityForAdaptive(0);
    ctx.scrollVelocityRef.current.velocity = 0;
    ctx.recordFlingOutcomeRef.current(momentumOffset);
    ctx.cancelFlingPrewarm();
    if (!ctx.isPrewarmingRangeRef.current) {
      ctx.setPrewarmRangeTracked(null);
    }
    const uiDriven = ctx.uiThreadDriverActiveRef.current;
    const nativeDriven = ctx.nativeHostIdRef.current > 0;
    if (uiDriven || nativeDriven) {
      ctx.lastScrollOffsetRef.current = momentumOffset;
    }
    flushPendingMvcpAdjust();
    ctx.releaseGestureEstimates();
    if (uiDriven) {
      const engineOffset = ctx.lastScrollOffsetRef.current - ctx.effectivePaddingStartRef.current;
      ctx.evaluateViewabilityRef.current();
      ctx.checkEdgeCallbacksRef.current();
      ctx.captureMvcpAnchor(engineOffset);
      ctx.emitFirstVisibleRef.current();
    }
    ctx.onMomentumScrollEnd?.(e);
  };
  const settleUiViewabilityTick = (absoluteY: number): void => {
    ctx.lastScrollOffsetRef.current = absoluteY;
    ctx.evaluateViewabilityRef.current();
  };

  const settleUiEndDrag = (velocityDpS: number, absoluteY: number): void => {
    ctx.lastScrollOffsetRef.current = absoluteY;
    const sample = ctx.scrollVelocityRef.current;
    sample.velocity = velocityDpS;
    sample.offset = absoluteY;
    sample.time = Date.now();
    if (Math.abs(velocityDpS) >= FLING_MIN_VELOCITY_DP_S) {
      ctx.prewarmFlingDestinationRef.current();
    } else {
      flushPendingMvcpAdjust();
      ctx.releaseGestureEstimates();
    }
  };

  const emitUserScrollFromUi = (y: number): void => {
    ctx.lastScrollOffsetRef.current = y;
    const contentOffset = ctx.isHorizontalRef.current ? {x: y, y: 0} : {x: 0, y};
    ctx.userOnScrollRef.current?.({
      nativeEvent: {contentOffset},
    } as NativeSyntheticEvent<NativeScrollEvent>);
  };

  return {
    settleUiViewabilityTick,
    settleUiEndDrag,
    emitUserScrollFromUi,
    settleScrollPosition,
    settleProgrammaticAnimatedScroll,
    flushPendingMvcpAdjust,
    handleOuterScroll,
    handleOuterLayout,
    handleScrollBeginDrag,
    handleScrollEndDrag,
    handleMomentumScrollBegin,
    handleMomentumScrollEnd,
  };
}
