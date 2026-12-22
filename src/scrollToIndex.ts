import {PixelRatio, Platform} from 'react-native';

import {NitroListDevFlags} from './devFlags';
import {NITRO_LIST_PERF_COMPILED, NitroListPerfMonitor} from './PerfMonitor';
import {interpolateOffset, waitForLayoutPass, waitForNextFrame} from './scrollCommands';

export const SCROLL_TO_INDEX_STEPS = 1;
export const SCROLL_TO_INDEX_BUFFER_MULTIPLIER = 2;
export const SCROLL_TO_INDEX_MAX_RESTARTS = 3;
export const SCROLL_TO_INDEX_TARGET_EPSILON = 1;
export const SCROLL_TO_INDEX_CORRECTION_PASSES = 3;
export const SCROLL_TO_INDEX_SETTLED_SHIFT_RATIO = 0.5;
export const SCROLL_TO_INDEX_APPROACH_VIEWPORTS = 2;

export interface ScrollToIndexParams {
  index: number;
  animated?: boolean;
  viewPosition?: number;
  viewOffset?: number;
  viewPositionFallback?: 'start' | 'end';
}

type ScrollRequest = ScrollToIndexParams & {resolveViewOffset?: () => number};

function float32Spacing(value: number): number {
  const magnitude = Math.abs(value);
  if (!Number.isFinite(magnitude) || magnitude < 2 ** -126) return 0;
  return 2 ** (Math.floor(Math.log2(magnitude)) - 23);
}

type Ref<V> = {current: V};
type RangeState = {start: number; end: number; layoutVersion: number};

export interface ScrollToIndexCtx {
  itemCount: number;
  footerSize: number;
  paddingEnd: number;
  scrollCommandIdRef: Ref<number>;
  lastScrollOffsetRef: Ref<number>;
  lastPrewarmRangeRef: Ref<RangeState | null>;
  isPrewarmingRangeRef: Ref<boolean>;
  prewarmFocusRef: Ref<{focus: {start: number; end: number}; direction: 1 | -1; targetIndex?: number} | null>;
  mainViewportRef: Ref<number>;
  effectivePaddingStartRef: Ref<number>;
  effectiveDrawDistanceRef: Ref<number>;
  lastSeenLayoutVersionRef: Ref<number>;
  endSpaceRef: Ref<number>;
  contentInsetBottomRef: Ref<number>;
  animatedScrollResolverRef: Ref<(() => void) | null>;
  beginScrollCommand: () => number;
  resolveScrollCommand: (commandId: number) => void;
  trackScrollCommand: (commandId: number) => Promise<void>;
  awaitScrollReadiness: (commandId: number) => Promise<void>;
  waitForLayoutSettle: (trace?: string[]) => Promise<void>;
  indexAtOffset: (offset: number) => number;
  clampScrollOffset: (offset: number) => number;
  getMaxScrollOffset: () => number;
  readItemOffset: (index: number) => number;
  readItemSize: (index: number) => number;
  ensureLayout: (start: number, end?: number) => void;
  applyScrollOffsetSync: (engineOffset: number) => void;
  resetScrollVelocity: () => void;
  scrollToAbsoluteOffset: (offset: number, animated: boolean) => number;
  setRangeTracked: (next: RangeState) => void;
  setPrewarmRangeTracked: (next: RangeState | null) => void;
  cancelFlingPrewarm: () => void;
  cancelPrewarmAdmission: () => void;
  acquireEstimateFreeze: () => void;
  releaseEstimateFreeze: () => void;
  releaseGestureEstimates: () => void;
  isEngineAttached: () => boolean;
  isNativeHostActive: () => boolean;
  isNativeTemplateActive: () => boolean;
  countUnmeasured: (from: number, to: number) => number;
}

export interface ScrollToIndexApi {
  prewarmRenderWindow: (offset: number) => number;
  computeIndexScrollOffset: (
    index: number,
    viewPosition: number,
    viewOffset: number,
    viewPositionFallback?: 'start' | 'end',
  ) => number | null;
  computeStartScrollOffset: (finalOffset: number, lastAbsoluteScrollOffset: number) => number;
  converge: (params: ScrollToIndexParams, releaseEstimates?: () => void) => Promise<void>;
  precisely: (params: ScrollToIndexParams) => Promise<void>;
  toOffset: (params: {offset: number; animated?: boolean}) => Promise<void>;
  toEnd: (animated: boolean) => Promise<void>;
  followEnd: (animated: boolean) => Promise<void>;
}

export function createScrollToIndex(ctx: ScrollToIndexCtx): ScrollToIndexApi {
  const prewarmRenderWindow = (offset: number): number => {
    const target = ctx.clampScrollOffset(offset);
    ctx.resetScrollVelocity();
    ctx.applyScrollOffsetSync(target - ctx.effectivePaddingStartRef.current);
    return target;
  };

  const computeIndexScrollOffset = (
    index: number,
    viewPosition: number,
    viewOffset: number,
    viewPositionFallback?: 'start' | 'end',
  ): number | null => {
    if (index < 0 || index >= ctx.itemCount) return null;
    ctx.ensureLayout(index);
    const top = ctx.readItemOffset(index);
    const itemH = ctx.readItemSize(index);
    const viewportH = ctx.mainViewportRef.current;
    const effectiveViewPosition =
      viewPositionFallback != null && viewportH > 0 && itemH > viewportH
        ? viewPositionFallback === 'end'
          ? 1
          : 0
        : viewPosition;
    const target =
      ctx.effectivePaddingStartRef.current +
      top -
      effectiveViewPosition * (viewportH - itemH) +
      viewOffset;
    return ctx.clampScrollOffset(target);
  };

  const computeStartScrollOffset = (
    finalOffset: number,
    lastAbsoluteScrollOffset: number,
  ): number => {
    const viewportH = ctx.mainViewportRef.current;
    const buffer = viewportH * SCROLL_TO_INDEX_BUFFER_MULTIPLIER;
    if (finalOffset > lastAbsoluteScrollOffset) {
      return ctx.clampScrollOffset(Math.max(finalOffset - buffer, lastAbsoluteScrollOffset));
    }
    return ctx.clampScrollOffset(Math.min(finalOffset + buffer, lastAbsoluteScrollOffset));
  };

  const converge = async ({
    index,
    animated = false,
    viewPosition = 0,
    viewOffset = 0,
    viewPositionFallback,
    resolveViewOffset,
  }: ScrollRequest, releaseEstimates?: () => void): Promise<void> => {
    if (index < 0 || index >= ctx.itemCount) return;

    const commandId = ctx.beginScrollCommand();
    const superseded = (): boolean =>
      commandId !== ctx.scrollCommandIdRef.current || !ctx.isEngineAttached();
    const devStartedAt = NITRO_LIST_PERF_COMPILED ? Date.now() : 0;
    const devTrace: string[] | undefined = NITRO_LIST_PERF_COMPILED ? [] : undefined;
    const devMark = (label: string) => {
      if (devTrace) devTrace.push(`${label} @${Date.now() - devStartedAt}`);
    };
    let devRestarts = 0;
    let devCorrectionPasses = 0;
    if (NITRO_LIST_PERF_COMPILED) NitroListPerfMonitor.recordScrollToIndexStart();
    ctx.isPrewarmingRangeRef.current = false;
    ctx.lastPrewarmRangeRef.current = null;
    ctx.cancelFlingPrewarm();
    ctx.setPrewarmRangeTracked(null);

    await ctx.awaitScrollReadiness(commandId);
    if (superseded()) return;
    devMark('ready');

    const destination = () =>
      computeIndexScrollOffset(
        index,
        viewPosition,
        resolveViewOffset?.() ?? viewOffset,
        viewPositionFallback,
      );
    let finalOffset = destination();
    if (finalOffset == null) return;
    let commandedOffset = finalOffset;

    if (animated) {
      const viewportH = ctx.mainViewportRef.current;
      const from = ctx.lastScrollOffsetRef.current;
      const approachSpan = SCROLL_TO_INDEX_APPROACH_VIEWPORTS * viewportH;
      if (viewportH > 0 && Math.abs(finalOffset - from) > approachSpan + viewportH) {
        const approachRange = (target: number) => {
          const approach = ctx.clampScrollOffset(target - Math.sign(target - from) * approachSpan);
          const top = Math.min(approach, target) - ctx.effectivePaddingStartRef.current;
          const bottom = Math.max(approach, target) + viewportH - ctx.effectivePaddingStartRef.current;
          const start = ctx.indexAtOffset(Math.max(0, top));
          return {approach, start, end: Math.max(start, ctx.indexAtOffset(bottom))};
        };
        let plan = approachRange(finalOffset);
        const templateActive = ctx.isNativeTemplateActive();
        ctx.isPrewarmingRangeRef.current = true;
        try {
          ctx.prewarmFocusRef.current = {
            focus: {start: plan.start, end: plan.end},
            direction: finalOffset >= from ? 1 : -1,
            targetIndex: index,
          };
          if (templateActive) {
            ctx.setPrewarmRangeTracked({
              start: plan.start,
              end: plan.end,
              layoutVersion: ctx.lastSeenLayoutVersionRef.current,
            });
            await waitForNextFrame();
          } else {
            prewarmRenderWindow(plan.approach);
            ctx.setPrewarmRangeTracked({
              start: plan.start,
              end: plan.end,
              layoutVersion: ctx.lastSeenLayoutVersionRef.current,
            });
            await ctx.waitForLayoutSettle(devTrace);
          }
          if (superseded()) return;
          devMark('approach');
          finalOffset = destination() ?? finalOffset;
          const nextPlan = approachRange(finalOffset);
          if (
            nextPlan.start !== plan.start ||
            nextPlan.end !== plan.end ||
            Math.abs(nextPlan.approach - plan.approach) > SCROLL_TO_INDEX_TARGET_EPSILON
          ) {
            plan = nextPlan;
            ctx.prewarmFocusRef.current = {
              focus: {start: plan.start, end: plan.end},
              direction: finalOffset >= from ? 1 : -1,
              targetIndex: index,
            };
            if (!templateActive) {
              prewarmRenderWindow(plan.approach);
            }
            ctx.setPrewarmRangeTracked({
              start: plan.start,
              end: plan.end,
              layoutVersion: ctx.lastSeenLayoutVersionRef.current,
            });
            await waitForNextFrame();
            if (superseded()) return;
          }
        } finally {
          if (commandId === ctx.scrollCommandIdRef.current) {
            ctx.isPrewarmingRangeRef.current = false;
            ctx.prewarmFocusRef.current = null;
          }
        }
        ctx.scrollToAbsoluteOffset(plan.approach, false);
        await waitForNextFrame();
        if (superseded()) return;
      } else if (viewportH > 0) {
        const destEngineTop = finalOffset - ctx.effectivePaddingStartRef.current;
        const destStart = ctx.indexAtOffset(Math.max(0, destEngineTop));
        const destEnd = Math.max(destStart, ctx.indexAtOffset(destEngineTop + viewportH));
        ctx.setPrewarmRangeTracked({
          start: destStart,
          end: destEnd,
          layoutVersion: ctx.lastSeenLayoutVersionRef.current,
        });
      }
      commandedOffset = ctx.scrollToAbsoluteOffset(finalOffset, true);
      await new Promise((resolve) => setTimeout(resolve, 300));
    } else {
      ctx.isPrewarmingRangeRef.current = true;
      const setLandingFocus = (targetOffset: number) => {
        const viewportH = ctx.mainViewportRef.current;
        const destEngineTop = targetOffset - ctx.effectivePaddingStartRef.current;
        const focusStart = ctx.indexAtOffset(Math.max(0, destEngineTop));
        const focusEnd = Math.max(focusStart, ctx.indexAtOffset(destEngineTop + viewportH));
        ctx.prewarmFocusRef.current = {
          focus: {start: focusStart, end: focusEnd},
          direction: targetOffset >= ctx.lastScrollOffsetRef.current ? 1 : -1,
          targetIndex: index,
        };
      };
      try {
        let startOffset = computeStartScrollOffset(finalOffset, ctx.lastScrollOffsetRef.current);
        let initialTargetOffset = finalOffset;
        let initialStartOffset = startOffset;
        let restarts = 0;

        for (let step = 0; step < SCROLL_TO_INDEX_STEPS; step++) {
          if (superseded()) return;

          const nextOffset = interpolateOffset(
            startOffset,
            finalOffset,
            step,
            SCROLL_TO_INDEX_STEPS,
          );
          setLandingFocus(finalOffset);
          prewarmRenderWindow(nextOffset);
          await ctx.waitForLayoutSettle(devTrace);
          if (superseded()) return;
          devMark(`step${step}`);

          const newFinalOffset = destination();
          if (newFinalOffset == null) {
            ctx.setPrewarmRangeTracked(null);
            return;
          }

          const targetMovedOutsideInitialWindow =
            (newFinalOffset < initialTargetOffset && newFinalOffset < initialStartOffset) ||
            (newFinalOffset > initialTargetOffset && newFinalOffset > initialStartOffset);

          finalOffset = newFinalOffset;
          if (targetMovedOutsideInitialWindow && restarts < SCROLL_TO_INDEX_MAX_RESTARTS) {
            restarts++;
            devRestarts++;
            startOffset = computeStartScrollOffset(finalOffset, ctx.lastScrollOffsetRef.current);
            initialTargetOffset = finalOffset;
            initialStartOffset = startOffset;
            step = -1;
          }
        }

        releaseEstimates?.();
        if (superseded()) return;
        finalOffset = destination();
        if (finalOffset == null) return;
        for (let pass = 0; pass < SCROLL_TO_INDEX_CORRECTION_PASSES; pass++) {
          if (superseded()) return;
          devCorrectionPasses++;
          setLandingFocus(finalOffset);
          prewarmRenderWindow(finalOffset);
          await ctx.waitForLayoutSettle(devTrace);
          if (superseded()) return;
          devMark(`pass${pass}`);

          const correctedOffset = destination();
          if (correctedOffset == null) {
            ctx.setPrewarmRangeTracked(null);
            return;
          }
          const shift = Math.abs(correctedOffset - finalOffset);
          if (devTrace) devTrace.push(`shift ${Math.round(shift)}`);
          if (shift <= SCROLL_TO_INDEX_TARGET_EPSILON) {
            break;
          }
          finalOffset = correctedOffset;
          if (
            NitroListDevFlags.stiEventDrivenWait &&
            shift <= ctx.effectiveDrawDistanceRef.current * SCROLL_TO_INDEX_SETTLED_SHIFT_RATIO
          ) {
            break;
          }
        }
      } finally {
        if (commandId === ctx.scrollCommandIdRef.current) {
          ctx.isPrewarmingRangeRef.current = false;
          ctx.prewarmFocusRef.current = null;
          ctx.cancelPrewarmAdmission();
        }
      }

      if (superseded()) return;
      const promoted = ctx.lastPrewarmRangeRef.current;
      ctx.lastPrewarmRangeRef.current = null;
      if (promoted) {
        ctx.setRangeTracked(promoted);
      }
      ctx.scrollToAbsoluteOffset(finalOffset, false);
      ctx.setPrewarmRangeTracked(null);
      if (NITRO_LIST_PERF_COMPILED) {
        devMark('land');
        NitroListPerfMonitor.recordScrollToIndexComplete({
          durationMs: Date.now() - devStartedAt,
          prewarmRestarts: devRestarts,
          correctionPasses: devCorrectionPasses,
          animated: false,
          phases: devTrace?.join(' · '),
        });
      }
      return;
    }

    ctx.releaseGestureEstimates();
    releaseEstimates?.();
    if (Platform.OS === 'android' && NitroListDevFlags.experimentalSynchronousThawCorrection && !superseded()) {
      const thawedOffset = destination();
      if (thawedOffset != null && Math.abs(thawedOffset - commandedOffset) >= 0.5 / PixelRatio.get()) {
        commandedOffset = ctx.scrollToAbsoluteOffset(thawedOffset, false);
      }
    }
    for (let pass = 0; pass < SCROLL_TO_INDEX_CORRECTION_PASSES; pass++) {
      if (superseded()) return;
      devCorrectionPasses++;
      await waitForLayoutPass();
      if (superseded()) return;

      const correctedOffset = destination();
      if (correctedOffset == null) {
        ctx.setPrewarmRangeTracked(null);
        return;
      }
      const echoTolerance = SCROLL_TO_INDEX_TARGET_EPSILON + float32Spacing(correctedOffset);
      if (
        Math.abs(correctedOffset - commandedOffset) < 0.5 / PixelRatio.get() &&
        Math.abs(correctedOffset - ctx.lastScrollOffsetRef.current) <= echoTolerance
      ) {
        break;
      }
      commandedOffset = ctx.scrollToAbsoluteOffset(correctedOffset, false);
    }
    ctx.setPrewarmRangeTracked(null);
    if (NITRO_LIST_PERF_COMPILED) {
      NitroListPerfMonitor.recordScrollToIndexComplete({
        durationMs: Date.now() - devStartedAt,
        prewarmRestarts: devRestarts,
        correctionPasses: devCorrectionPasses,
        animated: true,
      });
    }
  };

  const precisely = async (params: ScrollRequest): Promise<void> => {
    ctx.acquireEstimateFreeze();
    let frozen = true;
    const releaseEstimates = () => {
      if (!frozen) return;
      frozen = false;
      ctx.releaseEstimateFreeze();
    };
    try {
      const idBefore = ctx.scrollCommandIdRef.current;
      const running = converge(params, releaseEstimates);
      const commandId = ctx.scrollCommandIdRef.current;
      if (commandId === idBefore) {
        await running;
        return;
      }
      await Promise.race([running, ctx.trackScrollCommand(commandId)]);
      ctx.resolveScrollCommand(commandId);
    } finally {
      releaseEstimates();
    }
  };

  const toEnd = (animated: boolean): Promise<void> => {
    if (ctx.itemCount === 0) {
      const commandId = ctx.beginScrollCommand();
      ctx.scrollToAbsoluteOffset(ctx.getMaxScrollOffset(), animated);
      const promise = ctx.trackScrollCommand(commandId);
      if (animated) {
        ctx.animatedScrollResolverRef.current = () => ctx.resolveScrollCommand(commandId);
      } else {
        requestAnimationFrame(() => ctx.resolveScrollCommand(commandId));
      }
      return promise;
    }
    return precisely({
      index: ctx.itemCount - 1,
      animated,
      viewPosition: 1,
      resolveViewOffset: () =>
        ctx.footerSize +
        ctx.paddingEnd +
        ctx.endSpaceRef.current +
        ctx.contentInsetBottomRef.current,
    });
  };

  const followEnd = (animated: boolean): Promise<void> => {
    if (!animated && ctx.itemCount > 0 && ctx.isEngineAttached()) {
      const max = ctx.getMaxScrollOffset();
      const firstAtEnd = ctx.indexAtOffset(Math.max(0, max - ctx.effectivePaddingStartRef.current));
      if (ctx.countUnmeasured(firstAtEnd, ctx.itemCount) === 0) {
        ctx.beginScrollCommand();
        ctx.scrollToAbsoluteOffset(max, false);
        return Promise.resolve();
      }
    }
    return toEnd(animated);
  };

  const toOffset = ({
    offset,
    animated = false,
  }: {
    offset: number;
    animated?: boolean;
  }): Promise<void> => {
    const commandId = ctx.beginScrollCommand();
    const target = ctx.clampScrollOffset(offset);
    const viewportH = ctx.mainViewportRef.current;
    const from = ctx.lastScrollOffsetRef.current;
    const approachSpan = SCROLL_TO_INDEX_APPROACH_VIEWPORTS * viewportH;
    const isDistantAnimated =
      animated &&
      ctx.isNativeHostActive() &&
      viewportH > 0 &&
      Math.abs(target - from) > approachSpan + viewportH;

    ctx.isPrewarmingRangeRef.current = false;
    ctx.lastPrewarmRangeRef.current = null;
    ctx.cancelFlingPrewarm();
    ctx.setPrewarmRangeTracked(null);

    if (!isDistantAnimated) {
      ctx.scrollToAbsoluteOffset(offset, animated);
      const promise = ctx.trackScrollCommand(commandId);
      if (animated) {
        ctx.animatedScrollResolverRef.current = () => ctx.resolveScrollCommand(commandId);
      } else {
        requestAnimationFrame(() => ctx.resolveScrollCommand(commandId));
      }
      return promise;
    }

    const superseded = (): boolean =>
      commandId !== ctx.scrollCommandIdRef.current || !ctx.isEngineAttached();
    const promise = ctx.trackScrollCommand(commandId);
    const approach = ctx.clampScrollOffset(target - Math.sign(target - from) * approachSpan);
    const top = Math.min(approach, target) - ctx.effectivePaddingStartRef.current;
    const bottom = Math.max(approach, target) + viewportH - ctx.effectivePaddingStartRef.current;
    const start = ctx.indexAtOffset(Math.max(0, top));
    const end = Math.max(start, ctx.indexAtOffset(bottom));
    const destIdx = ctx.indexAtOffset(Math.max(0, target - ctx.effectivePaddingStartRef.current));
    const direction: 1 | -1 = target >= from ? 1 : -1;

    const run = async (): Promise<void> => {
      const templateActive = ctx.isNativeTemplateActive();
      try {
        ctx.isPrewarmingRangeRef.current = true;
        ctx.prewarmFocusRef.current = {
          focus: {start, end},
          direction,
          targetIndex: destIdx,
        };
        if (templateActive) {
          ctx.setPrewarmRangeTracked({
            start,
            end,
            layoutVersion: ctx.lastSeenLayoutVersionRef.current,
          });
          await waitForNextFrame();
        } else {
          prewarmRenderWindow(approach);
          ctx.setPrewarmRangeTracked({
            start,
            end,
            layoutVersion: ctx.lastSeenLayoutVersionRef.current,
          });
          await ctx.waitForLayoutSettle();
        }
        if (superseded()) return;
      } finally {
        if (commandId === ctx.scrollCommandIdRef.current) {
          ctx.isPrewarmingRangeRef.current = false;
          ctx.prewarmFocusRef.current = null;
        }
      }
      if (superseded()) return;
      ctx.scrollToAbsoluteOffset(approach, false);
      await waitForNextFrame();
      if (superseded()) return;
      ctx.scrollToAbsoluteOffset(target, true);
      ctx.animatedScrollResolverRef.current = () => ctx.resolveScrollCommand(commandId);
    };

    void run();
    return promise;
  };

  return {
    prewarmRenderWindow,
    computeIndexScrollOffset,
    computeStartScrollOffset,
    converge,
    precisely,
    toOffset,
    toEnd,
    followEnd,
  };
}
