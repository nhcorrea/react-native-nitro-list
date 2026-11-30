export const EDGE_HYSTERESIS_MULTIPLIER = 1.3;

export type EdgeLatchState = {
  isReached: boolean;
  contentSize: number;
  dataLength: number;
};

export function checkEdgeThreshold(
  state: EdgeLatchState,
  distance: number,
  thresholdDistance: number,
  contentSize: number,
  dataLength: number,
  allowRearm: boolean,
  fire: (distance: number) => void,
): void {
  if (!state.isReached) {
    if (distance <= thresholdDistance) {
      state.isReached = true;
      state.contentSize = contentSize;
      state.dataLength = dataLength;
      fire(distance);
    }
    return;
  }
  if (distance > thresholdDistance * EDGE_HYSTERESIS_MULTIPLIER) {
    if (allowRearm) {
      state.isReached = false;
    }
    return;
  }
  if (
    distance <= thresholdDistance &&
    (state.contentSize !== contentSize || state.dataLength !== dataLength)
  ) {
    state.contentSize = contentSize;
    state.dataLength = dataLength;
    fire(distance);
  }
}


type Ref<V> = {current: V};

export interface EdgeCallbacksCtx {
  onEndReached?: (info: {distanceFromEnd: number}) => void;
  onStartReached?: (info: {distanceFromStart: number}) => void;
  onEndReachedThreshold?: number;
  onStartReachedThreshold?: number;
  footerSize: number;
  paddingEnd: number;
  suppressEdgeRearmRef: Ref<boolean>;
  anchoredEndSpaceRef: Ref<unknown>;
  maintainAtEndRef: Ref<{threshold: number; animated: boolean} | null>;
  itemCountRef: Ref<number>;
  mainViewportRef: Ref<number>;
  effectivePaddingStartRef: Ref<number>;
  endSpaceRef: Ref<number>;
  lastScrollOffsetRef: Ref<number>;
  stickToEndRef: Ref<{
    pending: boolean;
    regrow: boolean;
    wasAtEnd: boolean;
    lastContent: number;
    lastScroll: number;
    lastViewport: number;
  }>;
  scrollActivityRef: Ref<{dragging: boolean; momentum: boolean}>;
  endEdgeStateRef: Ref<EdgeLatchState>;
  startEdgeStateRef: Ref<EdgeLatchState>;
  readTotalSize: () => number;
  scheduleStickToEnd: (animated: boolean) => void;
}

export function createEdgeCallbacks(ctx: EdgeCallbacksCtx): (scrollOnly?: boolean) => void {
  const fireEndReached = (distanceFromEnd: number): void => {
    ctx.onEndReached?.({distanceFromEnd});
  };
  const fireStartReached = (distanceFromStart: number): void => {
    ctx.onStartReached?.({distanceFromStart});
  };
  let safeBandValid = false;
  let safeMinScroll = 0;
  let safeMaxScroll = -1;
  return function checkEdgeCallbacks(scrollOnly = false): void {
  const maintain = ctx.anchoredEndSpaceRef.current == null ? ctx.maintainAtEndRef.current : null;
  if (scrollOnly && safeBandValid) {
    const scrollY = ctx.lastScrollOffsetRef.current;
    if (scrollY > safeMinScroll && scrollY < safeMaxScroll) {
      ctx.suppressEdgeRearmRef.current = false;
      if (maintain != null) {
        ctx.stickToEndRef.current.lastScroll = scrollY;
      }
      return;
    }
  }
  safeBandValid = false;
  const allowRearm = !ctx.suppressEdgeRearmRef.current;
  ctx.suppressEdgeRearmRef.current = false;
  if (!ctx.onEndReached && !ctx.onStartReached && maintain == null) return;
  const liveItemCount = ctx.itemCountRef.current;
  const viewportH = ctx.mainViewportRef.current;
  if (viewportH <= 0 || liveItemCount === 0) return;
  const totalContent =
    ctx.effectivePaddingStartRef.current +
    ctx.readTotalSize() +
    ctx.footerSize +
    ctx.paddingEnd +
    ctx.endSpaceRef.current;
  const scrollY = ctx.lastScrollOffsetRef.current;
  if (maintain != null) {
    const stick = ctx.stickToEndRef.current;
    const initialized = stick.lastContent > 0 && stick.lastViewport > 0;
    const distanceFromEnd = totalContent - scrollY - viewportH;
    const prevDistanceFromEnd = stick.lastContent - stick.lastScroll - stick.lastViewport;
    const maxScrollGrew =
      totalContent > stick.lastContent + 1 || viewportH < stick.lastViewport - 1;
    const contentGrew =
      initialized &&
      maxScrollGrew &&
      distanceFromEnd > prevDistanceFromEnd + 1;
    if (!contentGrew) {
      if (!stick.pending) {
        stick.wasAtEnd =
          distanceFromEnd <= maintain.threshold * viewportH ||
          totalContent <= viewportH;
      }
    } else if (stick.pending) {
      stick.regrow = true;
    } else if (stick.wasAtEnd) {
      const activity = ctx.scrollActivityRef.current;
      if (!activity.dragging && !activity.momentum) {
        ctx.scheduleStickToEnd(maintain.animated);
      }
    }
    stick.lastContent = totalContent;
    stick.lastScroll = scrollY;
    stick.lastViewport = viewportH;
  }
  const endThreshold = ctx.onEndReached ? (ctx.onEndReachedThreshold ?? 0.5) * viewportH : 0;
  if (ctx.onEndReached) {
    checkEdgeThreshold(
      ctx.endEdgeStateRef.current,
      totalContent - scrollY - viewportH,
      endThreshold,
      totalContent,
      liveItemCount,
      allowRearm,
      fireEndReached,
    );
  } else {
    ctx.endEdgeStateRef.current.isReached = false;
  }
  const startThreshold = ctx.onStartReached ? (ctx.onStartReachedThreshold ?? 0.5) * viewportH : 0;
  if (ctx.onStartReached) {
    checkEdgeThreshold(
      ctx.startEdgeStateRef.current,
      scrollY,
      startThreshold,
      totalContent,
      liveItemCount,
      allowRearm,
      fireStartReached,
    );
  } else {
    ctx.startEdgeStateRef.current.isReached = false;
  }
  const startClear = !ctx.onStartReached || !ctx.startEdgeStateRef.current.isReached;
  const endClear = !ctx.onEndReached || !ctx.endEdgeStateRef.current.isReached;
  const maintainClear =
    maintain == null || (!ctx.stickToEndRef.current.wasAtEnd && !ctx.stickToEndRef.current.pending);
  if (startClear && endClear && maintainClear) {
    const minScroll = ctx.onStartReached ? startThreshold : -Infinity;
    let maxScroll = Infinity;
    if (ctx.onEndReached) {
      maxScroll = Math.min(maxScroll, totalContent - viewportH - endThreshold);
    }
    if (maintain != null) {
      maxScroll = Math.min(maxScroll, totalContent - viewportH - maintain.threshold * viewportH);
    }
    if (minScroll < maxScroll) {
      safeMinScroll = minScroll;
      safeMaxScroll = maxScroll;
      safeBandValid = true;
    }
  }
  };
}
