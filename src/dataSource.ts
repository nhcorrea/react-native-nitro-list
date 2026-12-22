import {useMemo, useRef, type DependencyList} from 'react';
import {nativeInt32Array} from './nativeBuffers';

export const MUTATION_OP_SPLICE = 1;
export const MUTATION_OP_MOVE = 2;
export const MUTATION_OP_UPDATE = 3;
export const MUTATION_OP_RESET = 4;

export const SPARSE_LAYOUT_MIN_ITEMS = 20_000;

export type DataSourceOperation =
  | {
      type: 'splice';
      index: number;
      deleteCount: number;
      insertCount: number;
    }
  | {
      type: 'move';
      from: number;
      to: number;
      count: number;
    }
  | {
      type: 'update';
      index: number;
      count: number;
      layout: 'preserve' | 'invalidate';
    }
  | {
      type: 'reset';
    };

export interface DataSourceMutationBatch {
  previousRevision: number;
  revision: number;
  previousLength: number;
  length: number;
  operations: readonly DataSourceOperation[];
}

export interface NitroListDataSource<ItemT> {
  getLength(): number;
  getItem(index: number): ItemT | undefined;
  getKey(index: number): string;
  getIndex?(key: string): number | undefined;
  getRevision(): number;
  subscribe(listener: (batch: DataSourceMutationBatch) => void): () => void;
}

export interface NitroListDataSourceOptions<ItemT> {
  getLength(): number;
  getItem(index: number): ItemT | undefined;
  getKey(index: number): string;
  getIndex?(key: string): number | undefined;
}

export interface MutableNitroListDataSource<ItemT> extends NitroListDataSource<ItemT> {
  insert(index: number, count?: number): void;
  remove(index: number, count?: number): void;
  move(from: number, to: number, count?: number): void;
  update(index: number, count?: number, layout?: 'preserve' | 'invalidate'): void;
  reset(): void;
  batch(fn: () => void): void;
}

export interface ValidatedDataSourceBatch {
  readonly valid: boolean;
  readonly isReset: boolean;
  readonly length: number;
  readonly revision: number;
  readonly operations: readonly DataSourceOperation[];
}

const RESET_OPS: readonly DataSourceOperation[] = Object.freeze([{type: 'reset'}]);

function isNonNegInt(n: number): boolean {
  return Number.isInteger(n) && n >= 0;
}

export function validateDataSourceBatch(
  batch: DataSourceMutationBatch,
  expectedRevision: number,
  expectedLength: number,
  actualSourceLength: number,
  actualSourceRevision: number,
): ValidatedDataSourceBatch {
  const safeLen = isNonNegInt(actualSourceLength) ? actualSourceLength : 0;
  const safeRev = Number.isFinite(actualSourceRevision) ? actualSourceRevision : expectedRevision + 1;

  if (
    batch == null ||
    !Number.isFinite(batch.previousRevision) ||
    !Number.isFinite(batch.revision) ||
    batch.previousRevision !== expectedRevision ||
    batch.revision <= batch.previousRevision ||
    batch.revision !== safeRev ||
    !isNonNegInt(batch.previousLength) ||
    !isNonNegInt(batch.length) ||
    batch.previousLength !== expectedLength ||
    batch.length !== safeLen ||
    !Array.isArray(batch.operations)
  ) {
    return {
      valid: false,
      isReset: true,
      length: safeLen,
      revision: safeRev,
      operations: RESET_OPS,
    };
  }

  if (batch.operations.length === 0) {
    return {
      valid: true,
      isReset: false,
      length: safeLen,
      revision: safeRev,
      operations: batch.operations,
    };
  }

  let simLen = expectedLength;
  let sawReset = false;
  for (let i = 0; i < batch.operations.length; i++) {
    const op = batch.operations[i];
    if (op == null) {
      return {valid: false, isReset: true, length: safeLen, revision: safeRev, operations: RESET_OPS};
    }
    if (op.type === 'reset') {
      sawReset = true;
      break;
    }
    if (op.type === 'splice') {
      if (
        !isNonNegInt(op.index) ||
        !isNonNegInt(op.deleteCount) ||
        !isNonNegInt(op.insertCount) ||
        op.index > simLen ||
        op.index + op.deleteCount > simLen
      ) {
        return {valid: false, isReset: true, length: safeLen, revision: safeRev, operations: RESET_OPS};
      }
      simLen = simLen - op.deleteCount + op.insertCount;
    } else if (op.type === 'move') {
      if (
        !isNonNegInt(op.from) ||
        !isNonNegInt(op.to) ||
        !isNonNegInt(op.count) ||
        op.from + op.count > simLen ||
        op.to > simLen - op.count
      ) {
        return {valid: false, isReset: true, length: safeLen, revision: safeRev, operations: RESET_OPS};
      }
    } else if (op.type === 'update') {
      if (
        !isNonNegInt(op.index) ||
        !isNonNegInt(op.count) ||
        op.index + op.count > simLen ||
        (op.layout !== 'preserve' && op.layout !== 'invalidate')
      ) {
        return {valid: false, isReset: true, length: safeLen, revision: safeRev, operations: RESET_OPS};
      }
    } else {
      return {valid: false, isReset: true, length: safeLen, revision: safeRev, operations: RESET_OPS};
    }
  }

  if (sawReset) {
    return {
      valid: true,
      isReset: true,
      length: safeLen,
      revision: safeRev,
      operations: RESET_OPS,
    };
  }

  if (simLen !== safeLen) {
    return {
      valid: false,
      isReset: true,
      length: safeLen,
      revision: safeRev,
      operations: RESET_OPS,
    };
  }

  return {
    valid: true,
    isReset: false,
    length: safeLen,
    revision: safeRev,
    operations: batch.operations,
  };
}

export function packMutationOps(
  operations: readonly DataSourceOperation[],
  finalLength: number,
  cache?: Map<number, Int32Array<ArrayBuffer>>,
): {buffer: Int32Array<ArrayBuffer>; intCount: number; opCount: number} {
  const opCount = operations.length;
  const intCount = opCount * 4;
  let buf = cache != null && opCount <= 16 ? cache.get(opCount) : undefined;
  if (buf == null || buf.length !== intCount) {
    buf = nativeInt32Array(intCount);
    if (cache != null && opCount > 0 && opCount <= 16) {
      cache.set(opCount, buf);
    }
  }
  for (let i = 0; i < opCount; i++) {
    const op = operations[i];
    const base = i * 4;
    if (op.type === 'splice') {
      buf[base] = MUTATION_OP_SPLICE;
      buf[base + 1] = op.index;
      buf[base + 2] = op.deleteCount;
      buf[base + 3] = op.insertCount;
    } else if (op.type === 'move') {
      buf[base] = MUTATION_OP_MOVE;
      buf[base + 1] = op.from;
      buf[base + 2] = op.to;
      buf[base + 3] = op.count;
    } else if (op.type === 'update') {
      buf[base] = MUTATION_OP_UPDATE;
      buf[base + 1] = op.index;
      buf[base + 2] = op.count;
      buf[base + 3] = op.layout === 'invalidate' ? 1 : 0;
    } else {
      buf[base] = MUTATION_OP_RESET;
      buf[base + 1] = Math.max(0, finalLength);
      buf[base + 2] = 0;
      buf[base + 3] = 0;
    }
  }
  return {buffer: buf, intCount, opCount};
}

export function transformMoveIndex(index: number, from: number, to: number, count: number): number {
  if (count <= 0 || from === to || index < 0) return index;
  if (index >= from && index < from + count) return to + (index - from);
  const afterRemoval = index >= from + count ? index - count : index;
  return afterRemoval >= to ? afterRemoval + count : afterRemoval;
}

export function transformIndexThroughOps(
  index: number,
  initialLength: number,
  operations: readonly DataSourceOperation[],
): number {
  let cur = index;
  let len = initialLength;
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    if (op.type === 'reset') return -1;
    if (op.type === 'splice') {
      const idx = Math.max(0, Math.min(op.index, len));
      const del = Math.max(0, Math.min(op.deleteCount, len - idx));
      const ins = Math.max(0, op.insertCount);
      const delta = ins - del;
      len += delta;
      if (cur >= 0) {
        if (cur >= idx && cur < idx + del) return -1;
        if (cur >= idx + del) cur += delta;
      }
    } else if (op.type === 'move') {
      if (op.count > 0 && len > 0) {
        const from = Math.max(0, Math.min(op.from, len));
        const cnt = Math.max(0, Math.min(op.count, len - from));
        const to = Math.max(0, Math.min(op.to, len - cnt));
        if (cur >= 0 && cnt > 0 && from !== to) {
          cur = transformMoveIndex(cur, from, to, cnt);
        }
      }
    }
  }
  return cur;
}

const DATA_SOURCE_VIEW_MARKER = Symbol('NitroListDataSourceView');

export interface DataSourceArrayView<ItemT> extends ReadonlyArray<ItemT> {
  readonly [DATA_SOURCE_VIEW_MARKER]: true;
  readonly source: NitroListDataSource<ItemT>;
  readonly revision: number;
}

export function isDataSourceArrayView(value: unknown): value is DataSourceArrayView<unknown> {
  return value != null && typeof value === 'object' && DATA_SOURCE_VIEW_MARKER in value;
}

export function createDataSourceArrayView<ItemT>(
  source: NitroListDataSource<ItemT>,
  length: number,
  revision: number,
): DataSourceArrayView<ItemT> {
  const safeLength = Math.max(0, Math.trunc(length));
  const target: Record<PropertyKey, unknown> = {
    [DATA_SOURCE_VIEW_MARKER]: true,
    source,
    revision,
    length: safeLength,
    indexOf(searchElement: ItemT, fromIndex = 0): number {
      const start = Math.max(0, Math.trunc(fromIndex));
      for (let i = start; i < safeLength; i++) {
        if (source.getItem(i) === searchElement) return i;
      }
      return -1;
    },
  };
  return new Proxy(target, {
    get(obj, prop, receiver) {
      if (prop === 'length') return safeLength;
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0 && idx < safeLength) {
          return source.getItem(idx);
        }
      }
      return Reflect.get(obj, prop, receiver);
    },
    has(obj, prop) {
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0 && idx < safeLength) return true;
      }
      return Reflect.has(obj, prop);
    },
  }) as unknown as DataSourceArrayView<ItemT>;
}

export function detectFastArraySplice<T>(
  prev: ReadonlyArray<T>,
  next: ReadonlyArray<T>,
): {type: 'splice'; index: number; deleteCount: number; insertCount: number} | null {
  const prevLen = prev.length;
  const nextLen = next.length;
  if (prevLen === 0 || nextLen === 0 || prev === next) return null;

  if (nextLen > prevLen) {
    const delta = nextLen - prevLen;
    if (Object.is(prev[0], next[delta]) && Object.is(prev[prevLen - 1], next[nextLen - 1])) {
      let match = true;
      for (let i = 1; i < prevLen - 1; i++) {
        if (!Object.is(prev[i], next[i + delta])) {
          match = false;
          break;
        }
      }
      if (match) return {type: 'splice', index: 0, deleteCount: 0, insertCount: delta};
    }
    if (Object.is(prev[0], next[0]) && Object.is(prev[prevLen - 1], next[prevLen - 1])) {
      let match = true;
      for (let i = 1; i < prevLen - 1; i++) {
        if (!Object.is(prev[i], next[i])) {
          match = false;
          break;
        }
      }
      if (match) return {type: 'splice', index: prevLen, deleteCount: 0, insertCount: delta};
    }
  } else if (nextLen < prevLen) {
    const delta = prevLen - nextLen;
    if (Object.is(prev[delta], next[0]) && Object.is(prev[prevLen - 1], next[nextLen - 1])) {
      let match = true;
      for (let i = 1; i < nextLen - 1; i++) {
        if (!Object.is(prev[i + delta], next[i])) {
          match = false;
          break;
        }
      }
      if (match) return {type: 'splice', index: 0, deleteCount: delta, insertCount: 0};
    }
    if (Object.is(prev[0], next[0]) && Object.is(prev[nextLen - 1], next[nextLen - 1])) {
      let match = true;
      for (let i = 1; i < nextLen - 1; i++) {
        if (!Object.is(prev[i], next[i])) {
          match = false;
          break;
        }
      }
      if (match) return {type: 'splice', index: nextLen, deleteCount: delta, insertCount: 0};
    }
  }
  return null;
}

function simulateOperationsLength(
  initialLength: number,
  operations: readonly DataSourceOperation[],
): {valid: boolean; sawReset: boolean; length: number} {
  let simLen = initialLength;
  let sawReset = false;
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    if (op.type === 'reset') {
      sawReset = true;
      break;
    }
    if (op.type === 'splice') {
      if (
        !isNonNegInt(op.index) ||
        !isNonNegInt(op.deleteCount) ||
        !isNonNegInt(op.insertCount) ||
        op.index > simLen ||
        op.index + op.deleteCount > simLen
      ) {
        return {valid: false, sawReset: false, length: simLen};
      }
      simLen = simLen - op.deleteCount + op.insertCount;
    } else if (op.type === 'move') {
      if (
        !isNonNegInt(op.from) ||
        !isNonNegInt(op.to) ||
        !isNonNegInt(op.count) ||
        op.from + op.count > simLen ||
        op.to > simLen - op.count
      ) {
        return {valid: false, sawReset: false, length: simLen};
      }
    } else if (op.type === 'update') {
      if (
        !isNonNegInt(op.index) ||
        !isNonNegInt(op.count) ||
        op.index + op.count > simLen ||
        (op.layout !== 'preserve' && op.layout !== 'invalidate')
      ) {
        return {valid: false, sawReset: false, length: simLen};
      }
    }
  }
  return {valid: true, sawReset, length: simLen};
}

export function createDataSource<ItemT>(
  options: NitroListDataSourceOptions<ItemT>,
): MutableNitroListDataSource<ItemT> {
  const listeners = new Set<(batch: DataSourceMutationBatch) => void>();
  let revision = 0;
  let lastLength = Math.max(0, Math.trunc(options.getLength()));
  let batchDepth = 0;
  let batchStartLength = lastLength;
  let pendingOps: DataSourceOperation[] = [];

  const emit = (
    previousLength: number,
    length: number,
    operations: readonly DataSourceOperation[],
  ): void => {
    const previousRevision = revision;
    revision += 1;
    lastLength = length;
    const payload: DataSourceMutationBatch = {
      previousRevision,
      revision,
      previousLength,
      length,
      operations,
    };
    if (listeners.size === 0) return;
    for (const listener of Array.from(listeners)) {
      listener(payload);
    }
  };

  const flush = (previousLength: number, ops: DataSourceOperation[]): void => {
    if (ops.length === 0) return;
    const actualLength = Math.max(0, Math.trunc(options.getLength()));
    const sim = simulateOperationsLength(previousLength, ops);
    if (sim.sawReset) {
      emit(previousLength, actualLength, RESET_OPS);
      return;
    }
    if (!sim.valid || sim.length !== actualLength) {
      emit(previousLength, actualLength, RESET_OPS);
      throw new RangeError(
        `NitroList dataSource length mismatch: expected ${sim.length} after mutation, got ${actualLength}`,
      );
    }
    emit(previousLength, actualLength, ops);
  };

  const enqueue = (op: DataSourceOperation): void => {
    if (batchDepth > 0) {
      pendingOps.push(op);
      return;
    }
    flush(lastLength, [op]);
  };

  return {
    getLength() {
      return options.getLength();
    },
    getItem(index: number) {
      return options.getItem(index);
    },
    getKey(index: number) {
      return options.getKey(index);
    },
    getIndex: options.getIndex != null ? (key: string) => options.getIndex!(key) : undefined,
    getRevision() {
      return revision;
    },
    subscribe(listener: (batch: DataSourceMutationBatch) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    insert(index: number, count = 1) {
      enqueue({type: 'splice', index, deleteCount: 0, insertCount: count});
    },
    remove(index: number, count = 1) {
      enqueue({type: 'splice', index, deleteCount: count, insertCount: 0});
    },
    move(from: number, to: number, count = 1) {
      enqueue({type: 'move', from, to, count});
    },
    update(index: number, count = 1, layout: 'preserve' | 'invalidate' = 'invalidate') {
      enqueue({type: 'update', index, count, layout});
    },
    reset() {
      enqueue({type: 'reset'});
    },
    batch(fn: () => void) {
      if (batchDepth === 0) {
        batchStartLength = lastLength;
        pendingOps = [];
      }
      batchDepth += 1;
      let thrown: unknown;
      let hasError = false;
      try {
        fn();
      } catch (err) {
        hasError = true;
        thrown = err;
      } finally {
        batchDepth -= 1;
      }
      if (batchDepth === 0) {
        const ops = pendingOps;
        const startLen = batchStartLength;
        pendingOps = [];
        if (!hasError) {
          flush(startLen, ops);
        }
      }
      if (hasError) {
        throw thrown;
      }
    },
  };
}

export function useDataSource<ItemT>(
  factory: () => NitroListDataSourceOptions<ItemT>,
  deps: DependencyList = [],
): MutableNitroListDataSource<ItemT> {
  const optionsRef = useRef<NitroListDataSourceOptions<ItemT> | null>(null);
  optionsRef.current = factory();
  return useMemo(() => {
    return createDataSource<ItemT>({
      getLength: () => optionsRef.current!.getLength(),
      getItem: (index) => optionsRef.current!.getItem(index),
      getKey: (index) => optionsRef.current!.getKey(index),
      getIndex: (key) => optionsRef.current!.getIndex?.(key),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
