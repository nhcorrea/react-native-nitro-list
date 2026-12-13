import {
  detectFastArraySplice,
  isDataSourceArrayView,
  SPARSE_LAYOUT_MIN_ITEMS,
} from './dataSource';
import {didKeysChangeStructurally, firstDifferingIndex, lastDifferingIndex} from './keyRemap';

export interface DataAnalysis {
  firstChanged: number;
  lastChanged: number;
  versionChanged: boolean;
  keysChanged: boolean;
}

export function analyzeData<T>(
  previous: ReadonlyArray<T>,
  items: ReadonlyArray<T>,
  versionChanged: boolean,
  keyExtractor?: (item: T, index: number) => string,
): DataAnalysis {
  if (isDataSourceArrayView(items) || isDataSourceArrayView(previous)) {
    return {
      firstChanged: 0,
      lastChanged: Math.max(-1, items.length - 1),
      versionChanged,
      keysChanged: versionChanged || previous !== items,
    };
  }
  if (
    !versionChanged &&
    previous !== items &&
    Math.max(previous.length, items.length) >= SPARSE_LAYOUT_MIN_ITEMS
  ) {
    const fast = detectFastArraySplice(previous, items);
    if (fast != null) {
      if (fast.index === previous.length && fast.deleteCount === 0) {
        // Pure tail append: keys of existing items did not change.
        return {
          firstChanged: previous.length,
          lastChanged: items.length - 1,
          versionChanged: false,
          keysChanged: false,
        };
      }
      if (fast.index === items.length && fast.insertCount === 0) {
        // Pure tail trim: keys of surviving items did not change.
        return {
          firstChanged: items.length,
          lastChanged: Math.max(-1, items.length - 1),
          versionChanged: false,
          keysChanged: false,
        };
      }
      // Pure head prepend or head delete: keys shifted structurally.
      return {
        firstChanged: 0,
        lastChanged: Math.max(-1, items.length - 1),
        versionChanged: false,
        keysChanged: true,
      };
    }
  }
  const firstChanged = versionChanged ? 0 : firstDifferingIndex(previous, items);
  const lastChanged = versionChanged ? items.length - 1 : lastDifferingIndex(previous, items, firstChanged);
  const keysChanged =
    versionChanged ||
    (keyExtractor == null
      ? previous !== items
      : didKeysChangeStructurally(previous, items, keyExtractor, firstChanged));
  return {firstChanged, lastChanged, versionChanged, keysChanged};
}
