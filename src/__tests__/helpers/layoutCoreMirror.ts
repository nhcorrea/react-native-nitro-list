import {isNativeArrayBufferForTests} from './mockNitroModules';
import type {NitroListEngine} from '../../NitroListEngine.nitro';

const f32 = Math.fround;

const BUFFER_AHEAD_RATIO = 1.5;
const BUFFER_BEHIND_RATIO = 0.5;
const STALL_MIN_MS = 80;
const STALL_MEMORY_MS = 3000;
const STALL_LEAD_MARGIN_MS = 16;
const LEAD_AHEAD_MAX_VIEWPORTS = 2;
const DIRECTIONAL_MIN_VELOCITY = 300;
const DIRECTIONAL_HOLD_VELOCITY = 150;
const REGIME_EXIT_SAMPLES = 3;
const VELOCITY_STALE_MS = 200;
const VELOCITY_MIN_SAMPLE_MS = 4;
const REGIME_CONFIRM_SAMPLES = 2;
const TYPE_MEAN_SWEEP_THRESHOLD = 0.5;
const TYPE_MEAN_SWEEP_RELATIVE = 0.02;

function typeMeanSweepBar(appliedMean: number): number {
  return Math.max(TYPE_MEAN_SWEEP_THRESHOLD, Math.abs(appliedMean) * TYPE_MEAN_SWEEP_RELATIVE);
}
const MAX_TYPE_STATS = 4096;
const MEASURED_ONCE = 1;
const MEASURED_RESIZED = 2;
const MEASURED_UNSTABLE = 3;
const NOTHING_DIRTY = Number.MAX_SAFE_INTEGER;

function roundToOctave(value: number): number {
  return f32(Math.round(value * 8) / 8);
}

function upperBound(arr: number[], lo: number, hi: number, value: number): number {
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function lowerBound(arr: number[], lo: number, hi: number, value: number): number {
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

type TypeStats = {mean: number; appliedMean: number; num: number; seeded: boolean};

export type EngagedRange = {start: number; end: number; version: number};

export class LayoutCoreMirror {
  private sparseMode = false;
  private sparseMeasured = new Map<number, number>();
  private sparseTypes = new Map<number, number>();
  private sparseDirty = true;
  private sparseRowKeys: number[] = [];
  private sparseRowCumDelta: number[] = [];
  private sparseRowValues = new Map<number, number>();

  private sizes: number[] = [];
  private offsets: number[] = [];
  private measured: number[] = [];
  private types: number[] = [];
  private typeAverages = false;
  private estimatesFrozen = false;
  private typeStats: TypeStats[] = [];
  private frozen = new Map<number, number>();
  private itemCount = 0;

  getItemCount(): number {
    return this.itemCount;
  }
  private estimate = 0;
  private totalSize = 0;
  private measurementEpsilon = 0;
  private minDirtyIndex = NOTHING_DIRTY;
  private layoutVersion = 0;
  private geometryChanged = false;
  private directionalBuffers = false;
  private columnCount = 1;
  private spans: number[] = [];
  private rowStart: number[] = [];
  private clock: () => number = () => Date.now();
  private lastSampleTimeMs = -1;
  private lastSampleOffset = 0;
  private velocity = 0;
  private stallMs = 0;
  private stallAtMs = -1;
  private regime = 0;
  private pendingRegime = 0;
  private pendingRegimeCount = 0;
  private slowSamples = 0;

  setClock(clock: (() => number) | null): void {
    this.clock = clock ?? (() => Date.now());
    this.velocity = 0;
    this.lastSampleTimeMs = -1;
    this.clearRegime();
  }

  private clearRegime(): void {
    this.regime = 0;
    this.pendingRegime = 0;
    this.pendingRegimeCount = 0;
    this.slowSamples = 0;
  }

  setSparseMode(enabled: boolean): void {
    if (enabled === this.sparseMode) return;
    if (enabled) {
      if (this.columnCount > 1 && this.spans.some((s, i) => i < this.itemCount && s > 1)) return;
      this.sparseMeasured.clear();
      this.sparseTypes.clear();
      for (let i = 0; i < this.itemCount; i++) {
        if (this.measured[i] !== 0) this.sparseMeasured.set(i, this.sizes[i]);
        if (this.types[i] !== 0) this.sparseTypes.set(i, this.types[i]);
      }
      this.sizes = [];
      this.offsets = [];
      this.measured = [];
      this.types = [];
      this.spans = [];
      this.rowStart = [];
      this.sparseMode = true;
      this.sparseDirty = true;
      this.minDirtyIndex = NOTHING_DIRTY;
      this.ensureSparseClean();
    } else {
      const n = this.itemCount;
      this.sizes = new Array(n).fill(this.estimate);
      this.offsets = new Array(n).fill(0);
      this.measured = new Array(n).fill(0);
      this.types = new Array(n).fill(0);
      this.spans = new Array(n).fill(1);
      for (const [k, v] of this.sparseTypes) {
        if (k >= 0 && k < n) this.types[k] = v;
      }
      for (const [k, v] of this.sparseMeasured) {
        if (k >= 0 && k < n) {
          this.sizes[k] = v;
          this.measured[k] = MEASURED_ONCE;
        }
      }
      this.sparseMeasured.clear();
      this.sparseTypes.clear();
      this.sparseMode = false;
      this.minDirtyIndex = 0;
    }
  }

  private sparseRowCount(): number {
    return this.itemCount <= 0 ? 0 : Math.ceil(this.itemCount / this.columnCount);
  }

  private ensureSparseClean(): void {
    if (!this.sparseMode || !this.sparseDirty) return;
    this.sparseDirty = false;
    const est = this.estimateForType(0);
    const cols = this.columnCount;
    const rows = this.sparseRowCount();
    this.sparseRowValues.clear();
    if (cols <= 1) {
      for (const [idx, sz] of this.sparseMeasured) {
        if (idx >= 0 && idx < this.itemCount) this.sparseRowValues.set(idx, sz);
      }
    } else {
      const touchedRows = new Set<number>();
      for (const idx of this.sparseMeasured.keys()) {
        if (idx >= 0 && idx < this.itemCount) touchedRows.add(Math.floor(idx / cols));
      }
      for (const r of touchedRows) {
        let maxSz = 0;
        const start = r * cols;
        const end = Math.min(this.itemCount, start + cols);
        for (let i = start; i < end; i++) {
          const sz = this.sparseMeasured.get(i) ?? est;
          if (sz > maxSz) maxSz = sz;
        }
        this.sparseRowValues.set(r, maxSz);
      }
    }
    this.sparseRowKeys = Array.from(this.sparseRowValues.keys()).sort((a, b) => a - b);
    this.sparseRowCumDelta = new Array(this.sparseRowKeys.length);
    let acc = 0;
    for (let i = 0; i < this.sparseRowKeys.length; i++) {
      const r = this.sparseRowKeys[i];
      acc += (this.sparseRowValues.get(r) ?? est) - est;
      this.sparseRowCumDelta[i] = acc;
    }
    this.totalSize = rows * est + acc;
  }

  private sparseRowOffset(row: number): number {
    this.ensureSparseClean();
    const rows = this.sparseRowCount();
    if (row <= 0 || rows <= 0) return 0;
    if (row >= rows) return this.totalSize;
    const est = this.estimateForType(0);
    // Find number of sparseRowKeys < row
    let lo = 0;
    let hi = this.sparseRowKeys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.sparseRowKeys[mid] < row) lo = mid + 1;
      else hi = mid;
    }
    const delta = lo > 0 ? this.sparseRowCumDelta[lo - 1] : 0;
    return row * est + delta;
  }

  private sparseLastRowAtOrBelow(value: number): number {
    this.ensureSparseClean();
    const rows = this.sparseRowCount();
    if (rows <= 0 || value < 0) return 0;
    if (value >= this.totalSize) return rows - 1;
    let lo = 1;
    let hi = rows;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.sparseRowOffset(mid) <= value) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  private sparseLastRowBelow(value: number): number {
    this.ensureSparseClean();
    const rows = this.sparseRowCount();
    if (rows <= 0 || value <= 0) return -1;
    if (value > this.totalSize) return rows - 1;
    let lo = 0;
    let hi = rows;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.sparseRowOffset(mid) < value) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  applyMutations(ops: Int32Array, opCount: number): boolean {
    if (opCount <= 0) return false;
    const moveIdx = (idx: number, from: number, to: number, count: number): number => {
      if (count <= 0 || from === to) return idx;
      if (idx >= from && idx < from + count) return to + (idx - from);
      const after = idx >= from + count ? idx - count : idx;
      return after >= to ? after + count : after;
    };
    let changed = false;
    if (this.sparseMode) {
      for (let k = 0; k < opCount; k++) {
        const code = ops[k * 4];
        const a = ops[k * 4 + 1];
        const b = ops[k * 4 + 2];
        const c = ops[k * 4 + 3];
        if (code === 4) {
          this.itemCount = Math.max(0, a);
          this.sparseMeasured.clear();
          this.sparseTypes.clear();
          this.frozen.clear();
          this.typeStats = [];
          changed = true;
        } else if (code === 1) {
          const idx = Math.max(0, Math.min(a, this.itemCount));
          const del = Math.max(0, Math.min(b, this.itemCount - idx));
          const ins = Math.max(0, c);
          if (del === 0 && ins === 0) continue;
          const delta = ins - del;
          const delEnd = idx + del;
          this.itemCount += delta;
          const nextM = new Map<number, number>();
          for (const [i, v] of this.sparseMeasured) {
            if (i < idx) nextM.set(i, v);
            else if (i >= delEnd) nextM.set(i + delta, v);
          }
          this.sparseMeasured = nextM;
          const nextT = new Map<number, number>();
          for (const [i, v] of this.sparseTypes) {
            if (i < idx) nextT.set(i, v);
            else if (i >= delEnd) nextT.set(i + delta, v);
          }
          this.sparseTypes = nextT;
          changed = true;
        } else if (code === 2) {
          if (c <= 0 || this.itemCount <= 0) continue;
          const from = Math.max(0, Math.min(a, this.itemCount));
          const cnt = Math.max(0, Math.min(c, this.itemCount - from));
          if (cnt <= 0) continue;
          const to = Math.max(0, Math.min(b, this.itemCount - cnt));
          if (from === to) continue;
          const nextM = new Map<number, number>();
          for (const [i, v] of this.sparseMeasured) nextM.set(moveIdx(i, from, to, cnt), v);
          this.sparseMeasured = nextM;
          const nextT = new Map<number, number>();
          for (const [i, v] of this.sparseTypes) nextT.set(moveIdx(i, from, to, cnt), v);
          this.sparseTypes = nextT;
          changed = true;
        } else if (code === 3 && c !== 0 && b > 0) {
          const start = Math.max(0, Math.min(a, this.itemCount));
          const end = Math.max(start, Math.min(a + b, this.itemCount));
          for (const i of Array.from(this.sparseMeasured.keys())) {
            if (i >= start && i < end) {
              this.sparseMeasured.delete(i);
              changed = true;
            }
          }
        }
      }
      if (changed) {
        if (this.typeAverages) {
          for (const st of this.typeStats) {
            st.seeded = st.mean > 0;
            st.num = 0;
          }
          for (const [idx, sz] of this.sparseMeasured) {
            if (sz <= 0) continue;
            const type = this.sparseTypes.get(idx) ?? 0;
            while (this.typeStats.length <= type) {
              this.typeStats.push({mean: 0, appliedMean: 0, num: 0, seeded: false});
            }
            const st = this.typeStats[type];
            st.num++;
            st.mean += (sz - st.mean) / st.num;
          }
          this.applyTypeMeansSparse();
        }
        this.sparseDirty = true;
        this.ensureSparseClean();
        this.layoutVersion++;
      }
      return changed;
    }
    // Dense fallback
    for (let k = 0; k < opCount; k++) {
      const code = ops[k * 4];
      const a = ops[k * 4 + 1];
      const b = ops[k * 4 + 2];
      const c = ops[k * 4 + 3];
      if (code === 4) {
        this.setItemCount(Math.max(0, a));
        this.resetItemSizes();
        changed = true;
      } else if (code === 1) {
        const idx = Math.max(0, Math.min(a, this.itemCount));
        const del = Math.max(0, Math.min(b, this.itemCount - idx));
        const ins = Math.max(0, c);
        if (del === 0 && ins === 0) continue;
        this.sizes.length = this.itemCount;
        this.measured.length = this.itemCount;
        this.types.length = this.itemCount;
        this.spans.length = this.itemCount;
        this.sizes.splice(idx, del, ...new Array(ins).fill(this.estimateForType(0)));
        this.measured.splice(idx, del, ...new Array(ins).fill(0));
        this.types.splice(idx, del, ...new Array(ins).fill(0));
        this.spans.splice(idx, del, ...new Array(ins).fill(1));
        this.itemCount += ins - del;
        while (this.offsets.length < this.itemCount) this.offsets.push(0);
        this.minDirtyIndex = Math.min(this.minDirtyIndex, Math.max(0, idx - 1));
        this.geometryChanged = true;
        changed = true;
      } else if (code === 2) {
        if (c <= 0 || this.itemCount <= 0) continue;
        const from = Math.max(0, Math.min(a, this.itemCount));
        const cnt = Math.max(0, Math.min(c, this.itemCount - from));
        if (cnt <= 0) continue;
        const to = Math.max(0, Math.min(b, this.itemCount - cnt));
        if (from === to) continue;
        const moveArr = (arr: number[]) => {
          arr.length = this.itemCount;
          const sl = arr.splice(from, cnt);
          arr.splice(to, 0, ...sl);
        };
        moveArr(this.sizes);
        moveArr(this.measured);
        moveArr(this.types);
        moveArr(this.spans);
        this.minDirtyIndex = Math.min(this.minDirtyIndex, Math.min(from, to));
        this.geometryChanged = true;
        changed = true;
      } else if (code === 3 && c !== 0 && b > 0) {
        const start = Math.max(0, Math.min(a, this.itemCount));
        const end = Math.max(start, Math.min(a + b, this.itemCount));
        for (let i = start; i < end; i++) {
          if (this.measured[i] !== 0) {
            this.measured[i] = 0;
            this.sizes[i] = this.estimateForType(this.types[i]);
            this.minDirtyIndex = Math.min(this.minDirtyIndex, i);
            this.geometryChanged = true;
            changed = true;
          }
        }
      }
    }
    return changed;
  }

  setItemCount(count: number): boolean {
    if (count === this.itemCount || count < 0) return false;
    if (this.sparseMode) {
      if (count < this.itemCount) {
        for (const k of Array.from(this.sparseMeasured.keys())) {
          if (k >= count) this.sparseMeasured.delete(k);
        }
        for (const k of Array.from(this.sparseTypes.keys())) {
          if (k >= count) this.sparseTypes.delete(k);
        }
      }
      this.itemCount = count;
      this.sparseDirty = true;
      this.ensureSparseClean();
      this.layoutVersion++;
      return true;
    }
    if (count > this.sizes.length) {
      while (this.sizes.length < count) {
        this.sizes.push(0);
        this.offsets.push(0);
        this.measured.push(0);
        this.types.push(0);
      }
    }
    while (this.spans.length < count) this.spans.push(1);
    if (count > this.itemCount) {
      for (let i = this.itemCount; i < count; i++) {
        this.geometryChanged = this.geometryChanged || this.sizes[i] !== this.estimate;
        this.sizes[i] = this.estimate;
        this.measured[i] = 0;
        this.types[i] = 0;
        this.spans[i] = 1;
      }
    } else {
      for (let i = count; i < this.itemCount; i++) {
        this.geometryChanged = this.geometryChanged || this.sizes[i] !== 0;
        this.sizes[i] = 0;
        this.measured[i] = 0;
      }
    }
    this.geometryChanged = true;
    const shrank = count < this.itemCount;
    this.itemCount = count;
    if (shrank) {
      this.pruneFrozen();
      this.rebuildTypeObservations();
      this.applyTypeMeans();
    }
    this.minDirtyIndex = 0;
    return true;
  }

  setColumnCount(columns: number): void {
    const clamped = Math.max(1, Math.trunc(columns));
    if (clamped === this.columnCount) return;
    this.columnCount = clamped;
    this.typeStats = [];
    this.frozen.clear();
    if (this.sparseMode) {
      this.sparseMeasured.clear();
      this.sparseDirty = true;
      this.ensureSparseClean();
      this.layoutVersion++;
      return;
    }
    for (let i = 0; i < this.itemCount; i++) {
      this.measured[i] = 0;
      this.geometryChanged = this.geometryChanged || this.sizes[i] !== this.estimate;
      this.sizes[i] = this.estimate;
    }
    this.minDirtyIndex = 0;
  }

  setItemSpans(spans: ArrayLike<number> | null, count: number): boolean {
    while (this.spans.length < this.itemCount) this.spans.push(1);
    let anyChanged = false;
    for (let i = 0; i < this.itemCount; i++) {
      const raw = spans != null && i < count ? Math.trunc(spans[i]) : 1;
      const next = raw < 1 ? 1 : raw;
      if (this.spans[i] !== next) {
        this.spans[i] = next;
        anyChanged = true;
        this.minDirtyIndex = Math.min(this.minDirtyIndex, i);
      }
    }
    return anyChanged;
  }

  private spanAt(index: number): number {
    if (index >= this.spans.length) return 1;
    const span = this.spans[index] < 1 ? 1 : this.spans[index];
    return Math.min(span, this.columnCount);
  }

  setDirectionalBuffers(enabled: boolean): void {
    if (this.directionalBuffers === enabled) return;
    this.directionalBuffers = enabled;
    this.velocity = 0;
    this.lastSampleTimeMs = -1;
    this.clearRegime();
  }

  private recordSparseMeasurement(index: number, rounded: number): void {
    const prev = this.sparseMeasured.get(index);
    const wasMeasured = prev !== undefined;
    const prevSize = wasMeasured ? prev : this.estimateForType(this.sparseTypes.get(index) ?? 0);
    if (this.typeAverages) {
      const type = this.sparseTypes.get(index) ?? 0;
      if (type < MAX_TYPE_STATS) {
        while (this.typeStats.length <= type) {
          this.typeStats.push({mean: 0, appliedMean: 0, num: 0, seeded: false});
        }
        const stats = this.typeStats[type];
        if (wasMeasured && prevSize > 0) {
          if (rounded <= 0) {
            if (stats.num > 1) {
              stats.mean = Math.max(0, (stats.mean * stats.num - prevSize) / (stats.num - 1));
              stats.num--;
            } else {
              stats.num = 0;
              stats.seeded = stats.mean > 0;
            }
          } else if (stats.num > 0) {
            stats.mean = Math.max(0, stats.mean + (rounded - prevSize) / stats.num);
          } else {
            stats.num = 1;
            stats.mean = rounded;
          }
        } else if (rounded > 0) {
          stats.num++;
          stats.mean += (rounded - stats.mean) / stats.num;
        }
      }
    }
    this.sparseMeasured.set(index, rounded);
  }

  private applyTypeMeansSparse(): boolean {
    if (!this.typeAverages || this.typeStats.length === 0 || this.estimatesFrozen) return false;
    let anyUpdated = false;
    for (let type = 0; type < this.typeStats.length; type++) {
      const stats = this.typeStats[type];
      if (stats.num > 0 && Math.abs(stats.mean - stats.appliedMean) > typeMeanSweepBar(stats.appliedMean)) {
        const oldEst = this.estimateForType(type);
        stats.appliedMean = stats.mean;
        const newEst = this.estimateForType(type);
        if (newEst !== oldEst) anyUpdated = true;
      }
    }
    if (anyUpdated) {
      this.sparseDirty = true;
      this.ensureSparseClean();
      this.layoutVersion++;
    }
    return anyUpdated;
  }

  setEstimatesFrozen(frozen: boolean): boolean {
    if (this.estimatesFrozen === frozen) return false;
    this.estimatesFrozen = frozen;
    if (frozen) return false;
    return this.sparseMode ? this.applyTypeMeansSparse() : this.applyTypeMeans();
  }

  resetScrollVelocity(): void {
    this.velocity = 0;
    this.lastSampleTimeMs = -1;
    this.lastSampleOffset = 0;
    this.clearRegime();
  }

  setEstimate(value: number): boolean {
    const rounded = roundToOctave(value);
    if (rounded === this.estimate) return false;
    this.estimate = rounded;
    if (this.sparseMode) {
      const prev = this.totalSize;
      this.sparseDirty = true;
      this.ensureSparseClean();
      if (this.totalSize !== prev) {
        this.layoutVersion++;
        return true;
      }
      return false;
    }
    let anyChanged = false;
    for (let i = 0; i < this.itemCount; i++) {
      if (
        this.measured[i] === 0 &&
        this.estimateForType(this.types[i]) === rounded &&
        this.sizes[i] !== rounded
      ) {
        this.geometryChanged = this.geometryChanged || this.sizes[i] !== rounded;
        this.sizes[i] = rounded;
        anyChanged = true;
        this.minDirtyIndex = Math.min(this.minDirtyIndex, i);
      }
    }
    return anyChanged;
  }

  setMeasurementEpsilon(value: number): void {
    this.measurementEpsilon = Math.max(0, value);
  }

  setItemSize(index: number, size: number): boolean {
    if (index < 0 || index >= this.itemCount) return false;
    const rounded = Math.max(0, roundToOctave(size));
    if (this.sparseMode) {
      const prev = this.sparseMeasured.get(index);
      if (prev !== undefined && Math.abs(prev - rounded) <= this.measurementEpsilon) return false;
      this.recordSparseMeasurement(index, rounded);
      this.sparseDirty = true;
      this.ensureSparseClean();
      this.layoutVersion++;
      this.applyTypeMeansSparse();
      return true;
    }
    if (this.measured[index] !== 0 && Math.abs(this.sizes[index] - rounded) <= this.measurementEpsilon) {
      return false;
    }
    this.recordMeasurement(index, rounded);
    this.geometryChanged = this.geometryChanged || this.sizes[index] !== rounded;
    this.sizes[index] = rounded;
    this.minDirtyIndex = Math.min(this.minDirtyIndex, index);
    this.applyTypeMeans();
    return true;
  }

  setItemSizes(pairs: ArrayLike<number>, pairCount: number, scale: number): boolean {
    if (pairCount <= 0) return false;
    if (this.sparseMode) {
      let changed = false;
      for (let i = 0; i < pairCount; i++) {
        const idx = Math.trunc(pairs[i * 2]);
        if (idx < 0 || idx >= this.itemCount) continue;
        const rounded = Math.max(0, roundToOctave(pairs[i * 2 + 1] * scale));
        const prev = this.sparseMeasured.get(idx);
        if (prev !== undefined && Math.abs(prev - rounded) <= this.measurementEpsilon) continue;
        this.recordSparseMeasurement(idx, rounded);
        changed = true;
      }
      if (changed) {
        this.sparseDirty = true;
        this.ensureSparseClean();
        this.layoutVersion++;
        this.applyTypeMeansSparse();
      }
      return changed;
    }
    let anyChanged = false;
    for (let i = 0; i < pairCount; i++) {
      const idx = Math.trunc(pairs[i * 2]);
      if (idx < 0 || idx >= this.itemCount) continue;
      const rounded = Math.max(0, roundToOctave(pairs[i * 2 + 1] * scale));
      if (this.measured[idx] !== 0 && Math.abs(this.sizes[idx] - rounded) <= this.measurementEpsilon) {
        continue;
      }
      this.recordMeasurement(idx, rounded);
      this.geometryChanged = this.geometryChanged || this.sizes[idx] !== rounded;
      this.sizes[idx] = rounded;
      this.minDirtyIndex = Math.min(this.minDirtyIndex, idx);
      anyChanged = true;
    }
    if (anyChanged) this.applyTypeMeans();
    return anyChanged;
  }

  setItemSizesAnchored(
    pairs: ArrayLike<number>,
    pairCount: number,
    scale: number,
    anchorIndex: number,
  ): number {
    const anchorValid = anchorIndex >= 0 && anchorIndex < this.itemCount;
    let before = 0;
    if (anchorValid) {
      before = this.getOffset(anchorIndex);
    }
    const anyChanged = this.setItemSizes(pairs, pairCount, scale);
    if (!anchorValid || !anyChanged) return 0;
    return this.getOffset(anchorIndex) - before;
  }

  resetItemSizes(): boolean {
    this.resetTypeObservations();
    this.frozen.clear();
    if (this.sparseMode) {
      const had = this.sparseMeasured.size > 0;
      this.sparseMeasured.clear();
      this.sparseDirty = true;
      this.ensureSparseClean();
      if (had) this.layoutVersion++;
      return had;
    }
    let anyChanged = false;
    for (let i = 0; i < this.itemCount; i++) {
      if (this.measured[i] !== 0) {
        this.measured[i] = 0;
        anyChanged = true;
      }
      const target = this.estimateForType(this.types[i]);
      if (this.sizes[i] !== target) {
        this.geometryChanged = this.geometryChanged || this.sizes[i] !== target;
        this.sizes[i] = target;
        anyChanged = true;
      }
    }
    if (anyChanged) this.minDirtyIndex = 0;
    return anyChanged;
  }

  invalidateItemSizesFrom(
    start: number,
    clearPriors: boolean,
    keptPairs?: ArrayLike<number>,
    keptCount = 0,
  ): void {
    if (clearPriors) this.typeStats = [];
    const kept = new Set<number>();
    if (!clearPriors && keptPairs != null) {
      for (let p = 0; p < keptCount; p++) kept.add(keptPairs[p * 2]);
    }
    if (this.sparseMode) {
      for (const idx of Array.from(this.sparseMeasured.keys())) {
        if (idx >= start && !kept.has(idx)) this.sparseMeasured.delete(idx);
      }
      this.sparseDirty = true;
      this.ensureSparseClean();
      this.layoutVersion++;
      return;
    }
    for (let i = Math.max(0, start); i < this.itemCount; ++i) {
      if (kept.has(i) && this.measured[i] !== 0) continue;
      this.measured[i] = 0;
      this.geometryChanged = this.geometryChanged || this.sizes[i] !== this.estimateForType(this.types[i]);
      this.sizes[i] = this.estimateForType(this.types[i]);
    }
    this.pruneFrozen();
    this.rebuildTypeObservations();
    this.minDirtyIndex = Math.min(this.minDirtyIndex, start);
  }

  remapItemSizes(pairs: ArrayLike<number>, pairCount: number): boolean {
    if (pairCount <= 0 || this.itemCount === 0) return false;
    if (this.sparseMode) {
      const next = new Map<number, number>();
      for (let p = 0; p < pairCount; p++) {
        const oldIdx = Math.trunc(pairs[p * 2]);
        const newIdx = Math.trunc(pairs[p * 2 + 1]);
        const v = this.sparseMeasured.get(oldIdx);
        if (v !== undefined && newIdx >= 0 && newIdx < this.itemCount) next.set(newIdx, v);
      }
      this.sparseMeasured = next;
      this.sparseDirty = true;
      this.ensureSparseClean();
      this.layoutVersion++;
      return true;
    }
    const newSizes: number[] = new Array(this.itemCount);
    const newMeasured: number[] = new Array(this.itemCount).fill(0);
    for (let i = 0; i < this.itemCount; i++) {
      newSizes[i] = this.estimateForType(this.types[i]);
    }
    const sourceLimit = this.sizes.length;
    for (let p = 0; p < pairCount; p++) {
      const oldRaw = pairs[p * 2];
      const newRaw = pairs[p * 2 + 1];
      if (!(oldRaw >= 0) || !(newRaw >= 0) || oldRaw > 2000000000 || newRaw > 2000000000) {
        continue;
      }
      const oldIdx = Math.trunc(oldRaw);
      const newIdx = Math.trunc(newRaw);
      if (oldIdx >= sourceLimit || newIdx >= this.itemCount) continue;
      if (this.measured[oldIdx] === 0) continue;
      newSizes[newIdx] = this.sizes[oldIdx];
      newMeasured[newIdx] = this.measured[oldIdx];
    }
    let anyChanged = false;
    for (let i = 0; i < this.itemCount; i++) {
      if (this.measured[i] !== newMeasured[i]) {
        this.measured[i] = newMeasured[i];
        anyChanged = true;
      }
      if (this.sizes[i] !== newSizes[i]) {
        this.geometryChanged = this.geometryChanged || this.sizes[i] !== newSizes[i];
        this.sizes[i] = newSizes[i];
        anyChanged = true;
        this.minDirtyIndex = Math.min(this.minDirtyIndex, i);
      }
    }
    if (this.frozen.size > 0) {
      const moved = new Map<number, number>();
      for (let p = 0; p < pairCount; p++) {
        const oldRaw = pairs[p * 2];
        const newRaw = pairs[p * 2 + 1];
        if (!(oldRaw >= 0) || !(newRaw >= 0) || oldRaw > 2000000000 || newRaw > 2000000000) continue;
        const value = this.frozen.get(Math.trunc(oldRaw));
        if (value !== undefined) moved.set(Math.trunc(newRaw), value);
      }
      this.frozen = moved;
    }
    this.pruneFrozen();
    this.rebuildTypeObservations();
    return this.applyTypeMeans() || anyChanged;
  }

  resetAll(): void {
    this.sparseMode = false;
    this.sparseMeasured.clear();
    this.sparseTypes.clear();
    this.sparseRowKeys = [];
    this.sparseRowCumDelta = [];
    this.sparseRowValues.clear();
    this.sparseDirty = true;
    this.sizes = [];
    this.offsets = [];
    this.measured = [];
    this.types = [];
    this.typeStats = [];
    this.spans = [];
    this.rowStart = [];
    this.columnCount = 1;
    this.itemCount = 0;
    this.estimate = 0;
    this.totalSize = 0;
    this.estimatesFrozen = false;
    this.minDirtyIndex = NOTHING_DIRTY;
    this.layoutVersion = 0;
    this.geometryChanged = false;
    this.lastSampleTimeMs = -1;
    this.lastSampleOffset = 0;
    this.velocity = 0;
    this.stallMs = 0;
    this.stallAtMs = -1;
    this.clearRegime();
  }

  setItemTypes(types: ArrayLike<number> | null, count: number): boolean {
    return this.assignTypes(0, types, count, true);
  }

  setItemTypesRange(start: number, types: ArrayLike<number> | null, count: number): boolean {
    if (start < 0 || start >= this.itemCount) return true;
    return this.assignTypes(start, types, Math.min(count, this.itemCount - start), false);
  }

  private assignTypes(start: number, types: ArrayLike<number> | null, count: number, replaceAll: boolean): boolean {
    if (this.sparseMode) {
      if (replaceAll) this.sparseTypes.clear();
      const end = replaceAll
        ? Math.min(this.itemCount, Math.max(0, count))
        : start + Math.min(this.itemCount - start, Math.max(0, count));
      let allTracked = true;
      for (let i = start; i < end; i++) {
        const k = i - start;
        const type = types != null && k < count ? types[k] : 0;
        if (type >= MAX_TYPE_STATS) allTracked = false;
        if (type === 0) this.sparseTypes.delete(i);
        else this.sparseTypes.set(i, type);
      }
      return allTracked;
    }
    while (this.types.length < this.itemCount) this.types.push(0);
    const end = replaceAll ? this.itemCount : start + Math.min(this.itemCount - start, Math.max(0, count));
    let allTracked = true;
    let measuredTypeChanged = false;
    for (let i = start; i < end; i++) {
      const k = i - start;
      const type = types != null && k < count ? types[k] : 0;
      if (type >= MAX_TYPE_STATS) allTracked = false;
      measuredTypeChanged ||= this.types[i] !== type && this.measured[i] !== 0;
      this.types[i] = type;
    }
    if (measuredTypeChanged) this.rebuildTypeObservations();
    for (let i = start; i < end; i++) {
      if (this.measured[i] !== 0) continue;
      const target = this.estimateForType(this.types[i]);
      if (this.sizes[i] !== target) {
        this.geometryChanged = this.geometryChanged || this.sizes[i] !== target;
        this.sizes[i] = target;
        this.minDirtyIndex = Math.min(this.minDirtyIndex, i);
      }
    }
    if (measuredTypeChanged) this.applyTypeMeans();
    return allTracked;
  }

  countUnmeasured(from: number, to: number): number {
    const lo = Math.max(0, from);
    const hi = Math.min(this.itemCount, to);
    if (lo >= hi) return 0;
    if (this.sparseMode) {
      let measured = 0;
      for (const idx of this.sparseMeasured.keys()) {
        if (idx >= lo && idx < hi) measured++;
      }
      return hi - lo - measured;
    }
    let unmeasured = 0;
    for (let i = lo; i < hi; i++) {
      if (this.measured[i] === 0) unmeasured++;
    }
    return unmeasured;
  }

  seedTypeMeans(pairs: ArrayLike<number>, pairCount: number, scale: number): boolean {
    if (!this.typeAverages || pairCount <= 0) return false;
    let anySeeded = false;
    for (let p = 0; p < pairCount; p++) {
      const type = Math.trunc(pairs[2 * p]);
      const mean = roundToOctave(pairs[2 * p + 1] * scale);
      if (type <= 0 || type >= MAX_TYPE_STATS || !(mean > 0)) continue;
      while (this.typeStats.length <= type) {
        this.typeStats.push({mean: 0, appliedMean: 0, num: 0, seeded: false});
      }
      const stats = this.typeStats[type];
      if (stats.num > 0) continue;
      stats.mean = mean;
      stats.appliedMean = mean;
      stats.seeded = true;
      anySeeded = true;
    }
    if (!anySeeded) return false;
    let anyChanged = false;
    for (let i = 0; i < this.itemCount; i++) {
      if (this.measured[i] !== 0) continue;
      const target = this.estimateForType(this.types[i]);
      if (this.sizes[i] !== target) {
        this.geometryChanged = this.geometryChanged || this.sizes[i] !== target;
        this.sizes[i] = target;
        anyChanged = true;
        this.minDirtyIndex = Math.min(this.minDirtyIndex, i);
      }
    }
    return anyChanged;
  }

  setTypeAverages(enabled: boolean): void {
    if (this.typeAverages === enabled) return;
    this.typeAverages = enabled;
    this.typeStats = [];
    if (enabled) this.rebuildTypeObservations();
  }

  getTotalSize(): number {
    if (this.sparseMode) {
      this.ensureSparseClean();
      return this.totalSize;
    }
    this.ensureClean();
    return this.totalSize;
  }

  getOffset(index: number): number {
    if (index < 0 || index >= this.itemCount) return 0;
    if (this.sparseMode) {
      const row = this.columnCount <= 1 ? index : Math.floor(index / this.columnCount);
      return this.sparseRowOffset(row);
    }
    this.ensureClean();
    return this.offsets[index];
  }

  getSize(index: number): number {
    if (index < 0 || index >= this.itemCount) return 0;
    if (this.sparseMode) {
      return this.sparseMeasured.get(index) ?? this.estimateForType(this.sparseTypes.get(index) ?? 0);
    }
    return this.sizes[index];
  }

  getLayoutVersion(): number {
    if (this.sparseMode) {
      this.ensureSparseClean();
      return this.layoutVersion;
    }
    this.ensureClean();
    return this.layoutVersion;
  }

  readLayout(start: number, count: number, out: Float64Array, capacityDoubles: number): number {
    if (capacityDoubles < 4) return -1;
    if (this.sparseMode) this.ensureSparseClean();
    else this.ensureClean();
    const inside = start >= 0 && start < this.itemCount;
    const first = inside ? start : 0;
    const available = inside ? Math.min(Math.max(0, count), this.itemCount - first) : 0;
    out[0] = this.layoutVersion;
    out[1] = this.totalSize;
    out[2] = first;
    out[3] = available;
    if (capacityDoubles < 4 + available * 2) return -1;
    let cursor = 4;
    for (let i = first; i < first + available; i++) {
      out[cursor++] = this.sparseMode ? this.getOffset(i) : this.offsets[i];
      out[cursor++] = this.sparseMode ? this.getSize(i) : this.sizes[i];
    }
    return available;
  }

  fillTypeStats(out: Float64Array, capacityDoubles: number, outputScale: number): number {
    let count = 0;
    for (const stats of this.typeStats) {
      if (stats.num > 0) count++;
    }
    if (capacityDoubles < count * 3) return -1;
    let cursor = 0;
    for (let type = 0; type < this.typeStats.length; type++) {
      const stats = this.typeStats[type];
      if (stats.num === 0) continue;
      out[cursor++] = type;
      out[cursor++] = stats.mean * outputScale;
      out[cursor++] = stats.num;
    }
    return count;
  }

  getTypeStatsSnapshot(): Array<{typeId: number; mean: number; num: number}> {
    const out: Array<{typeId: number; mean: number; num: number}> = [];
    for (let t = 0; t < this.typeStats.length; t++) {
      const stats = this.typeStats[t];
      if (stats.num > 0 || stats.seeded) out.push({typeId: t, mean: stats.mean, num: stats.num});
    }
    return out;
  }

  getEngagedRange(scrollOffset: number, viewportHeight: number, drawDistance: number): EngagedRange {
    const now = this.directionalBuffers ? this.clock() : 0;
    if (this.directionalBuffers && scrollOffset !== this.lastSampleOffset) {
      let advanceBaseline = true;
      let sampled = false;
      let stale = false;
      if (this.lastSampleTimeMs >= 0) {
        const dt = now - this.lastSampleTimeMs;
        if (dt > VELOCITY_STALE_MS) {
          this.velocity = 0;
          sampled = true;
          stale = true;
        } else if (dt >= VELOCITY_MIN_SAMPLE_MS) {
          this.velocity = ((scrollOffset - this.lastSampleOffset) / dt) * 1000;
          sampled = true;
          if (dt >= STALL_MIN_MS) {
            this.stallMs =
              this.stallAtMs >= 0 && now - this.stallAtMs <= STALL_MEMORY_MS ? Math.max(this.stallMs, dt) : dt;
            this.stallAtMs = now;
          }
        } else {
          advanceBaseline = false;
        }
      }
      if (advanceBaseline) {
        this.lastSampleTimeMs = now;
        this.lastSampleOffset = scrollOffset;
      }
      if (sampled) {
        let candidate = 0;
        if (Math.abs(this.velocity) >= DIRECTIONAL_MIN_VELOCITY) {
          candidate = this.velocity > 0 ? 1 : -1;
        } else if (this.regime !== 0 && this.velocity * this.regime >= DIRECTIONAL_HOLD_VELOCITY) {
          candidate = this.regime;
        }
        const slowInRegime = candidate === 0 && this.regime !== 0 && !stale && this.velocity * this.regime >= 0;
        this.slowSamples = slowInRegime ? this.slowSamples + 1 : 0;
        if (candidate === this.regime) {
          this.pendingRegime = 0;
          this.pendingRegimeCount = 0;
        } else if (slowInRegime && this.slowSamples < REGIME_EXIT_SAMPLES) {
          this.pendingRegime = 0;
          this.pendingRegimeCount = 0;
        } else if (candidate === 0 || this.regime !== 0) {
          this.regime = 0;
          this.pendingRegime = candidate;
          this.pendingRegimeCount = candidate === 0 ? 0 : 1;
        } else if (candidate === this.pendingRegime) {
          if (++this.pendingRegimeCount >= REGIME_CONFIRM_SAMPLES) {
            this.regime = candidate;
            this.pendingRegime = 0;
            this.pendingRegimeCount = 0;
          }
        } else {
          this.pendingRegime = candidate;
          this.pendingRegimeCount = 1;
        }
      }
    }
    const regime = this.directionalBuffers ? this.regime : 0;
    const leadStep = Math.max(1, drawDistance * 0.5);
    const stalling = regime !== 0 && this.stallAtMs >= 0 && now - this.stallAtMs <= STALL_MEMORY_MS;
    const lead = !stalling
      ? 0
      : Math.floor(
          Math.min(
            (Math.abs(this.velocity) * (this.stallMs + STALL_LEAD_MARGIN_MS)) / 1000,
            viewportHeight * LEAD_AHEAD_MAX_VIEWPORTS,
          ) / leadStep,
        ) * leadStep;
    const ahead = Math.max(drawDistance * BUFFER_AHEAD_RATIO, lead);
    let topBuffer =
      regime === 0
        ? drawDistance
        : regime > 0
          ? drawDistance * BUFFER_BEHIND_RATIO
          : ahead;
    let bottomBuffer =
      regime === 0
        ? drawDistance
        : regime > 0
          ? ahead
          : drawDistance * BUFFER_BEHIND_RATIO;
    if (this.sparseMode) this.ensureSparseClean();
    else this.ensureClean();
    const inside = scrollOffset < this.totalSize;
    const unusedTop = inside ? Math.max(0, topBuffer - scrollOffset) : 0;
    const unusedBottom = inside ? Math.max(0, scrollOffset + viewportHeight + bottomBuffer - this.totalSize) : 0;
    topBuffer += unusedBottom;
    bottomBuffer += unusedTop;
    if (this.itemCount === 0 || viewportHeight <= 0) {
      return {start: 0, end: -1, version: this.layoutVersion};
    }
    const top = Math.max(0, scrollOffset - topBuffer);
    const bottom = Math.min(this.totalSize, scrollOffset + viewportHeight + bottomBuffer);
    if (this.totalSize <= top) {
      const lastStart =
        this.columnCount > 1
          ? this.sparseMode
            ? Math.floor((this.itemCount - 1) / this.columnCount) * this.columnCount
            : this.rowStart.length > 0
              ? this.rowStart[this.itemCount - 1]
              : this.itemCount - 1
          : this.itemCount - 1;
      return {start: lastStart, end: this.itemCount - 1, version: this.layoutVersion};
    }
    let start: number;
    let end: number;
    if (this.sparseMode) {
      const startRow = this.sparseLastRowAtOrBelow(top);
      const endRow = this.sparseLastRowBelow(bottom);
      start = this.columnCount <= 1 ? startRow : startRow * this.columnCount;
      end =
        endRow < 0
          ? start
          : this.columnCount <= 1
            ? endRow
            : Math.min(this.itemCount - 1, (endRow + 1) * this.columnCount - 1);
      end = Math.min(Math.max(end, start), this.itemCount - 1);
    } else {
      start = upperBound(this.offsets, 1, this.itemCount, top) - 1;
      end = lowerBound(this.offsets, start, this.itemCount, bottom) - 1;
      end = Math.min(Math.max(end, start), this.itemCount - 1);
      if (this.columnCount > 1) {
        start = this.rowStart[start];
        const endRow = this.rowStart[end];
        while (end + 1 < this.itemCount && this.rowStart[end + 1] === endRow) end++;
      }
    }
    return {start, end, version: this.layoutVersion};
  }

  fillLayoutSlab(
    out: Float64Array,
    capacityDoubles: number,
    scrollOffset: number,
    viewportHeight: number,
    drawDistance: number,
    outputScale: number,
  ): number {
    if (capacityDoubles < 4) return -1;
    const range = this.getEngagedRange(scrollOffset, viewportHeight, drawDistance);
    const count = range.end >= range.start ? range.end - range.start + 1 : 0;
    if (capacityDoubles < 4 + count * 2) return -1;
    out[0] = range.version;
    out[1] = this.totalSize * outputScale;
    out[2] = range.start;
    out[3] = range.end;
    let cursor = 4;
    for (let i = range.start; i < range.start + count; i++) {
      out[cursor++] = (this.sparseMode ? this.getOffset(i) : this.offsets[i]) * outputScale;
      out[cursor++] = (this.sparseMode ? this.getSize(i) : this.sizes[i]) * outputScale;
    }
    return count;
  }

  private ensureClean(): void {
    if (this.minDirtyIndex === NOTHING_DIRTY) return;
    let anyChanged = this.geometryChanged;
    this.geometryChanged = false;
    if (this.columnCount <= 1) {
      let off =
        this.minDirtyIndex === 0
          ? 0
          : this.offsets[this.minDirtyIndex - 1] + this.sizes[this.minDirtyIndex - 1];
      for (let i = this.minDirtyIndex; i < this.itemCount; i++) {
        if (this.offsets[i] !== off) {
          this.offsets[i] = off;
          anyChanged = true;
        }
        off += this.sizes[i];
      }
      if (this.totalSize !== off) {
        this.totalSize = off;
        anyChanged = true;
      }
    } else {
      while (this.rowStart.length < this.itemCount) this.rowStart.push(0);
      let start = this.itemCount > 0 ? Math.min(this.minDirtyIndex, this.itemCount - 1) : 0;
      if (start > 0) start = this.rowStart[start];
      let off = 0;
      if (start > 0) {
        const prevRow = this.rowStart[start - 1];
        let prevRowMax = 0;
        for (let j = prevRow; j < start; j++) prevRowMax = Math.max(prevRowMax, this.sizes[j]);
        off = this.offsets[prevRow] + prevRowMax;
      }
      let i = start;
      while (i < this.itemCount) {
        const rowBegin = i;
        let used = 0;
        let rowMax = 0;
        while (i < this.itemCount) {
          const span = this.spanAt(i);
          if (used > 0 && used + span > this.columnCount) break;
          if (this.offsets[i] !== off) {
            this.offsets[i] = off;
            anyChanged = true;
          }
          this.rowStart[i] = rowBegin;
          rowMax = Math.max(rowMax, this.sizes[i]);
          used += span;
          i++;
          if (used >= this.columnCount) break;
        }
        off += rowMax;
      }
      if (this.totalSize !== off) {
        this.totalSize = off;
        anyChanged = true;
      }
    }
    this.minDirtyIndex = NOTHING_DIRTY;
    if (anyChanged) this.layoutVersion++;
  }

  private recordMeasurement(index: number, size: number): void {
    const state = this.measured[index];
    if (state === MEASURED_UNSTABLE) return;
    if (state === MEASURED_RESIZED && size > 0 && this.sizes[index] > 0) {
      if (this.typeAverages) this.frozen.set(index, this.sizes[index]);
      this.measured[index] = MEASURED_UNSTABLE;
      return;
    }
    this.updateTypeMean(index, state !== 0, this.sizes[index], size);
    this.measured[index] = state === 0 ? MEASURED_ONCE : MEASURED_RESIZED;
  }

  private pruneFrozen(): void {
    for (const index of Array.from(this.frozen.keys())) {
      if (index >= this.itemCount || this.measured[index] !== MEASURED_UNSTABLE) this.frozen.delete(index);
    }
  }

  private updateTypeMean(index: number, wasMeasured: boolean, prevSize: number, newSize: number): void {
    if (!this.typeAverages) return;
    const type = index < this.types.length ? this.types[index] : 0;
    if (type >= MAX_TYPE_STATS) return;
    while (this.typeStats.length <= type) {
      this.typeStats.push({mean: 0, appliedMean: 0, num: 0, seeded: false});
    }
    const stats = this.typeStats[type];
    if (wasMeasured && prevSize > 0) {
      if (newSize <= 0) {
        if (stats.num > 1) stats.mean = (stats.mean * stats.num - prevSize) / (stats.num - 1);
        if (stats.num > 0) stats.num--;
        if (stats.num === 0) stats.seeded = stats.mean > 0;
      } else if (stats.num > 0) {
        stats.mean += (newSize - prevSize) / stats.num;
      }
    } else if (newSize > 0) {
      stats.mean = (stats.mean * stats.num + newSize) / (stats.num + 1);
      stats.num++;
    }
  }

  private resetTypeObservations(resetApplied = true): void {
    for (const stats of this.typeStats) {
      stats.seeded = stats.mean > 0;
      stats.num = 0;
      if (resetApplied) stats.appliedMean = stats.mean;
    }
  }

  private rebuildTypeObservations(): void {
    if (!this.typeAverages) return;
    this.resetTypeObservations(false);
    for (let i = 0; i < this.itemCount; i++) {
      if (this.measured[i] === 0) continue;
      if (this.measured[i] !== MEASURED_UNSTABLE) {
        this.updateTypeMean(i, false, 0, this.sizes[i]);
        continue;
      }
      const frozen = this.frozen.get(i);
      if (frozen !== undefined) this.updateTypeMean(i, false, 0, frozen);
    }
  }

  private applyTypeMeans(): boolean {
    if (!this.typeAverages || this.typeStats.length === 0 || this.estimatesFrozen) return false;
    let anyDrifted = false;
    for (const stats of this.typeStats) {
      if (stats.num > 0 && Math.abs(stats.mean - stats.appliedMean) > typeMeanSweepBar(stats.appliedMean)) {
        anyDrifted = true;
      }
    }
    if (!anyDrifted) return false;
    let anyChanged = false;
    for (let i = 0; i < this.itemCount; i++) {
      if (this.measured[i] !== 0) continue;
      const type = i < this.types.length ? this.types[i] : 0;
      if (type >= this.typeStats.length || this.typeStats[type].num === 0) continue;
      const stats = this.typeStats[type];
      if (Math.abs(stats.mean - stats.appliedMean) <= typeMeanSweepBar(stats.appliedMean)) continue;
      const rounded = roundToOctave(stats.mean);
      if (this.sizes[i] !== rounded) {
        this.geometryChanged = this.geometryChanged || this.sizes[i] !== rounded;
        this.sizes[i] = rounded;
        anyChanged = true;
        this.minDirtyIndex = Math.min(this.minDirtyIndex, i);
      }
    }
    for (const stats of this.typeStats) {
      if (stats.num > 0 && Math.abs(stats.mean - stats.appliedMean) > typeMeanSweepBar(stats.appliedMean)) {
        stats.appliedMean = stats.mean;
      }
    }
    return anyChanged;
  }

  private estimateForType(type: number): number {
    if (
      this.typeAverages &&
      type < this.typeStats.length &&
      (this.typeStats[type].num > 0 || this.typeStats[type].seeded)
    ) {
      const published = this.typeStats[type].appliedMean;
      return published > 0 ? roundToOctave(published) : this.estimate;
    }
    return this.estimate;
  }
}

export type HybridMirrorConfig = {
  measurementEpsilon?: number;
  directionalBuffers?: boolean;
  typeAverages?: boolean;
  asyncRangeDelivery?: boolean;
};

export type HybridMirrorProps = {
  itemCount: number;
  estimatedItemSize: number;
  drawDistance: number;
  horizontal?: boolean;
  numColumns?: number;
  onRangeChange?:
    | ((start: number, end: number, layoutVersion: number, offset: number) => void)
    | null;
};

export class HybridNitroListEngineMirror implements NitroListEngine {
  readonly core = new LayoutCoreMirror();
  name = 'NitroListEngineMirror';
  equals = (other: unknown): boolean => other === this;
  toString(): string {
    return this.name;
  }

  private scrollOffset = 0;
  private viewportWidth = 0;
  private viewportHeight = 0;
  private drawDistance = 0;
  private horizontal = false;
  private lastStart = -1;
  private lastEnd = -2;
  private lastVersion = -1;
  private isUpdatingProps = false;
  private rangeCallback:
    | ((start: number, end: number, layoutVersion: number, offset: number) => void)
    | null = null;

  readonly callLog: string[] = [];
  readonly jsBuffers: string[] = [];
  readonly dataCommits: number[][] = [];
  readonly reads = {offset: 0, size: 0, layout: 0, layoutItems: 0};
  private readonly asyncRangeDelivery: boolean;
  private readonly explicitEpsilon: boolean;
  disposed = false;

  constructor(config: HybridMirrorConfig = {}) {
    this.explicitEpsilon = config.measurementEpsilon != null;
    this.core.setMeasurementEpsilon(config.measurementEpsilon ?? 0.51);
    this.core.setDirectionalBuffers(config.directionalBuffers ?? false);
    this.core.setTypeAverages(config.typeAverages ?? true);
    this.asyncRangeDelivery = config.asyncRangeDelivery ?? false;
  }

  get memorySize(): number {
    return 0;
  }

  dispose(): void {
    this.callLog.push('dispose');
    this.disposed = true;
  }

  private requireNative(method: string, ...buffers: ArrayBuffer[]): void {
    for (const buffer of buffers) {
      if (!isNativeArrayBufferForTests(buffer)) this.jsBuffers.push(method);
    }
  }

  get onRangeChange():
    | ((start: number, end: number, layoutVersion: number, offset: number) => void)
    | undefined {
    return this.rangeCallback ?? undefined;
  }

  set onRangeChange(
    value: ((start: number, end: number, layoutVersion: number, offset: number) => void) | undefined,
  ) {
    this.applyProps({onRangeChange: value ?? null});
  }

  private dataItemCount = 0;
  updateData(config: ArrayBuffer, types: ArrayBuffer, spans: ArrayBuffer,
    fixedSizes: ArrayBuffer, remap: ArrayBuffer): void {
    this.callLog.push('updateData');
    this.requireNative('updateData', config, types, spans, fixedSizes, remap);
    const c = new Float64Array(config);
    this.dataCommits.push(Array.from(c));
    this.dataRevision = c[8];
    const count = c[1];
    this.isUpdatingProps = true;
    this.drawDistance = c[3];
    this.horizontal = c[4] !== 0;
    if (!this.explicitEpsilon) this.core.setMeasurementEpsilon(c[6]);
    this.core.setEstimate(c[2]);
    if (count > this.dataItemCount) this.core.setItemCount(count);
    if (c[7] !== 0) this.core.invalidateItemSizesFrom(0, true);
    else if (c[13] > 0) this.core.remapItemSizes(new Float64Array(remap), c[13]);
    else if (c[9] >= 0) this.core.invalidateItemSizesFrom(c[9], false, new Float64Array(fixedSizes), c[12]);
    this.core.setItemCount(count);
    this.dataItemCount = count;
    this.core.setColumnCount(c[5]);
    const typed = new Uint16Array(types).subarray(c[15]);
    if (c[10] === 0) this.core.setItemTypes(typed, c[11]);
    else if (c[10] > 0) this.core.setItemTypesRange(c[10], typed, c[11]);
    if (c[14] > 0) this.core.setItemSpans(new Uint16Array(spans), c[14] + c[16]);
    if (c[12] > 0) this.core.setItemSizes(new Float64Array(fixedSizes), c[12], 1);
    this.isUpdatingProps = false;
    this.maybeEmitRange();
  }

  configure(
    itemCount: number,
    estimatedItemSize: number,
    drawDistance: number,
    horizontal: boolean,
    numColumns: number,
    measurementEpsilon: number,
  ): void {
    this.callLog.push('configure');
    if (!this.explicitEpsilon) this.core.setMeasurementEpsilon(measurementEpsilon);
    this.applyProps({itemCount, estimatedItemSize, drawDistance, horizontal, numColumns});
  }

  applyProps(props: Partial<HybridMirrorProps>): void {
    this.isUpdatingProps = true;
    if (props.itemCount != null) this.core.setItemCount(Math.max(0, Math.trunc(props.itemCount)));
    if (props.estimatedItemSize != null) this.core.setEstimate(props.estimatedItemSize);
    if (props.drawDistance != null) this.drawDistance = props.drawDistance;
    if (props.horizontal != null) this.horizontal = props.horizontal;
    if (props.numColumns != null) this.core.setColumnCount(props.numColumns);
    if (props.onRangeChange !== undefined && props.onRangeChange !== this.rangeCallback) {
      this.rangeCallback = props.onRangeChange ?? null;
      this.lastStart = -1;
      this.lastEnd = -2;
      this.lastVersion = -1;
    }
    this.isUpdatingProps = false;
    this.maybeEmitRange();
  }

  getViewportSize(): {width: number; height: number} {
    return {width: this.viewportWidth, height: this.viewportHeight};
  }

  private mainViewport(): number {
    return this.horizontal ? this.viewportWidth : this.viewportHeight;
  }

  getScrollOffset(): number {
    return this.scrollOffset;
  }

  setScrollOffset(offset: number): void {
    this.callLog.push('setScrollOffset');
    if (offset === this.scrollOffset) return;
    this.scrollOffset = offset;
    ++this.snapshotSequence;
    this.maybeEmitRange();
  }

  private dataRevision = 0;
  private snapshotSequence = 0;
  private pendingSnapshot: Float64Array | null = null;
  private fillSnapshot(slab: ArrayBuffer, delta = 0): number {
    const out = new Float64Array(slab);
    if (out.length < 12) return -1;
    const range = this.core.getEngagedRange(this.scrollOffset, this.mainViewport(), this.drawDistance);
    const count = Math.max(0, range.end - range.start + 1);
    const required = 12 + count * 2;
    const target = out.length < required ? new Float64Array(required) : out;
    this.core.fillLayoutSlab(target.subarray(8), required - 8, this.scrollOffset, this.mainViewport(), this.drawDistance, 1);
    target.copyWithin(0, 8, 12);
    const changed = range.start !== this.lastStart || range.end !== this.lastEnd || range.version !== this.lastVersion;
    target.set([1, 12, this.dataRevision, ++this.snapshotSequence, this.scrollOffset, delta,
      count === 0 ? 2 : changed ? 1 : 0, required], 4);
    this.lastStart = range.start; this.lastEnd = range.end; this.lastVersion = range.version;
    if (target !== out) {
      this.pendingSnapshot = target;
      out.set(target.subarray(0, 12)); out[10] = -1;
      return -1;
    }
    return count;
  }
  readSnapshot(sequence: number, slab: ArrayBuffer): number {
    this.callLog.push('readSnapshot');
    this.requireNative('readSnapshot', slab);
    const pending = this.pendingSnapshot;
    if (pending == null || pending[7] !== sequence || sequence !== this.snapshotSequence || pending[6] !== this.dataRevision || pending[0] !== this.core.getLayoutVersion() || pending[8] !== this.scrollOffset) return -2;
    const out = new Float64Array(slab);
    if (out.length < pending.length) return -1;
    out.set(pending);
    return Math.max(0, out[3] - out[2] + 1);
  }
  setItemSizesAndFill(pairs: ArrayBuffer, pairCount: number, anchorIndex: number,
    revision: number, slab: ArrayBuffer): number {
    this.callLog.push('setItemSizesAndFill');
    this.requireNative('setItemSizesAndFill', pairs, slab);
    if (revision !== this.dataRevision || pairCount < 0 || pairCount * 16 > pairs.byteLength) return -2;
    const typed = new Float64Array(pairs);
    let delta = 0;
    if (anchorIndex >= 0) delta = this.core.setItemSizesAnchored(typed, pairCount, 1, anchorIndex);
    else this.core.setItemSizes(typed, pairCount, 1);
    return this.fillSnapshot(slab, delta);
  }
  setScrollOffsetAndFill(offset: number, slab: ArrayBuffer): number {
    this.callLog.push('setScrollOffsetAndFill');
    this.requireNative('setScrollOffsetAndFill', slab);
    this.scrollOffset = offset;
    return this.fillSnapshot(slab);
  }

  resetScrollVelocity(): void {
    this.callLog.push('resetScrollVelocity');
    this.core.resetScrollVelocity();
  }

  setEstimatesFrozen(frozen: boolean): void {
    this.callLog.push(`setEstimatesFrozen:${frozen}`);
    if (this.core.setEstimatesFrozen(frozen)) {
      this.maybeEmitRange();
    }
  }

  setViewport(width: number, height: number): void {
    this.callLog.push('setViewport');
    if (width === this.viewportWidth && height === this.viewportHeight) return;
    ++this.snapshotSequence;
    this.viewportWidth = width;
    this.viewportHeight = height;
    this.maybeEmitRange();
  }

  setItemSize(index: number, size: number): void {
    this.callLog.push('setItemSize');
    if (!this.core.setItemSize(index, size)) return;
    this.maybeEmitRange();
  }

  setItemSizesBatch(pairs: ArrayBuffer, emitRange: boolean): void {
    this.callLog.push('setItemSizesBatch');
    this.requireNative('setItemSizesBatch', pairs);
    const typed = new Float64Array(pairs);
    const pairCount = typed.length >> 1;
    if (pairCount === 0) return;
    const changed = this.core.setItemSizes(typed, pairCount, 1);
    if (!changed) return;
    if (emitRange) this.maybeEmitRange();
  }

  setItemSizesBatchAnchored(pairs: ArrayBuffer, anchorIndex: number, emitRange: boolean): number {
    this.callLog.push('setItemSizesBatchAnchored');
    this.requireNative('setItemSizesBatchAnchored', pairs);
    const typed = new Float64Array(pairs);
    const pairCount = typed.length >> 1;
    if (pairCount === 0) return 0;
    const diff = this.core.setItemSizesAnchored(typed, pairCount, 1, Math.trunc(anchorIndex));
    if (emitRange) this.maybeEmitRange();
    return diff;
  }

  resetItemSizes(): void {
    this.callLog.push('resetItemSizes');
    if (this.core.resetItemSizes()) {
      this.maybeEmitRange();
    }
  }

  remapItemSizes(pairs: ArrayBuffer): void {
    this.callLog.push('remapItemSizes');
    this.requireNative('remapItemSizes', pairs);
    const typed = new Float64Array(pairs);
    const pairCount = typed.length >> 1;
    if (pairCount === 0) return;
    if (this.core.remapItemSizes(typed, pairCount)) {
      this.maybeEmitRange();
    }
  }

  setItemSpans(spans: ArrayBuffer): void {
    this.callLog.push('setItemSpans');
    this.requireNative('setItemSpans', spans);
    const typed = new Uint16Array(spans);
    if (this.core.setItemSpans(typed.length === 0 ? null : typed, typed.length)) {
      this.maybeEmitRange();
    }
  }

  setItemTypes(types: ArrayBuffer): boolean {
    this.callLog.push('setItemTypes');
    this.requireNative('setItemTypes', types);
    const typed = new Uint16Array(types);
    const allTracked = this.core.setItemTypes(typed.length === 0 ? null : typed, typed.length);
    this.maybeEmitRange();
    return allTracked;
  }

  setItemTypesRange(start: number, types: ArrayBuffer): boolean {
    this.callLog.push('setItemTypesRange');
    this.requireNative('setItemTypesRange', types);
    const typed = new Uint16Array(types);
    if (typed.length === 0) return true;
    const allTracked = this.core.setItemTypesRange(Math.trunc(start), typed, typed.length);
    this.maybeEmitRange();
    return allTracked;
  }

  countUnmeasured(from: number, to: number): number {
    return this.core.countUnmeasured(Math.trunc(from), Math.trunc(to));
  }

  seedTypeMeans(pairs: ArrayBuffer): void {
    this.callLog.push('seedTypeMeans');
    this.requireNative('seedTypeMeans', pairs);
    const typed = new Float64Array(pairs);
    const pairCount = typed.length >> 1;
    if (pairCount === 0) return;
    if (this.core.seedTypeMeans(typed, pairCount, 1)) {
      this.maybeEmitRange();
    }
  }

  fillLayoutSlab(slab: ArrayBuffer): number {
    this.callLog.push('fillLayoutSlab');
    this.requireNative('fillLayoutSlab', slab);
    return this.fillSnapshot(slab);
  }

  fillTypeStats(out: ArrayBuffer): number {
    this.callLog.push('fillTypeStats');
    this.requireNative('fillTypeStats', out);
    const capacity = out.byteLength / 8;
    if (capacity === 0) return -1;
    return this.core.fillTypeStats(new Float64Array(out), capacity, 1);
  }

  getItemOffset(index: number): number {
    this.reads.offset++;
    return this.core.getOffset(Math.trunc(index));
  }

  getItemSize(index: number): number {
    this.reads.size++;
    return this.core.getSize(Math.trunc(index));
  }

  readLayout(start: number, count: number, out: ArrayBuffer): number {
    this.reads.layout++;
    this.requireNative('readLayout', out);
    const target = new Float64Array(out);
    if (target.length < 8 || !Number.isInteger(start) || !Number.isInteger(count) || count < 0) return -2;
    const written = this.core.readLayout(start, count, target.subarray(4), target.length - 4);
    target[0] = 1;
    target[1] = 8;
    target[2] = this.dataRevision;
    target[3] = 8 + target[7] * 2;
    if (written > 0) this.reads.layoutItems += written;
    return written;
  }

  getTotalSize(): number {
    return this.core.getTotalSize();
  }

  private static nextMirrorEngineId = 1;
  private readonly mirrorEngineId = HybridNitroListEngineMirror.nextMirrorEngineId++;
  private slotMaxParked = 12;
  private slotMainAxisGap = 0;
  private slotPaddingStart = 0;
  private stickyIndices: number[] = [];
  private stickyOffset = 0;
  private stickySize = 0;
  private mvcpEnabled = false;
  private mvcpAnchorIndex = -1;

  getEngineId(): number {
    return this.mirrorEngineId;
  }

  configureSlots(maxParked: number, mainAxisGap: number, paddingStart: number): void {
    this.callLog.push('configureSlots');
    this.slotMaxParked = maxParked;
    this.slotMainAxisGap = mainAxisGap;
    this.slotPaddingStart = paddingStart;
  }

  setStickyConfig(indices: ArrayBuffer, stickyOffset: number, stickySize: number): void {
    this.callLog.push('setStickyConfig');
    this.stickyIndices = Array.from(new Int32Array(indices));
    this.stickyOffset = stickyOffset;
    this.stickySize = stickySize;
  }

  setMvcpConfig(enabled: boolean, anchorIndex: number): void {
    this.callLog.push('setMvcpConfig');
    this.mvcpEnabled = enabled;
    this.mvcpAnchorIndex = anchorIndex;
  }

  reconcileSlots(_extraIndices: ArrayBuffer, _budgetSlots: number, outDeltas: ArrayBuffer): number {
    this.callLog.push('reconcileSlots');
    const out = new Int32Array(outDeltas);
    if (out.length < 8) return -1;
    const range = this.core.getEngagedRange(this.scrollOffset, this.mainViewport(), this.drawDistance);
    const count = Math.max(0, range.end - range.start + 1);
    out[0] = count;
    out[1] = count;
    out[2] = range.start;
    out[3] = range.end;
    out[4] = range.version;
    out[5] = this.stickyIndices.length > 0 ? this.stickyIndices[0] : -1;
    out[6] = 0;
    out[7] = 8 + count * 4;
    if (out.length < 8 + count * 4) return -1;
    for (let k = 0; k < count; k++) {
      const base = 8 + k * 4;
      out[base] = k;
      out[base + 1] = range.start + k;
      out[base + 2] = k + 1;
      out[base + 3] = 1 | 2 | 4;
    }
    void this.slotMaxParked;
    void this.slotMainAxisGap;
    void this.slotPaddingStart;
    void this.stickyOffset;
    void this.stickySize;
    void this.mvcpEnabled;
    void this.mvcpAnchorIndex;
    return count;
  }

  setSparseMode(enabled: boolean): void {
    this.callLog.push(`setSparseMode:${enabled}`);
    this.core.setSparseMode(enabled);
  }

  applyMutations(
    ops: ArrayBuffer,
    newLength: number,
    dataRevision: number,
    anchorIndex: number,
  ): number {
    this.callLog.push('applyMutations');
    if (dataRevision < this.dataRevision) return 0;
    const ints = new Int32Array(ops);
    const opCount = Math.floor(ints.length / 4);
    if (opCount <= 0) {
      this.dataRevision = dataRevision;
      return 0;
    }
    const prevCount = this.core.getItemCount();
    let trackedAnchor = anchorIndex >= 0 && anchorIndex < prevCount ? Math.trunc(anchorIndex) : -1;
    const oldOffset = trackedAnchor >= 0 ? this.core.getOffset(trackedAnchor) : 0;
    const moveIdx = (idx: number, from: number, to: number, count: number): number => {
      if (count <= 0 || from === to) return idx;
      if (idx >= from && idx < from + count) return to + (idx - from);
      const after = idx >= from + count ? idx - count : idx;
      return after >= to ? after + count : after;
    };
    let simLen = prevCount;
    for (let k = 0; k < opCount; k++) {
      const code = ints[k * 4];
      const a = ints[k * 4 + 1];
      const b = ints[k * 4 + 2];
      const c = ints[k * 4 + 3];
      if (code === 4) {
        simLen = Math.max(0, a);
        trackedAnchor = -1;
      } else if (code === 1) {
        const idx = Math.max(0, Math.min(a, simLen));
        const del = Math.max(0, Math.min(b, simLen - idx));
        const ins = Math.max(0, c);
        const delta = ins - del;
        simLen += delta;
        if (trackedAnchor >= 0) {
          if (trackedAnchor >= idx && trackedAnchor < idx + del) trackedAnchor = -1;
          else if (trackedAnchor >= idx + del) trackedAnchor += delta;
        }
      } else if (code === 2) {
        if (c > 0 && simLen > 0) {
          const from = Math.max(0, Math.min(a, simLen));
          const cnt = Math.max(0, Math.min(c, simLen - from));
          const to = Math.max(0, Math.min(b, simLen - cnt));
          if (trackedAnchor >= 0 && cnt > 0 && from !== to) {
            trackedAnchor = moveIdx(trackedAnchor, from, to, cnt);
          }
        }
      }
    }
    const changed = this.core.applyMutations(ints, opCount);
    const expectedLen = Math.max(0, Math.trunc(newLength));
    if (this.core.getItemCount() !== expectedLen) {
      this.core.setItemCount(expectedLen);
    }
    this.dataRevision = dataRevision;
    ++this.snapshotSequence;
    const deltaDp =
      trackedAnchor >= 0 && trackedAnchor < this.core.getItemCount()
        ? this.core.getOffset(trackedAnchor) - oldOffset
        : 0;
    if (changed || expectedLen !== prevCount) {
      this.maybeEmitRange();
    }
    return deltaDp;
  }

  private maybeEmitRange(): void {
    const cb = this.rangeCallback;
    if (cb == null || this.isUpdatingProps) return;
    const range = this.core.getEngagedRange(this.scrollOffset, this.mainViewport(), this.drawDistance);
    if (range.start === this.lastStart && range.end === this.lastEnd && range.version === this.lastVersion) {
      return;
    }
    this.lastStart = range.start;
    this.lastEnd = range.end;
    this.lastVersion = range.version;
    const offset = this.scrollOffset;
    if (this.asyncRangeDelivery) {
      setTimeout(() => cb(range.start, range.end, range.version, offset), 0);
      return;
    }
    cb(range.start, range.end, range.version, offset);
  }
}
