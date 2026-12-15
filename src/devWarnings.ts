const IS_DEV = typeof __DEV__ !== 'undefined' && __DEV__;

const warnedIds = new Set<string>();

export function warnDevOnce(id: string, message: string): void {
  if (!IS_DEV || warnedIds.has(id)) return;
  warnedIds.add(id);
  console.warn(`[nitro-list] ${message}`);
}

export function clearWarnDevOnceForTests(): void {
  warnedIds.clear();
}

export function maybeWarnMissingKeyExtractor(
  hasKeyExtractor: boolean,
  previousItemCount: number,
  nextItemCount: number,
): void {
  if (hasKeyExtractor || previousItemCount === 0 || nextItemCount === 0) return;
  warnDevOnce(
    'missing-key-extractor',
    'data changed without a keyExtractor: every update drops all measured item sizes back to ' +
      'estimates and scroll anchoring loses its target. Provide keyExtractor so measurements ' +
      'can be remapped across updates.',
  );
}

export const RECYCLE_ITEMS_WARNING_CELLS = 100;

export function countNewKeysDev(previous: ReadonlyMap<string, unknown>, next: ReadonlyMap<string, unknown>): number {
  if (!IS_DEV) return 0;
  let created = 0;
  for (const key of next.keys()) if (!previous.has(key)) created++;
  return created;
}

export function maybeWarnRecycleItemsUnset(createdCells: number): void {
  if (createdCells < RECYCLE_ITEMS_WARNING_CELLS) return;
  warnDevOnce(
    'recycle-items-unset',
    `recycleItems is not set and this list has mounted ${RECYCLE_ITEMS_WARNING_CELLS} new cells after ` +
      'its first window: every item that enters the window creates its native views from scratch. ' +
      'Pass recycleItems to hand mounted cells of the same type to new items, or ' +
      'recycleItems={false} to keep fresh cells and silence this warning.',
  );
}

export const MAX_TRACKED_ITEM_TYPES = 4096;

export function maybeWarnTooManyItemTypes(distinctTypes: number): void {
  if (distinctTypes <= MAX_TRACKED_ITEM_TYPES) return;
  warnDevOnce(
    'too-many-item-types',
    `getItemType produced ${distinctTypes} distinct types; the engine only keeps per-type ` +
      `size statistics for the first ${MAX_TRACKED_ITEM_TYPES}. Items of the other types fall ` +
      'back to estimatedItemSize until measured. Types should describe layout, not identity.',
  );
}

export function checkDuplicateKeyDev(seenKeys: Set<string>, key: string): void {
  if (seenKeys.has(key)) {
    warnDevOnce(
      'duplicate-item-key',
      `duplicate item key "${key}" in the rendered window. Keys must be unique — duplicates ` +
        'make React reuse the wrong cell and corrupt size measurements.',
    );
    return;
  }
  seenKeys.add(key);
}

export function maybeWarnZeroViewport(viewportHeight: number, itemCount: number): void {
  if (viewportHeight > 0 || itemCount === 0) return;
  warnDevOnce(
    'zero-viewport',
    'the list has data but its viewport still measures 0. Give NitroList a bounded height ' +
      '(flex: 1 inside a flex parent, or an explicit height) — nothing renders until the ' +
      'viewport has a size.',
  );
}

export const ESTIMATE_DRIFT_MIN_SAMPLES = 8;
export const ESTIMATE_DRIFT_MIN_RATIO = 0.4;

export type EstimateDriftStats = {mean: number; num: number};

export function accumulateEstimateDriftSample(
  stats: Map<string, EstimateDriftStats>,
  typeLabel: string,
  sizeDp: number,
  estimatedItemSize: number,
): void {
  if (!(sizeDp > 0)) return;
  let entry = stats.get(typeLabel);
  if (entry == null) {
    entry = {mean: 0, num: 0};
    stats.set(typeLabel, entry);
  }
  entry.mean = (entry.mean * entry.num + sizeDp) / (entry.num + 1);
  entry.num++;
  maybeWarnEstimateDrift(typeLabel, entry.mean, entry.num, estimatedItemSize);
}

export function maybeWarnEstimateDrift(
  typeLabel: string,
  measuredMean: number,
  sampleCount: number,
  estimatedItemSize: number,
): void {
  if (sampleCount < ESTIMATE_DRIFT_MIN_SAMPLES || !(estimatedItemSize > 0)) return;
  const ratio = Math.abs(measuredMean - estimatedItemSize) / estimatedItemSize;
  if (ratio <= ESTIMATE_DRIFT_MIN_RATIO) return;
  const suggested = Math.round(measuredMean);
  const subject =
    typeLabel === ''
      ? `${sampleCount} measured items average`
      : `${sampleCount} measured items of type "${typeLabel}" average`;
  warnDevOnce(
    `estimated-item-size-drift:${typeLabel}`,
    `estimatedItemSize=${estimatedItemSize}, but ${subject} ≈${suggested}. Use ` +
      `estimatedItemSize={${suggested}} (or split sizes with getItemType) so unmeasured ` +
      'items start close to reality.',
  );
}

export function maybeWarnJsOnScrollUnderUiDriver(
  hasJsOnScroll: boolean,
  uiThreadScrollEnabled: boolean,
): void {
  if (!hasJsOnScroll || !uiThreadScrollEnabled) return;
  warnDevOnce(
    'js-onscroll-under-ui-driver',
    'onScroll (JS) together with experimentalUiThreadScroll: every scroll frame hops ' +
      'UI → JS just to feed this callback. Prefer onScrollWorklet (runs on the UI thread) ' +
      'or scrollOffsetSharedValue.',
  );
}

export const UNSTABLE_RENDER_ITEM_COMMITS = 10;

export type RenderItemChurn = {last: unknown; streak: number};

export function noteRenderItemIdentity(churn: RenderItemChurn, renderItem: unknown): void {
  if (!IS_DEV) return;
  if (churn.last !== undefined && churn.last !== renderItem) {
    churn.streak++;
    if (churn.streak >= UNSTABLE_RENDER_ITEM_COMMITS) {
      warnDevOnce(
        'unstable-render-item',
        `renderItem changed identity on ${churn.streak} consecutive renders. Cells stay ` +
          'mounted, but every mounted cell re-renders its content each time. Define renderItem ' +
          'outside the component, or wrap it in useCallback with only what the cells display.',
      );
    }
  } else {
    churn.streak = 0;
  }
  churn.last = renderItem;
}

export const FRAME_BUDGET_120HZ_MS = 1000 / 120;

export function maybeWarnSlowCellRender(
  typeLabel: string,
  index: number,
  durationMs: number,
): void {
  if (!IS_DEV || !(durationMs > FRAME_BUDGET_120HZ_MS)) return;
  const suffix = typeLabel !== '' ? ` of type "${typeLabel}"` : '';
  warnDevOnce(
    `slow-cell-render:${typeLabel}`,
    `rendering cell${suffix} at index ${index} took ${durationMs.toFixed(1)} ms ` +
      '(a 120 Hz frame budget is 8.3 ms). Profile in a Release build, move repeated work out ' +
      'of renderItem, or consider adaptiveRenderMode / nativeTemplate.',
  );
}
