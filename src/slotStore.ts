import * as RN from 'react-native';

import {transformMoveIndex, type DataSourceOperation} from './dataSource';

const rnFlushSync = (RN as {flushSync?: (fn: () => void) => void}).flushSync;
const rnBatchedUpdates = (RN as {unstable_batchedUpdates?: (fn: () => void) => void})
  .unstable_batchedUpdates;

function dispatchUrgentSlotNotifications(fn: () => void): void {
  if (typeof rnFlushSync === 'function') {
    rnFlushSync(fn);
  } else if (typeof rnBatchedUpdates === 'function') {
    rnBatchedUpdates(fn);
  } else {
    fn();
  }
}

export const SLOT_DELTA_FLAG_ACTIVE = 1 << 0;
export const SLOT_DELTA_FLAG_CREATED = 1 << 1;
export const SLOT_DELTA_FLAG_ITEM_CHANGED = 1 << 2;

export interface SlotSnapshot {
  readonly itemIndex: number;
  readonly generation: number;
  readonly active: boolean;
  readonly revision: number;
  readonly offset: number;
}

const EMPTY_SLOT: SlotSnapshot = Object.freeze({
  itemIndex: -1,
  generation: 0,
  active: false,
  revision: 0,
  offset: Number.NaN,
});

type Listener = () => void;

/**
 * Per-slot external store driven by C++ SlotPool deltas.
 *
 * - Parent container subscribes ONLY to `slotCount` (zero parent re-renders once warmed up).
 * - Each recycled slot subscribes ONLY to its own `slotId` (only the Δ entering/rebound
 *   slots re-render on scroll; unchanged and parked slots perform 0 React renders).
 */
export class SlotStore {
  private slotCount = 0;
  private readonly slots: SlotSnapshot[] = [];
  private readonly countListeners = new Set<Listener>();
  private readonly slotListeners = new Map<number, Set<Listener>>();

  getSlotCount(): number {
    return this.slotCount;
  }

  subscribeSlotCount(listener: Listener): () => void {
    this.countListeners.add(listener);
    return () => {
      this.countListeners.delete(listener);
    };
  }

  getSlot(slotId: number): SlotSnapshot {
    return slotId >= 0 && slotId < this.slots.length ? this.slots[slotId] : EMPTY_SLOT;
  }

  subscribeSlot(slotId: number, listener: Listener): () => void {
    let set = this.slotListeners.get(slotId);
    if (set == null) {
      set = new Set();
      this.slotListeners.set(slotId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set != null && set.size === 0) {
        this.slotListeners.delete(slotId);
      }
    };
  }

  /**
   * Applies packed Int32 deltas `[slotId, itemIndex, generation, flags]` emitted by C++ SlotPool.
   * Returns the number of individual slot listeners notified.
   */
  applyNativeDeltas(
    nextSlotCount: number,
    deltasBuffer: ArrayBuffer,
    intOffset = 0,
    deltaCountOverride?: number,
    readItemOffset?: (index: number) => number,
    urgent = false,
  ): number {
    const count = Math.max(0, Math.trunc(nextSlotCount));
    const countChanged = count !== this.slotCount;
    if (count > this.slots.length) {
      while (this.slots.length < count) {
        this.slots.push(EMPTY_SLOT);
      }
    }
    this.slotCount = count;

    const ints = new Int32Array(deltasBuffer);
    const availableDeltas = Math.max(0, Math.floor((ints.length - intOffset) / 4));
    const deltaCount =
      deltaCountOverride != null
        ? Math.min(Math.max(0, Math.trunc(deltaCountOverride)), availableDeltas)
        : availableDeltas;
    const toNotify: number[] = [];

    for (let k = 0; k < deltaCount; k++) {
      const base = intOffset + k * 4;
      const slotId = ints[base];
      const itemIndex = ints[base + 1];
      const generation = ints[base + 2];
      const flags = ints[base + 3];
      if (slotId < 0 || slotId >= this.slots.length) continue;

      const prev = this.slots[slotId];
      const active = (flags & SLOT_DELTA_FLAG_ACTIVE) !== 0;
      const itemChanged = (flags & (SLOT_DELTA_FLAG_CREATED | SLOT_DELTA_FLAG_ITEM_CHANGED)) !== 0;

      if (!active && !itemChanged) {
        // Slot parked/hidden: native UI thread handles visibility; keep previous itemIndex
        // intact so zero React re-render occurs on cell exit.
        if (prev.active) {
          this.slots[slotId] = {
            itemIndex: prev.itemIndex,
            generation: prev.generation,
            active: false,
            revision: prev.revision,
            offset: prev.offset,
          };
        }
        continue;
      }

      const rawOffset =
        active && itemIndex >= 0 && readItemOffset != null ? readItemOffset(itemIndex) : prev.offset;
      const nextOffset = Number.isFinite(rawOffset) ? rawOffset : prev.offset;
      const offsetChanged =
        active &&
        Number.isFinite(nextOffset) &&
        (!Number.isFinite(prev.offset) || Math.abs(nextOffset - prev.offset) > 0.5);

      if (
        prev.itemIndex !== itemIndex ||
        prev.generation !== generation ||
        prev.active !== active ||
        offsetChanged
      ) {
        this.slots[slotId] = {
          itemIndex,
          generation,
          active,
          revision: prev.revision + 1,
          offset: nextOffset,
        };
        if (itemChanged || offsetChanged) {
          toNotify.push(slotId);
        }
      }
    }

    let notified = 0;
    const flushNotifications = () => {
      if (countChanged && this.countListeners.size > 0) {
        for (const listener of Array.from(this.countListeners)) listener();
      }
      for (let i = 0; i < toNotify.length; i++) {
        const set = this.slotListeners.get(toNotify[i]);
        if (set != null && set.size > 0) {
          notified++;
          for (const listener of Array.from(set)) listener();
        }
      }
    };
    if (urgent && (countChanged || toNotify.length > 0)) {
      dispatchUrgentSlotNotifications(flushNotifications);
    } else {
      flushNotifications();
    }
    return notified;
  }

  /**
   * Remaps active slot indices in-place using the same `[oldIdx, newIdx]` pairs sent to C++
   * `SlotPool::remapIndices`, keeping each slot bound to the exact same item across prepends/moves
   * with zero wrong-item flashes.
   */
  remapIndices(
    pairs: Float64Array,
    pairCount: number,
    newItemCount: number,
    readItemOffset?: (index: number) => number,
  ): void {
    if (this.slotCount === 0 || pairCount <= 0) return;

    // Fast-path contiguous shift (common prepend / remove-head case).
    let contiguous = true;
    const oldStart = pairs[0];
    const newStart = pairs[1];
    if (
      !Number.isFinite(oldStart) ||
      !Number.isFinite(newStart) ||
      oldStart < 0 ||
      newStart < 0
    ) {
      contiguous = false;
    } else {
      for (let p = 0; p < pairCount; p++) {
        if (pairs[p * 2] !== oldStart + p || pairs[p * 2 + 1] !== newStart + p) {
          contiguous = false;
          break;
        }
      }
    }

    let map: Map<number, number> | null = null;
    if (!contiguous) {
      map = new Map<number, number>();
      for (let p = 0; p < pairCount; p++) {
        const oldIdx = pairs[p * 2];
        const newIdx = pairs[p * 2 + 1];
        if (newIdx >= 0 && newIdx < newItemCount) {
          map.set(oldIdx, newIdx);
        }
      }
    }

    const toNotify: number[] = [];
    for (let slotId = 0; slotId < this.slotCount; slotId++) {
      const prev = this.slots[slotId];
      if (!prev.active || prev.itemIndex < 0) continue;
      let mapped = -1;
      if (contiguous) {
        if (prev.itemIndex >= oldStart && prev.itemIndex < oldStart + pairCount) {
          const next = newStart + (prev.itemIndex - oldStart);
          if (next >= 0 && next < newItemCount) mapped = next;
        }
      } else if (map != null) {
        mapped = map.get(prev.itemIndex) ?? -1;
      }
      if (mapped >= 0) {
        const rawOffset = readItemOffset != null ? readItemOffset(mapped) : prev.offset;
        const nextOffset = Number.isFinite(rawOffset) ? rawOffset : prev.offset;
        const offsetChanged =
          Number.isFinite(nextOffset) &&
          (!Number.isFinite(prev.offset) || Math.abs(nextOffset - prev.offset) > 0.5);
        if (mapped !== prev.itemIndex || offsetChanged) {
          this.slots[slotId] = {
            itemIndex: mapped,
            generation: prev.generation,
            active: true,
            revision: prev.revision + 1,
            offset: nextOffset,
          };
          toNotify.push(slotId);
        }
      } else {
        this.slots[slotId] = {
          itemIndex: -1,
          generation: prev.generation,
          active: false,
          revision: prev.revision + 1,
          offset: Number.NaN,
        };
      }
    }

    for (let i = 0; i < toNotify.length; i++) {
      const set = this.slotListeners.get(toNotify[i]);
      if (set != null && set.size > 0) {
        for (const listener of Array.from(set)) listener();
      }
    }
  }

  /**
   * Transforms active slot indices directly from incremental `DataSourceOperation`s in O(activeSlots)
   * without allocating or scanning an O(N) remap buffer.
   */
  applyMutations(
    operations: readonly DataSourceOperation[],
    newItemCount: number,
    readItemOffset?: (index: number) => number,
  ): number {
    if (this.slotCount === 0 || operations.length === 0) return 0;
    const touched = new Set<number>();
    const invalidated = new Set<number>();

    for (let opIdx = 0; opIdx < operations.length; opIdx++) {
      const op = operations[opIdx];
      if (op.type === 'reset') {
        for (let slotId = 0; slotId < this.slotCount; slotId++) {
          const prev = this.slots[slotId];
          if (prev.active || prev.itemIndex >= 0) {
            this.slots[slotId] = {
              itemIndex: -1,
              generation: prev.generation,
              active: false,
              revision: prev.revision + 1,
              offset: Number.NaN,
            };
            touched.add(slotId);
          }
        }
        continue;
      }
      if (op.type === 'splice') {
        const delta = op.insertCount - op.deleteCount;
        const delEnd = op.index + op.deleteCount;
        for (let slotId = 0; slotId < this.slotCount; slotId++) {
          const prev = this.slots[slotId];
          if (!prev.active || prev.itemIndex < 0) continue;
          if (prev.itemIndex >= op.index && prev.itemIndex < delEnd) {
            this.slots[slotId] = {
              itemIndex: -1,
              generation: prev.generation,
              active: false,
              revision: prev.revision + 1,
              offset: Number.NaN,
            };
          } else if (prev.itemIndex >= delEnd && delta !== 0) {
            const nextIdx = prev.itemIndex + delta;
            this.slots[slotId] = {
              itemIndex: nextIdx >= 0 && nextIdx < newItemCount ? nextIdx : -1,
              generation: prev.generation,
              active: nextIdx >= 0 && nextIdx < newItemCount,
              revision: prev.revision + 1,
              offset: prev.offset,
            };
            if (nextIdx >= 0 && nextIdx < newItemCount) touched.add(slotId);
          }
        }
      } else if (op.type === 'move') {
        if (op.count <= 0 || op.from === op.to) continue;
        for (let slotId = 0; slotId < this.slotCount; slotId++) {
          const prev = this.slots[slotId];
          if (!prev.active || prev.itemIndex < 0) continue;
          const nextIdx = transformMoveIndex(prev.itemIndex, op.from, op.to, op.count);
          if (nextIdx !== prev.itemIndex) {
            this.slots[slotId] = {
              itemIndex: nextIdx,
              generation: prev.generation,
              active: true,
              revision: prev.revision + 1,
              offset: prev.offset,
            };
            touched.add(slotId);
          }
        }
      } else if (op.type === 'update') {
        if (op.count <= 0) continue;
        const start = op.index;
        const end = op.index + op.count;
        for (let slotId = 0; slotId < this.slotCount; slotId++) {
          const prev = this.slots[slotId];
          if (!prev.active || prev.itemIndex < start || prev.itemIndex >= end) continue;
          invalidated.add(slotId);
          touched.add(slotId);
        }
      }
    }

    const toNotify: number[] = [];
    for (let slotId = 0; slotId < this.slotCount; slotId++) {
      const cur = this.slots[slotId];
      if (!cur.active || cur.itemIndex < 0 || cur.itemIndex >= newItemCount) continue;
      const rawOffset = readItemOffset != null ? readItemOffset(cur.itemIndex) : cur.offset;
      const nextOffset = Number.isFinite(rawOffset) ? rawOffset : cur.offset;
      const offsetChanged =
        Number.isFinite(nextOffset) &&
        (!Number.isFinite(cur.offset) || Math.abs(nextOffset - cur.offset) > 0.5);
      if (offsetChanged || invalidated.has(slotId) || touched.has(slotId)) {
        this.slots[slotId] = {
          itemIndex: cur.itemIndex,
          generation: cur.generation,
          active: true,
          revision: cur.revision + 1,
          offset: nextOffset,
        };
        toNotify.push(slotId);
      }
    }

    let notified = 0;
    for (let i = 0; i < toNotify.length; i++) {
      const set = this.slotListeners.get(toNotify[i]);
      if (set != null && set.size > 0) {
        notified++;
        for (const listener of Array.from(set)) listener();
      }
    }
    return notified;
  }

  /**
   * Computes how much the visible anchor slot shifted in C++ since the last JS offset sync.
   * Used when native MVCP shifts the ScrollView while JS scroll events are suppressed.
   */
  measureAnchorShift(
    readItemOffset: (index: number) => number,
    itemCount: number,
    engineOffset: number,
  ): number {
    let bestItem = -1;
    let bestOld = Number.NaN;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let slotId = 0; slotId < this.slotCount; slotId++) {
      const s = this.slots[slotId];
      if (!s.active || s.itemIndex < 0 || s.itemIndex >= itemCount || !Number.isFinite(s.offset)) {
        continue;
      }
      if (s.offset < engineOffset - 1) continue;
      const dist = s.offset - engineOffset;
      if (dist < bestDist) {
        bestDist = dist;
        bestItem = s.itemIndex;
        bestOld = s.offset;
      }
    }
    if (bestItem < 0 || !Number.isFinite(bestOld)) return 0;
    const nextOff = readItemOffset(bestItem);
    return Number.isFinite(nextOff) ? nextOff - bestOld : 0;
  }

  /**
   * Syncs active slot Shadow Tree offsets after dynamic measurements shift item positions so
   * Fabric `measure()` and `Pressability` hit-testing stay aligned with native transforms.
   */
  syncActiveSlotOffsets(readItemOffset: (index: number) => number, itemCount: number): boolean {
    const toNotify: number[] = [];
    for (let slotId = 0; slotId < this.slotCount; slotId++) {
      const prev = this.slots[slotId];
      if (!prev.active || prev.itemIndex < 0 || prev.itemIndex >= itemCount) continue;
      const nextOffset = readItemOffset(prev.itemIndex);
      if (!Number.isFinite(nextOffset)) continue;
      if (!Number.isFinite(prev.offset) || Math.abs(nextOffset - prev.offset) > 0.5) {
        this.slots[slotId] = {
          itemIndex: prev.itemIndex,
          generation: prev.generation,
          active: true,
          revision: prev.revision + 1,
          offset: nextOffset,
        };
        toNotify.push(slotId);
      }
    }
    for (let i = 0; i < toNotify.length; i++) {
      const set = this.slotListeners.get(toNotify[i]);
      if (set != null && set.size > 0) {
        for (const listener of Array.from(set)) listener();
      }
    }
    return toNotify.length > 0;
  }

  /**
   * Adds the `itemIndex` of every currently active slot within `[from..last]` into `out`.
   */
  collectActiveItemIndicesInRange(from: number, last: number, out: Set<number>): void {
    for (let slotId = 0; slotId < this.slotCount; slotId++) {
      const s = this.slots[slotId];
      if (s.active && s.itemIndex >= from && s.itemIndex <= last) {
        out.add(s.itemIndex);
      }
    }
  }

  /**
   * Bumps only active slots whose item index falls within `[firstIndex..lastIndex]` and whose
   * backing item reference changed (or all active slots in range if `previous` is omitted).
   * Returns the number of slots notified.
   */
  bumpItemsInRange(
    firstIndex: number,
    lastIndex: number,
    previous: ReadonlyArray<unknown> | undefined,
    next: ReadonlyArray<unknown>,
    readItemOffset?: (index: number) => number,
  ): number {
    let notified = 0;
    for (let slotId = 0; slotId < this.slotCount; slotId++) {
      const prev = this.slots[slotId];
      if (!prev.active || prev.itemIndex < firstIndex || prev.itemIndex > lastIndex) continue;
      if (
        previous != null &&
        prev.itemIndex < previous.length &&
        prev.itemIndex < next.length &&
        Object.is(previous[prev.itemIndex], next[prev.itemIndex])
      ) {
        continue;
      }
      const rawOffset = readItemOffset != null ? readItemOffset(prev.itemIndex) : prev.offset;
      this.slots[slotId] = {
        itemIndex: prev.itemIndex,
        generation: prev.generation,
        active: true,
        revision: prev.revision + 1,
        offset: Number.isFinite(rawOffset) ? rawOffset : prev.offset,
      };
      notified++;
      const set = this.slotListeners.get(slotId);
      if (set != null && set.size > 0) {
        for (const listener of Array.from(set)) listener();
      }
    }
    return notified;
  }

  /**
   * Forces active slots to re-read items/props after an in-place data update or dataVersion bump.
   */
  bumpAllActiveSlots(readItemOffset?: (index: number) => number): void {
    for (let slotId = 0; slotId < this.slotCount; slotId++) {
      const prev = this.slots[slotId];
      if (!prev.active || prev.itemIndex < 0) continue;
      const rawOffset = readItemOffset != null ? readItemOffset(prev.itemIndex) : prev.offset;
      this.slots[slotId] = {
        itemIndex: prev.itemIndex,
        generation: prev.generation,
        active: true,
        revision: prev.revision + 1,
        offset: Number.isFinite(rawOffset) ? rawOffset : prev.offset,
      };
      const set = this.slotListeners.get(slotId);
      if (set != null && set.size > 0) {
        for (const listener of Array.from(set)) listener();
      }
    }
  }

  reset(): void {
    this.slotCount = 0;
    this.slots.length = 0;
    if (this.countListeners.size > 0) {
      for (const listener of Array.from(this.countListeners)) listener();
    }
  }
}
