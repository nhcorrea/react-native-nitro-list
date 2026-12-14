import React, {useEffect, useRef, useState} from 'react';
import {
  StyleSheet,
  View,
  type GestureResponderEvent,
  type ViewStyle,
} from 'react-native';

import type {
  CompiledNativeTemplate,
  NativeTemplateConfig,
  NativeTemplateDragAxes,
  NativeTemplateIslandPlacement,
} from './nativeTemplate';

export const ISLAND_SETTLE_VELOCITY_DP_S = 40;
export const ISLAND_SETTLE_DEBOUNCE_MS = 120;

export interface IslandLayerController {
  onRangeOrVelocity: (start: number, end: number, velocityDpS: number) => void;
  onNativeIslandLayout: (itemIndex: number, payload: string) => void;
  onNativeIslandPressHydrate: (itemIndex: number, islandId: string) => void;
  onScrollSettled: () => void;
  reset: () => void;
}

interface IslandSlotState {
  slotId: number;
  itemIndex: number;
  islandId: string;
  generation: number;
  placement: NativeTemplateIslandPlacement;
}

export interface NitroListIslandLayerProps<T> {
  compiled: CompiledNativeTemplate;
  config: NativeTemplateConfig<T>;
  items: ReadonlyArray<T>;
  itemCount: number;
  horizontal: boolean;
  crossViewportSize: number;
  readItemOffset: (index: number) => number;
  readItemSize: (index: number) => number;
  controllerRef: {current: IslandLayerController | null};
}

/**
 * Parses compact native island rect payload emitted via `\u0001il:` on Android/iOS:
 * Format: `islandId,xDp,yDp,wDp,hDp,hydrateCode,dragAxesCode;...`
 */
export function parseNativeIslandLayoutPayload(
  itemIndex: number,
  cellOriginX: number,
  cellOriginY: number,
  payload: string,
): NativeTemplateIslandPlacement[] {
  if (!payload) return [];
  const entries = payload.split(';');
  const out: NativeTemplateIslandPlacement[] = [];
  for (let i = 0; i < entries.length; i++) {
    const raw = entries[i];
    if (!raw) continue;
    const parts = raw.split(',');
    if (parts.length < 7) continue;
    const islandId = parts[0]!;
    const lx = Number(parts[1]);
    const ly = Number(parts[2]);
    const w = Number(parts[3]);
    const h = Number(parts[4]);
    const hydCode = Number(parts[5]);
    const axCode = Number(parts[6]);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) continue;
    out.push({
      itemIndex,
      islandId,
      x: cellOriginX + (Number.isFinite(lx) ? lx : 0),
      y: cellOriginY + (Number.isFinite(ly) ? ly : 0),
      width: w,
      height: h,
      hydrate: hydCode === 1 ? 'onSettle' : hydCode === 2 ? 'onPress' : 'immediate',
      dragAxes:
        axCode === 1
          ? 'horizontal'
          : axCode === 2
            ? 'vertical'
            : axCode === 3
              ? 'both'
              : 'none',
    });
  }
  return out;
}

/**
 * Reconciles active island placements into a recycled slot pool with a monotonic generation
 * counter (Exact `HOSTED-VIEWS.md:243` invariant: recycling a slot to a new `(itemIndex, islandId)`
 * ALWAYS increments `generation` so local React/Reanimated state resets cleanly with 0 leaks).
 */
export function reconcileIslandSlots(
  prevSlots: ReadonlyArray<IslandSlotState>,
  desired: ReadonlyArray<NativeTemplateIslandPlacement>,
  nextGenRef: {current: number},
): IslandSlotState[] {
  const desiredMap = new Map<string, NativeTemplateIslandPlacement>();
  for (let i = 0; i < desired.length; i++) {
    const p = desired[i]!;
    desiredMap.set(`${p.itemIndex}:${p.islandId}`, p);
  }

  const kept: IslandSlotState[] = [];
  const freeSlotIds: number[] = [];
  const boundKeys = new Set<string>();

  for (let i = 0; i < prevSlots.length; i++) {
    const s = prevSlots[i]!;
    const key = `${s.itemIndex}:${s.islandId}`;
    const match = desiredMap.get(key);
    if (match != null) {
      kept.push({
        slotId: s.slotId,
        itemIndex: s.itemIndex,
        islandId: s.islandId,
        generation: s.generation,
        placement: match,
      });
      boundKeys.add(key);
    } else {
      freeSlotIds.push(s.slotId);
    }
  }

  let nextSlotId = prevSlots.length;
  for (let i = 0; i < desired.length; i++) {
    const p = desired[i]!;
    const key = `${p.itemIndex}:${p.islandId}`;
    if (boundKeys.has(key)) continue;
    const slotId = freeSlotIds.length > 0 ? freeSlotIds.pop()! : nextSlotId++;
    kept.push({
      slotId,
      itemIndex: p.itemIndex,
      islandId: p.islandId,
      generation: ++nextGenRef.current,
      placement: p,
    });
  }

  return kept;
}

interface IslandTouchBoxProps {
  dragAxes: NativeTemplateDragAxes;
  style: ViewStyle;
  children: React.ReactNode;
}

function IslandTouchBox({dragAxes, style, children}: IslandTouchBoxProps) {
  const startPtRef = useRef<{x: number; y: number} | null>(null);
  if (dragAxes === 'none') {
    return (
      <View collapsable={false} style={style}>
        {children}
      </View>
    );
  }
  const onStartShouldSetResponderCapture = (e: GestureResponderEvent) => {
    startPtRef.current = {x: e.nativeEvent.pageX, y: e.nativeEvent.pageY};
    return false;
  };
  const onMoveShouldSetResponderCapture = (e: GestureResponderEvent) => {
    const start = startPtRef.current;
    if (start == null) return false;
    const dx = Math.abs(e.nativeEvent.pageX - start.x);
    const dy = Math.abs(e.nativeEvent.pageY - start.y);
    if (dx < 6 && dy < 6) return false;
    if (dragAxes === 'both') return true;
    if (dragAxes === 'horizontal') return dx > dy * 1.2;
    if (dragAxes === 'vertical') return dy > dx * 1.2;
    return false;
  };
  return (
    <View
      collapsable={false}
      style={style}
      onStartShouldSetResponderCapture={onStartShouldSetResponderCapture}
      onMoveShouldSetResponderCapture={onMoveShouldSetResponderCapture}>
      {children}
    </View>
  );
}

/**
 * Dedicated, recycled React Island overlay layer for Hybrid Canvas + React Islands (`<NitroList.Island>`).
 * Zero cost when a template has no islands; suppresses `onSettle` islands during fast flings so
 * native fallback canvases paint at 60fps with 0 JS work, and resets state via monotonic `generation`
 * on every slot recycle.
 */
export function NitroListIslandLayer<T>({
  compiled,
  config,
  items,
  itemCount,
  horizontal,
  crossViewportSize,
  readItemOffset,
  readItemSize,
  controllerRef,
}: NitroListIslandLayerProps<T>): React.ReactElement | null {
  const renderIsland = config.renderIsland;
  const [slots, setSlots] = useState<IslandSlotState[]>([]);
  const slotsRef = useRef<IslandSlotState[]>(slots);
  slotsRef.current = slots;

  const nextGenRef = useRef(0);
  const activeRangeRef = useRef<{start: number; end: number}>({start: 0, end: -1});
  const isFastScrollingRef = useRef(false);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressedHydratedRef = useRef<Set<string>>(new Set());
  const nativeRectsRef = useRef<Map<number, NativeTemplateIslandPlacement[]>>(new Map());

  const latestPropsRef = useRef({
    compiled,
    config,
    items,
    itemCount,
    horizontal,
    crossViewportSize,
    readItemOffset,
    readItemSize,
  });
  latestPropsRef.current = {
    compiled,
    config,
    items,
    itemCount,
    horizontal,
    crossViewportSize,
    readItemOffset,
    readItemSize,
  };

  const recomputeSlots = useRef(() => {
    const p = latestPropsRef.current;
    if (!p.compiled.hasIslands || p.config.renderIsland == null || p.itemCount <= 0) {
      if (slotsRef.current.length > 0) setSlots([]);
      return;
    }
    const {start, end} = activeRangeRef.current;
    if (end < start) {
      if (slotsRef.current.length > 0) setSlots([]);
      return;
    }

    const clampedStart = Math.max(0, start);
    const clampedEnd = Math.min(p.itemCount - 1, end);
    const desired: NativeTemplateIslandPlacement[] = [];
    const fast = isFastScrollingRef.current;
    const pressedSet = pressedHydratedRef.current;

    for (let idx = clampedStart; idx <= clampedEnd; idx++) {
      const item = p.items[idx];
      if (item === undefined) continue;
      const cellOffset = p.readItemOffset(idx);
      const cellSize = p.readItemSize(idx);
      const nativeList = nativeRectsRef.current.get(idx);

      let candidates: NativeTemplateIslandPlacement[];
      if (nativeList != null && nativeList.length > 0) {
        candidates = nativeList;
      } else {
        const tmplKey = p.config.getTemplateKey?.(item, idx) ?? 'default';
        const specs = p.compiled.islandsByTemplate.get(tmplKey);
        if (specs == null || specs.length === 0) continue;
        candidates = specs.map((sp) => {
          const w = sp.width ?? (p.horizontal ? cellSize : Math.max(1, p.crossViewportSize));
          const h =
            sp.height ??
            (sp.aspectRatio != null && sp.aspectRatio > 0 && w > 0
              ? w / sp.aspectRatio
              : p.horizontal
                ? Math.max(1, p.crossViewportSize)
                : Math.max(1, cellSize));
          return {
            itemIndex: idx,
            islandId: sp.islandId,
            x: (p.horizontal ? cellOffset : 0) + (sp.left ?? 0),
            y: (p.horizontal ? 0 : cellOffset) + (sp.top ?? 0),
            width: w,
            height: h,
            hydrate: sp.hydrate,
            dragAxes: sp.dragAxes,
          };
        });
      }

      for (let c = 0; c < candidates.length; c++) {
        const cand = candidates[c]!;
        if (cand.hydrate === 'onSettle' && fast) {
          continue;
        }
        if (cand.hydrate === 'onPress' && !pressedSet.has(`${idx}:${cand.islandId}`)) {
          continue;
        }
        desired.push(cand);
      }
    }

    const next = reconcileIslandSlots(slotsRef.current, desired, nextGenRef);
    const prev = slotsRef.current;
    if (next.length === prev.length) {
      let same = true;
      for (let i = 0; i < next.length; i++) {
        const a = next[i]!;
        const b = prev[i]!;
        if (
          a.slotId !== b.slotId ||
          a.itemIndex !== b.itemIndex ||
          a.islandId !== b.islandId ||
          a.generation !== b.generation ||
          Math.abs(a.placement.x - b.placement.x) > 0.5 ||
          Math.abs(a.placement.y - b.placement.y) > 0.5 ||
          Math.abs(a.placement.width - b.placement.width) > 0.5 ||
          Math.abs(a.placement.height - b.placement.height) > 0.5
        ) {
          same = false;
          break;
        }
      }
      if (same) return;
    }
    setSlots(next);
  });

  useEffect(() => {
    const clearTimer = () => {
      if (settleTimerRef.current != null) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    };
    controllerRef.current = {
      onRangeOrVelocity(start: number, end: number, velocityDpS: number) {
        activeRangeRef.current = {start, end};
        const fast = Math.abs(velocityDpS) > ISLAND_SETTLE_VELOCITY_DP_S;
        isFastScrollingRef.current = fast;
        clearTimer();
        if (fast) {
          settleTimerRef.current = setTimeout(() => {
            settleTimerRef.current = null;
            isFastScrollingRef.current = false;
            recomputeSlots.current();
          }, ISLAND_SETTLE_DEBOUNCE_MS);
        }
        recomputeSlots.current();
      },
      onNativeIslandLayout(itemIndex: number, payload: string) {
        const p = latestPropsRef.current;
        const cellOffset = p.readItemOffset(itemIndex);
        const cx = p.horizontal ? cellOffset : 0;
        const cy = p.horizontal ? 0 : cellOffset;
        const parsed = parseNativeIslandLayoutPayload(itemIndex, cx, cy, payload);
        if (parsed.length > 0) {
          nativeRectsRef.current.set(itemIndex, parsed);
        } else {
          nativeRectsRef.current.delete(itemIndex);
        }
        recomputeSlots.current();
      },
      onNativeIslandPressHydrate(itemIndex: number, islandId: string) {
        if (!islandId || itemIndex < 0) return;
        const key = `${itemIndex}:${islandId}`;
        if (!pressedHydratedRef.current.has(key)) {
          pressedHydratedRef.current.add(key);
          recomputeSlots.current();
        }
      },
      onScrollSettled() {
        clearTimer();
        if (isFastScrollingRef.current) {
          isFastScrollingRef.current = false;
          recomputeSlots.current();
        }
      },
      reset() {
        clearTimer();
        pressedHydratedRef.current.clear();
        nativeRectsRef.current.clear();
        isFastScrollingRef.current = false;
        setSlots([]);
      },
    };
    return () => {
      clearTimer();
      controllerRef.current = null;
    };
  }, [controllerRef]);

  if (!compiled.hasIslands || renderIsland == null || slots.length === 0) {
    return null;
  }

  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {slots.map((slot) => {
        const item = items[slot.itemIndex];
        if (item === undefined) return null;
        const {x, y, width, height, dragAxes} = slot.placement;
        const boxStyle: ViewStyle = {
          position: 'absolute',
          left: x,
          top: y,
          width,
          height,
          overflow: 'hidden',
        };
        return (
          <IslandTouchBox
            key={`${slot.slotId}:${slot.islandId}:${slot.generation}`}
            dragAxes={dragAxes}
            style={boxStyle}>
            {renderIsland({
              islandId: slot.islandId,
              item,
              index: slot.itemIndex,
              width,
              height,
              generation: slot.generation,
            })}
          </IslandTouchBox>
        );
      })}
    </View>
  );
}
