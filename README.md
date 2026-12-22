<p align="center">
  <a href="https://nitrolist.nhcorrea.com/">
    <img src="https://nitrolist.nhcorrea.com/images/nitrolist-banner.jpg" alt="NitroList — Ultra-fast C++ list for React Native" width="100%" />
  </a>
</p>

**[Documentation](https://nitrolist.nhcorrea.com/) · [Quick start](https://nitrolist.nhcorrea.com/getting-started/quick-start/) · [Benchmarks](https://nitrolist.nhcorrea.com/benchmarks/) · [Migration guide](https://nitrolist.nhcorrea.com/guides/upgrading-from-2x/)**

[![npm version](https://img.shields.io/npm/v/@nhcorrea/react-native-nitro-list)](https://www.npmjs.com/package/@nhcorrea/react-native-nitro-list)
[![docs](https://img.shields.io/badge/docs-nitrolist.nhcorrea.com-e11d48)](https://nitrolist.nhcorrea.com)
[![license](https://img.shields.io/npm/l/@nhcorrea/react-native-nitro-list)](#license)
[![platforms](https://img.shields.io/badge/platforms-iOS%20%7C%20Android-blue)](#requirements)
[![new architecture](https://img.shields.io/badge/React%20Native-New%20Architecture%20(Fabric)-61dafb)](#requirements)
[![powered by nitro](https://img.shields.io/badge/powered%20by-Nitro%20Modules-ff6b35)](https://nitro.margelo.com)
[![typescript](https://img.shields.io/badge/TypeScript-strict-3178c6)](#exported-types)

**Ultra-fast C++ drop-in `FlatList` replacement for React Native — powered by [Nitro Modules](https://nitro.margelo.com).**

Built as a high-performance alternative to `FlatList`, `FlashList`, and `LegendList` for React Native's New Architecture (iOS & Android). The layout engine, prefix-sum index, and cell recycling pool run in shared **C++** with a lightweight **UI-thread Native Host** — plus an **opt-in zero-JS native template renderer** (`nativeTemplate`) for feeds, chats, and grids that stay at **0.0% blank frames even when the JS thread freezes for 100 ms**.

### Highlights

- **Fast out of the box with any React JSX (`renderItem`):** Shared C++ layout and recycling pool paired with a UI-thread Native Host keep JS-thread work minimal (**1.87×–3.36×** less JS CPU than LegendList and **1.99×–2.83×** less than FlashList), eliminate parent container re-renders on scroll, and hold **154×–172×** less overrun in bidirectional chat (`flu-chat-g6`). Opt into `hideItemsUntilMeasured` and `preventBlanking` to cut blank frames by **80%** under 100 ms JS freezes even in pure JSX.
- **1,000,000-item `NitroListDataSource` & sparse C++ layout:** Virtualized `dataSource` backed by a C++ B-tree / piece-tree (`SparseLayoutCore`) handles **1,000,000 items** with **8.94 ms** mount (`9` `getItem` calls, `1` parent render), **0.407 ms** anchored prepends (`0 px` drift, `0` parent renders), and **0 px** `scrollToIndex(500_000)` error — plus automatic lazy evaluation for large `data` arrays (`>= 20,000` items).
- **Single-View Native Canvas Templates (`nativeTemplate`, `NitroList.*`, `/babel`):** Render each row in **one single native view** — Android HWUI `RenderNode` DisplayLists (opaque GPU bitmaps saving **~14 MB / ~11% PSS**) and iOS `NLTemplateCanvasCell` backed by shared C++20 `TemplateLayoutEngine` — with **0 mounts**, **0 JS renders**, **0.00% blank frames even under 100 ms JS stalls**, full CSS + inline `spans[]` + gradients + SVG `path`, `< 0.1 ms` `patchTemplateFields`, native press feedback & `numericRoll`, **Hybrid React Islands** (`<NitroList.Island>`), binary **`<NitroList.Draw>`** canvases, and **`NitroTemplateRegistry` / `NLTemplateRegistry`**. Write rows as standard JSX or `<NitroList.View>` / `<NitroList.Text>` compiled at build time by `@nhcorrea/react-native-nitro-list/babel`, or declaratively.
- **Upgrading from 2.x** — Rebuild the native app and check TypeScript wrappers around `NitroList`. See [migration notes](#upgrading-from-2x).
- **Only one required peer dependency:** Requires only `react-native-nitro-modules` — **no Reanimated or Worklets required** unless you opt into `experimentalUiThreadScroll` / worklet callbacks.
- **Pixel-exact `scrollToIndex` & clean resets (`dataKey`):** Double-precision C++ prefix sums resolve ranges in O(log n) and converge to **0 px error** on dynamic-height 100k–1M lists — every scroll command returns a `Promise`, supports `viewPositionFallback`, and `dataKey` resets list state cleanly across screen/conversation switches.
- **Production chat, grids & sections:** Native UI-thread `maintainVisibleContentPosition` (**0 px drift** on prepends), `maintainScrollAtEnd` (**0 px drift** across 600 streaming updates), `anchoredEndSpace`, [`/keyboard`](#keyboard-aware-chat-keyboard), [`/section-list`](#sections-section-list), multi-column grids with custom `span`, UI-thread sticky headers (`0 dp` lag), and native image prefetching (`getImageUris`).

---

- [Why it's fast](#why-its-fast) · [Requirements](#requirements) · [Installation](#installation) · [Quick start](#quick-start) · [Upgrading from 2.x](https://nitrolist.nhcorrea.com/guides/upgrading-from-2x/)
- [1M+ items (`dataSource`)](#1m-items-with-datasource) · [Zero-blank JSX](#zero-blank-jsx-hideitemsuntilmeasured--preventblanking) · [Native templates, `/template` & `/babel`](#native-templates-opt-in) · [Native image prefetching](#native-image-prefetching)
- [Coming from FlatList](#coming-from-flatlist) · [Props](#props) · [Imperative handle](#imperative-handle)
- [Sections](#sections-section-list) · [Keyboard-aware chat](#keyboard-aware-chat-keyboard) · [UI-thread scroll mode](#ui-thread-scroll-mode-experimental)
- [Exported types](#exported-types) · [Performance monitoring](#performance-monitoring-dev) · [Recipes](#recipes) · [Troubleshooting](#troubleshooting) · [Benchmarks](#benchmarks)

## Why it's fast

**The layout and recycling pool live in C++, not in React.** Item sizes, prefix offsets, total size, sticky headers, and the slot recycling pool live in a shared C++ core compiled into both iOS and Android (`LayoutCore` + `SlotPool`). Resolving "which items are on screen" is a binary search over block-indexed double-precision prefix sums (O(log n)), so a 100k-item list resolves its range in the same time as a 1k-item list and positions its last item to the exact pixel.

**Native UI-thread scroll host (zero extra dependencies).** With `recycleItems`, `NitroList` automatically attaches a lightweight Nitro Native Host directly to the platform `ScrollView` (`View.OnScrollChangeListener` + `OnPreDrawListener` on Android, `UIScrollView` KVO + `CADisplayLink` on iOS). Scroll events, slot measurements, `maintainVisibleContentPosition` anchoring, sticky header transforms, and cell positioning all execute synchronously on the UI thread before draw. JavaScript only wakes when a slot actually needs to rebind — and only that individual slot re-renders (zero parent re-renders).

**Single-View zero-JS native templates (`nativeTemplate`, `NitroList.*` & `/babel`).** For ultra-hot feeds, chats, tickers, and grids where even React cell reconciliation is too much (or where JS stalls would otherwise cause blank frames), NitroList 3.0 renders each cell in **one single native view** — Android HWUI `RenderNode` DisplayLists (API 29+) and iOS `NLTemplateCanvasCell` driven by shared C++20 `TemplateLayoutEngine` — with **zero JS calls during scroll**, **0.00% blank frames even under 100 ms JS stalls**, full CSS + inline `spans[]` + gradients + SVG `path`, `< 0.1 ms` live `patchTemplateFields`, Hybrid React Islands (`<NitroList.Island>`), binary `<NitroList.Draw>`, and `NitroTemplateRegistry`/`NLTemplateRegistry`. Author them declaratively or write standard JSX / `<NitroList.*>` compiled at build time by `@nhcorrea/react-native-nitro-list/babel`.

**Cells that don't need to change don't re-render.** Cell content is memoized per key, so scrolling reuses mounted cells instead of re-rendering them. With `itemsAreEqual`, a brand-new data array whose items are recreated-but-equal re-renders zero rows.

**Known sizes avoid the initial measurement correction.** `getFixedItemSize` supplies explicit cell sizes. Opt-in `autoFixedItemSizes` learns stable sizes within a list/template and keeps layout verification so later changes can correct the estimate.

**The window is kept ahead of the finger.** The engaged range is extended in the direction of travel, a fling is projected ahead so its landing zone is already mounted, and range edges have hysteresis so a jittery boundary doesn't churn cells every frame. Native image prefetching (`getImageUris`) warms the Fresco/`NSURLSession` bitmap cache ahead of the scroll direction and cancels stale requests on reversal.

**Scroll commands converge instead of guessing.** `scrollToIndex` renders the destination window first, then measures and corrects until the target offset is exact — so it lands precisely even on 100k-item lists with dynamic heights, and every scroll command returns a `Promise` that settles when the scroll actually lands.

## Requirements

- React Native with the **new architecture** enabled (developed against RN 0.86)
- [`react-native-nitro-modules`](https://www.npmjs.com/package/react-native-nitro-modules) 0.37.2+ (the generated bindings come from `nitrogen` 0.37.2)
- Optional: [`react-native-reanimated`](https://www.npmjs.com/package/react-native-reanimated) 4+ and [`react-native-worklets`](https://www.npmjs.com/package/react-native-worklets) 0.10+, **only** if you use `experimentalUiThreadScroll` or `onScrollWorklet` / `scrollOffsetSharedValue`
- Optional: [`react-native-keyboard-controller`](https://www.npmjs.com/package/react-native-keyboard-controller) 1.21.7+, **only** for the [`/keyboard`](#keyboard-aware-chat-keyboard) entry point

## Installation

```sh
npm install @nhcorrea/react-native-nitro-list react-native-nitro-modules
cd ios && pod install
```

> If you also want `experimentalUiThreadScroll`, `onScrollWorklet`, or `scrollOffsetSharedValue`, install the optional peers `react-native-reanimated` and `react-native-worklets` (with the worklets Babel plugin in `babel.config.js`).

## Upgrading from 2.x

Rebuild both native apps after upgrading and run your TypeScript checks. Existing JSX rows and declarative `nativeTemplate` definitions can stay in place. The new template primitives are static properties of `NitroList`. A wrapper such as `memo(NitroList) as typeof NitroList` can now fail with TS2352 because React does not copy those properties onto the wrapper.

Specialize the component with your item type before memoizing it. Keep using the original `NitroList` import for primitives such as `NitroList.View`.

```tsx
import { memo } from 'react';
import { NitroList } from '@nhcorrea/react-native-nitro-list';

type Post = { id: string; title: string };
const PostList = memo(NitroList<Post>);
```

If your end-to-end tests inspect children of native template cells, target the row's test ID or accessibility label. See the [full migration guide](https://nitrolist.nhcorrea.com/guides/upgrading-from-2x/).

## Quick start

```tsx
import { NitroList, type NitroListRenderItem } from '@nhcorrea/react-native-nitro-list';

type Item = { id: string; title: string };

const renderItem: NitroListRenderItem<Item> = ({ item }) => <Row title={item.title} />;
const keyExtractor = (item: Item) => item.id;

function MyList({ items }: { items: Item[] }) {
  return (
    <NitroList
      data={items}
      renderItem={renderItem}
      estimatedItemSize={64}
      keyExtractor={keyExtractor}
      recycleItems
    />
  );
}
```

When `renderItem` needs component state, wrap it in `useCallback` with only what the cells display. See [Callbacks](#callbacks).

Three things matter from the start:

- **`estimatedItemSize` is required.** It drives layout until each cell reports its measured size, after which real measurements take over. Get it roughly right and the first frames are already stable; get it badly wrong and dev builds will tell you (see [Development warnings](#development-warnings)).
- **The list needs a bounded height.** `flex: 1` inside a flex parent, or an explicit height. Nothing renders while the viewport measures 0.
- **Turn on `recycleItems` unless your cells must start from fresh state.** It is off by default, like `FlatList`: every item that enters the window then mounts a new cell and creates its native views, and every item that leaves unmounts one. On a low-end Android device a fast fling through a grid creates views for about a hundred cells and drops frames. With `recycleItems`, scrolling hands mounted cells of the same type (`getItemType`) to the new items instead of creating new ones. State kept inside the component returned by `renderItem` then follows the cell to the next item: derive it from `item`, or reset it with a `key`.

## Coming from FlatList

`data`, `renderItem`, `keyExtractor`, `onEndReached`, `onViewableItemsChanged`, `viewabilityConfig`, `numColumns`, `horizontal`, `stickyHeaderIndices`, `ListHeaderComponent` / `ListFooterComponent` / `ListEmptyComponent` / `ItemSeparatorComponent`, `initialScrollIndex` and the scroll-event callbacks all behave as you expect.

The differences worth knowing:

| FlatList | NitroList |
| --- | --- |
| `getItemLayout` | Not needed — the engine keeps offsets. Use `getFixedItemSize` when heights are known. |
| `windowSize` / `maxToRenderPerBatch` / `initialNumToRender` | Replaced by `drawDistance` (dp beyond the viewport, default `250`). |
| `removeClippedSubviews` | Not applicable — cells outside the window aren't mounted. Keep it **off** on any custom ScrollView. |
| `scrollToIndex` may throw / needs `getItemLayout` | Always available, returns a `Promise`, converges on dynamic heights. |
| No estimate needed | `estimatedItemSize` is required. |
| — | `keyExtractor` is strongly recommended: without it, every data change drops measured sizes back to estimates. |

## Props

### Data and rendering

| Prop | Type | Description |
| --- | --- | --- |
| `data` | `ReadonlyArray<T> \| null \| undefined` | The items to render. Arrays with `>= 20,000` items automatically engage C++ sparse lazy layout to avoid upfront O(N) scanning. |
| `dataSource` | `NitroListDataSource<T>` | Virtualized external data source for 100k–1M+ lists and incremental `splice`/`move`/`update`/`reset` mutations in O(log B) without allocating or diffing a JS array. Takes precedence over `data`. See [1M+ items (`dataSource`)](#1m-items-with-datasource). |
| `renderItem` | `({ item, index, target, renderMode }) => ReactElement \| null` | Renders one cell. `target` is `'Cell'` or `'StickyHeader'`; `renderMode` is only present with `adaptiveRenderMode`. With `dataSource`, `item` may be `undefined` for not-yet-loaded virtual indices so you can render a placeholder. |
| `estimatedItemSize` | `number` | **Required.** Estimated cell size in dp (height, or width when `horizontal`). |
| `keyExtractor` | `(item, index) => string` | Stable identity per item. Required in practice for prepend/insert tracking and `maintainVisibleContentPosition`; without it a data change invalidates every measurement. |
| `getItemType` | `(item, index) => string \| number` | Segments React keys by cell type, so a header cell is never recycled into a row cell. Also gives each type its own size statistics. |
| `getFixedItemSize` | `(item, index, type) => number \| undefined` | Return the exact size in dp when it's known. Fixed-size cells skip measurement entirely (no `onLayout`), so offsets are exact from the first batch. The value must match the real layout — dev builds warn on divergence. |
| `autoFixedItemSizes` | `boolean` | Opt-in; needs `getItemType`. After at least 32 near-identical samples, a type can use a learned fixed size. The cache distinguishes tagged types, exact cross-axis constraints, font scale and the list/template. It does not share trust across list instances. `onLayout` verifies subsequent sizes and unfreezes a mismatch. Disabled with `overrideItemLayout`, where one type can span different widths. |
| `itemsAreEqual` | `(prev, next, index) => boolean` | A new data array whose items are recreated-but-equal re-renders zero rows. The latest function is used, so it does not need a stable reference. Compare visual content only — the key is already equal by construction. |
| `dataVersion` | `unknown` | Escape hatch for in-place mutation: change this value to force the list to treat `data` as changed even when the array identity did not. |
| `dataKey` | `string \| number` | Identity of the logical dataset (for example, a `conversationId` or active tab). Changing `dataKey` resets scroll position, measurements, sticky state, and pending scroll commands cleanly without remounting the native `ScrollView`. |
| `getImageUris` | `(item, index) => string \| readonly string[] \| null \| undefined` | Optional. Supplies image URIs for each item so the native host automatically prefetches lookahead images into Fresco (Android) / `NSURLSession` cache (iOS) in the scroll direction and cancels stale requests on reversal. |
| `imagePrefetchConfig` | `{ lookaheadItems?, width?, height? }` | Optional tuning for `getImageUris` (`lookaheadItems` defaults to `8`; `width`/`height` in dp set native resize bounds). |
| `nativeTemplate` | `NativeTemplateConfig<T>` | **Opt-in** zero-JS native declarative cell renderer (requires `recycleItems`). Renders recycled native Android Views / iOS UIKit views on the UI thread with 0 JS calls during scroll. Toggle on/off at runtime via `nativeTemplate.enabled`. See [Native templates (opt-in)](#native-templates-opt-in). |
| `prepareItem` | `({ item, index, key, signal }) => void \| Promise<void>` | Experimental; needs `recycleItems`. Called for the items just past the rendered window once the list is idle, so the app can warm up what they will need (an `Image.prefetch`, for example). With the prop set, the list calls it instead of mounting those items ahead of time, so they mount when they scroll into the window. At most two calls run at once and 32 items are tracked. `signal` aborts when an item leaves that range, when its data changes or when the list unmounts. Keep the function reference stable: a new function prepares every item again. |

### Callbacks

Cells are keyed by item key. A new function identity never remounts a cell or discards a measurement, so an inline `keyExtractor`, `getItemType`, `getFixedItemSize`, `itemsAreEqual` or `overrideItemLayout` costs nothing extra.

- `renderItem` and `ItemSeparatorComponent` are rendered: a new identity re-renders the content of every mounted cell, as in FlatList. Keep them stable (module scope or `useCallback`). Dev builds warn when `renderItem` changes on many consecutive renders.
- `keyExtractor`, `getItemType`, `getFixedItemSize` and `overrideItemLayout` must be pure functions of `(item, index)`. Their results are read when the data changes, not when the function changes. If a callback starts returning different values for the same data, change `dataVersion`.
- Adding or removing one of these callbacks (for example, passing `getFixedItemSize` where there was none) is a structural change: the list re-measures, keeping mounted cells mounted.

### Layout

| Prop | Type | Description |
| --- | --- | --- |
| `drawDistance` | `number` | How far beyond the viewport to render, in dp. Default `250`. Higher means fewer chances of blank space during fast scrolls at the cost of more mounted cells. At the top or bottom edge, the share that has nowhere to go on one side is rendered on the other. A list that mounts at the top without `getFixedItemSize` commits its first three items alone and fills the window on the next frame, so the first frame with content arrives sooner. |
| `recycleItems` | `boolean` | Reuse mounted cells for items of the same type (`getItemType`) instead of unmounting the cell that left the window and mounting a new one. Default `false`. Scrolling creates far fewer native views. State held inside the component returned by `renderItem` survives when the cell moves to another item: derive it from `item`, or reset it with a `key` on that component. |
| `hideItemsUntilMeasured` | `boolean` | Opt-in (`false` default). Keeps freshly bound dynamic-height items visually hidden (`INVISIBLE` / `hidden`) until their real native size is measured before paint, preventing single-frame overlap flashes without extra React renders. |
| `preventBlanking` | `boolean \| { maxHoldMs?: number }` | Opt-in (`false` default, requires `recycleItems`). Soft UI-thread boundary pacing via C++ `CoastPacing` during fast flings when React/Fabric is still mounting leading-edge cells (`maxHoldMs` defaults to `32 ms`, clamped `0–250 ms`; momentum-preserving on Android, opt-in pre-commit gating on iOS; never blocks the UI thread). Cuts blank frames by ~80% under heavy JS stalls in pure JSX. |
| `clipItemsToBounds` | `boolean` | Android only. Clips each item to its own bounds, so items mounted outside the viewport are skipped when a frame is drawn instead of being replayed. Default `true`. Content that overflows an item (a badge with a negative offset, for example) is cut at the item's edge, and touches outside the item's bounds don't reach it. Set `false` if your items draw outside their bounds. |
| `experimentalEagerMount` | `boolean` | Android only, experimental. Mounts each committed Fabric batch as soon as the UI thread is free, instead of at the start of the next frame, so the frame that follows only has to draw. Default `false`. Checked on React Native 0.86; on a version where early mounting is unavailable, the prop does nothing. While a list with the prop is mounted, every pending batch in the app is mounted early, in the same order. No effect on iOS, where Fabric already mounts this way. |
| `horizontal` | `boolean` | Row layout: offsets, measurements, sticky headers and viewability all run on the x axis (cells report their width). |
| `numColumns` | `number` | Grid layout. Rows advance by their tallest cell. Changing the value re-measures everything, since cell width changed. Ignored when `horizontal`. |
| `overrideItemLayout` | `(layout: { span }, item, index) => void` | Set a per-item column span by mutating `layout.span`. |
| `columnWrapperStyle` | `{ rowGap?, columnGap? }` | Grid gaps. Cross-axis placement is percentage-based, so rotation reflows for free. |
| `snapToIndices` | `readonly number[]` | Snap points computed live from the engine's offsets, so they track real measurements. |
| `adaptiveRenderMode` | `boolean` | Opt-in. `renderItem` receives `renderMode: 'normal' \| 'fast'` driven by a Schmitt trigger on scroll velocity, so heavy cells can render a placeholder mid-fling and upgrade when the scroll settles. |
| `style` | `StyleProp<ViewStyle>` | Style of the list container. |
| `contentContainerStyle` | `StyleProp<ViewStyle>` | Style forwarded to the scroll content container. Main-axis padding (`paddingTop`/`paddingBottom` when vertical, `paddingStart`/`paddingLeft`/`paddingEnd`/`paddingRight` when horizontal, plus the `paddingVertical`/`paddingHorizontal`/`padding` fallbacks) is read back into the scroll math, so sticky headers, `scrollToIndex` and viewability stay aligned with what you see. |
| `renderScrollComponent` | `(props) => ReactElement` | Provide your own outer ScrollView (e.g. an `Animated.ScrollView`). Forward **every** prop you receive — in particular `maintainVisibleContentPosition` — and keep `removeClippedSubviews` off. |

### Structural components

| Prop | Type | Description |
| --- | --- | --- |
| `ListHeaderComponent` | `ComponentType \| ReactElement \| null` | Rendered above the first item and measured into the scroll math. |
| `ListFooterComponent` | `ComponentType \| ReactElement \| null` | Rendered below the last item and measured into the scroll math. |
| `ListEmptyComponent` | `ComponentType \| ReactElement \| null` | Rendered when `data` is empty. |
| `ItemSeparatorComponent` | `ComponentType<{ leadingItem: T }> \| null` | Rendered between items. |

### Scroll position and anchoring

| Prop | Type | Description |
| --- | --- | --- |
| `initialScrollIndex` | `number` | Mount already positioned at an index. The first rendered window *is* the destination — no scroll flash. |
| `initialScrollOffset` | `number` | Mount already positioned at an offset in dp. |
| `initialScrollAtEnd` | `boolean` | Mount already positioned at the end. |
| `maintainVisibleContentPosition` | `boolean \| { data?, size?, anchor?, shouldRestorePosition? }` | Keeps what you're looking at where it is. **`size` defaults to on**: the position stays stable while content *above* the viewport re-measures, for every list. `data` (prepend anchoring, needs `keyExtractor`) is opt-in. `anchor` (`'start'` default, or `'end'`) chooses whether the leading or trailing edge of the visible anchor item stays pinned. `true` enables both `data` and `size`, `false` disables both. `shouldRestorePosition(item, index)` vetoes anchor candidates — e.g. an optimistic message about to be replaced. |
| `alignItemsAtEnd` | `boolean` | Chat-style: content shorter than the viewport sticks to the bottom. |
| `maintainScrollAtEnd` | `boolean \| { threshold?, animated? }` | Auto-stick to new content while the user is at the end. Footer growth re-sticks, a user drag cancels, and growth during a stick coalesces. |
| `anchoredEndSpace` | `{ anchorIndex, anchorOffset?, anchorMaxSize?, onSizeChanged?, onReady? }` | Pads the tail so the anchor message can pin to the top while a response streams. Takes precedence over `maintainScrollAtEnd`. The entire tail from the anchor is mounted for measurement; use a recent anchor to keep that cost bounded. |
| `alwaysRender` | `{ top?, bottom?, indices?, keys? }` | Keep specific cells mounted outside the visible window (chat anchors, accessibility targets). Viewability stays geometric, so a pinned cell that is off-screen is not reported as viewable. |

### Sticky headers

| Prop | Type | Description |
| --- | --- | --- |
| `stickyHeaderIndices` | `number[]` | Indices that stick to the top of the viewport. |
| `stickyHeaderConfig` | `{ offset?, hideRelatedCell?, size? }` | `offset` shifts the pinned position in dp; `hideRelatedCell` hides the in-flow cell while its sticky copy is pinned; `size` pins the overlay height in dp instead of measuring it (useful when the cell carries a trailing gap the pinned copy drops). |
| `onChangeStickyIndex` | `(index: number) => void` | Fires when the currently pinned header changes (`-1` when none). |

### Viewability

| Prop | Type | Description |
| --- | --- | --- |
| `viewabilityConfig` | `{ minimumViewTime?, viewAreaCoveragePercentThreshold?, itemVisiblePercentThreshold?, waitForInteraction? }` | FlatList-compatible viewability configuration. |
| `onViewableItemsChanged` | `({ viewableItems, changed }) => void` | Fires when the viewable set changes. Tokens are `{ item, key, index, isViewable, timestamp }`. |

### Callbacks

| Prop | Type | Description |
| --- | --- | --- |
| `onEndReached` | `({ distanceFromEnd }) => void` | Latched: fires once on entering the threshold, re-arms only after leaving it by a margin, and re-fires when content or data length grew while still inside. |
| `onEndReachedThreshold` | `number` | Fraction of the viewport, default `0.5`. |
| `onStartReached` | `({ distanceFromStart }) => void` | Same latching behaviour at the start of the list. |
| `onStartReachedThreshold` | `number` | Fraction of the viewport, default `0.5`. |
| `onLoad` | `({ elapsedTimeInMs }) => void` | Fires once when the first range renders, with the time since mount. |
| `onFirstVisibleItemChanged` | `({ index, item, key }) => void` | Cheap first-visible signal, deduped by index — much lighter than full viewability tracking. |
| `onItemSizeChanged` | `({ index, size }) => void` | Every measurement flushed to the layout engine. Useful for tuning. |
| `onScroll` | `(e: NativeSyntheticEvent<NativeScrollEvent>) => void` | Standard JS scroll callback. Costs one JS wakeup per tick — under `experimentalUiThreadScroll` prefer `onScrollWorklet`. |
| `onScrollBeginDrag` / `onScrollEndDrag` | `(e) => void` | Drag lifecycle. |
| `onMomentumScrollBegin` / `onMomentumScrollEnd` | `(e) => void` | Momentum lifecycle. |

### UI-thread scrolling

| Prop | Type | Description |
| --- | --- | --- |
| `experimentalUiThreadScroll` | `boolean` | Drive the engine's scroll offset and sticky headers from the UI thread. See [below](#ui-thread-scroll-mode-experimental). |
| `onScrollWorklet` | `(event: ScrollEvent) => void` | Reanimated worklet called per scroll tick on the UI runtime. Must carry the `'worklet'` directive. |
| `scrollOffsetSharedValue` | `SharedValue<number>` | A shared value kept in sync with the scroll offset — drive parallax or collapsing headers from it without touching JS. |

## Imperative handle

```tsx
const ref = useRef<NitroListHandle>(null);

<NitroList ref={ref} {...props} />;

await ref.current?.scrollToIndex({ index: 500, animated: true });
```

### Scrolling

| Method | Description |
| --- | --- |
| `scrollToOffset({ offset, animated? })` | Scroll to an absolute offset in dp. |
| `scrollToIndex({ index, animated?, viewPosition?, viewOffset?, viewPositionFallback? })` | Scroll to an item. `viewPosition` places it in the viewport (`0` top, `0.5` centre, `1` bottom); `viewOffset` adds a dp nudge. When an item is taller than the viewport and `viewPosition` is omitted or ambiguous, `viewPositionFallback` (`'start'` default, or `'end'`) chooses which edge aligns. Renders the destination window, then measures and corrects until the offset is exact. |
| `scrollToKey({ key, animated?, viewPosition?, viewOffset?, viewPositionFallback? })` | Resolve an item's index by key (using `dataSource.getIndex(key)` in O(1) when provided) and scroll to it via `scrollToIndex`. |
| `scrollToEnd(animated?)` | Scroll to the end of the content. |
| `cancelScroll()` | Cancel any active programmatic scroll and immediately resolve its pending Promise. |
| `anchorVisibleContent()` | Capture the currently anchored visible item as `{ key, index, viewOffset } \| null` for state restoration or `scrollToKey`. |
| `scrollIndexIntoView({ index, animated?, viewOffset? })` | Scroll **only if** the item is off-screen, aligning to the nearest edge by direction. |
| `scrollItemIntoView({ item, animated?, viewOffset? })` | Same, resolving the index from the item by identity. |

All of them return a `Promise<void>` that settles when the scroll lands (forwarded by `NitroSectionList` as well, alongside `cancelScroll()` and `anchorVisibleContent()`). A superseded command — a newer command, `cancelScroll()`, or a user drag taking over — always resolves immediately, so callers never hang. A command issued right after a data change waits for the layout to stabilise (up to 2 stable frames, 800 ms cap) before computing its target.

### Reading layout

| Method | Returns | Description |
| --- | --- | --- |
| `getItemOffset(index)` | `number` | Offset of an item in dp, from the engine. |
| `getItemSize(index)` | `number` | Size of an item in dp (measured, or the current estimate). |
| `getLayout(index)` | `{ x, y, width, height } \| undefined` | Cell slot relative to the item container, including grid spans/placement. Excludes outer padding/header and rowGap; grid width includes its internal column-gap padding. Unmeasured dimensions are estimates. |
| `getTotalSize()` | `number` | Total content size in dp. |
| `getFirstItemOffset()` | `number` | Offset where the first item starts — i.e. the measured header size. |
| `getWindowSize()` | `{ width, height }` | Current viewport size. |
| `getAbsoluteLastScrollOffset()` | `number` | Last known scroll offset, including any reported content inset. |
| `getAverageItemSizes()` | `Record<type, { average, count }>` | Per-type running means straight from the native engine. Use it to tune `estimatedItemSize`; untyped lists report under the `''` key. |

### Live native template patching (`3.0+`)

| Method | Description |
| --- | --- |
| `patchTemplateFields(patches)` | Patch individual fields on mounted `nativeTemplate` rows in `< 0.1 ms` via binary `'NLPT'` without repacking chunks or re-rendering React (`{ index, fields, layout?: 'preserve' \| 'invalidate' }`). Forwarded by `NitroSectionList`. |

### Interop

| Method | Description |
| --- | --- |
| `getScrollableNode()` | The underlying scroll node, for `measure`, `dispatchCommand` and similar. |
| `getNativeScrollRef()` | The native scroll ref, for third-party hooks such as Reanimated's `useScrollOffset`, or an imperative `scrollTo`. |
| `reportContentInset({ bottom })` | Tell the list its scrollable range was extended by a synthetic content inset (keyboard, composer bar) so `scrollToEnd` and max-offset math land correctly. The [`/keyboard`](#keyboard-aware-chat-keyboard) entry point wires this automatically. |

## Exported types

From the root entry point (`@nhcorrea/react-native-nitro-list`):

`NitroListProps`, `NitroListComponent`, `NitroListHandle`, `NitroListDataSource`, `MutableNitroListDataSource`, `NitroListDataSourceOptions`, `DataSourceMutationBatch`, `DataSourceOperation`, `NitroListPreventBlankingConfig`, `NitroListPrepareItem`, `NitroListRenderItem`, `NitroListRenderTarget`, `NitroListRenderMode`, `NitroListScrollToIndexParams`, `NitroListScrollToKeyParams`, `NitroListScrollToOffsetParams`, `NitroListVisibleAnchor`, `NitroListItemLayout`, `NitroListWindowSize`, `NitroListStickyHeaderConfig`, `NitroListMaintainVisibleContentPositionConfig`, `NitroListAlwaysRenderConfig`, `NitroListAnchoredEndSpaceConfig`, `NitroListViewabilityConfig`, `NitroListViewToken`, `NitroListOnViewableItemsChanged`, `NitroListRenderScrollComponent`, `NitroListRenderScrollComponentProps`, `NitroListRangeChangeEvent`, `NitroListImagePrefetchConfig`, `NitroListPerfSnapshot`, `NitroListScrollToIndexStats`, `LatencyDistributionSnapshot`, `NativeTemplateConfig`, `NativeTemplateNode`, `NativeTemplateBoxNode`, `NativeTemplateTextNode`, `NativeTemplateTextSpan`, `NativeTemplateImageNode`, `NativeTemplateGradientNode`, `NativeTemplatePathNode`, `NativeTemplateDrawNode`, `NativeTemplateIslandNode`, `NativeTemplateCustomNode`, `NativeTemplateIslandRenderInfo`, `NativeTemplateIslandHydrate`, `NativeTemplateDragAxes`, `NativeTemplateFieldPatch`, `NativeTemplateFieldValue`, `NativeTemplateAlign`, `NativeTemplateJustify`, `NativeTemplateFontWeight`, `NativeTemplateTextAlign`, `NativeTemplateTextDecoration`, `NativeTemplateResizeMode`, `NativeTemplateIosTextRenderer`.

Runtime helpers from root: `createDataSource`, `useDataSource`, `resolveNativeImageUri`, `compileNativeTemplate`, `packNativeTemplateChunk`, `packNativeTemplatePatches`, `prefetchNitroListImages`, `cancelNitroListImagePrefetch`, `NitroListPerfMonitor`.

Additional subpath entry points & CLI:
- `NitroList.{View,Text,Image,Pressable,Gradient,Path,Draw,Island}` — attached directly on `NitroList` from the root entry point (also available as named exports `NitroListView`..`NitroListIsland` and `NitroListTemplate` from `@nhcorrea/react-native-nitro-list/template`).
- `@nhcorrea/react-native-nitro-list/template` — named template primitives + `NitroListDrawWriter` / `buildNitroListDrawOps` / `parseDrawColor`.
- `@nhcorrea/react-native-nitro-list/babel` — zero-dependency Babel Compiler v2 lowering JSX / `<NitroList.*>` into `nativeTemplate` + `renderIsland` (with opt-in `autoIslands: true` and `buildBailoutHint`).
- `npx nitro-list-explain <path>` — CLI inspecting native compilation coverage and printing exact bailout refactor hints.
- `@nhcorrea/react-native-nitro-list/section-list`, `/keyboard`, `/dev`.

## 1M+ items with `dataSource`

For very large datasets (100k–1,000,000+ rows), database-backed cursors (SQLite/WatermelonDB/Legend-State), or live timelines with frequent prepends/inserts/updates, pass a `NitroListDataSource<T>` instead of cloning a giant JS array:

```tsx
import {
  NitroList,
  type DataSourceMutationBatch,
  type NitroListDataSource,
} from '@nhcorrea/react-native-nitro-list';

class VirtualFeedSource implements NitroListDataSource<FeedRow> {
  private length = 1_000_000;
  private revision = 1;
  private listeners = new Set<(batch: DataSourceMutationBatch) => void>();

  getLength() { return this.length; }
  getRevision() { return this.revision; }
  getItem(index: number) { return fetchOrMaterializeRow(index); } // may return undefined while loading
  getKey(index: number) { return `row-${index}`; }
  getIndex?(key: string) { return lookupIndexByKey(key); } // optional; enables O(1) scrollToKey
  subscribe(listener: (batch: DataSourceMutationBatch) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  prepend(count: number) {
    const previousLength = this.length;
    const previousRevision = this.revision;
    this.length += count;
    this.revision += 1;
    const batch: DataSourceMutationBatch = {
      previousRevision,
      revision: this.revision,
      previousLength,
      length: this.length,
      operations: [{ type: 'splice', index: 0, deleteCount: 0, insertCount: count }],
    };
    this.listeners.forEach((fn) => fn(batch));
  }
}

<NitroList
  dataSource={source}
  renderItem={({ item, index }) => (item ? <Row item={item} /> : <RowSkeleton index={index} />)}
  getItemType={(_item, index) => (index % 4 === 0 ? 'photo' : 'text')}
  estimatedItemSize={72}
  maintainVisibleContentPosition={{ data: true }}
  recycleItems
/>;
```

- **O(log B) C++ piece-tree layout (`SparseLayoutCore`):** Unmeasured runs compress into contiguous uniform pieces (`72 B` for 1,000,000 items in C++!), so mount, `scrollToIndex(500_000)`, `splice`, `move`, and surgical `update` run in sub-millisecond time with **0 parent React re-renders**.
- **Works with plain `data` arrays too:** Passing a regular `data` array with `>= 20,000` items automatically activates C++ sparse lazy layout and O(1) prefix/suffix splice detection — no code changes required.
- **Works with `nativeTemplate` too:** `nativeTemplate` pulls only the visible chunk window from `dataSource` via `onRequestData` and applies incremental shifts/updates without scanning the full dataset.
- **Quick helper (`createDataSource` / `useDataSource`):** For simpler mutable stores, `createDataSource` and `useDataSource` emit validated batches with `insert`, `remove`, `move`, `update`, `reset`, and nested `batch` (plus optional `getIndex?(key)` for O(1) `scrollToKey`).

## Zero-blank JSX (`hideItemsUntilMeasured` & `preventBlanking`)

When you need arbitrary React JSX (`renderItem`) instead of `nativeTemplate`, two opt-in props harden fast flings and dynamic heights:

```tsx
<NitroList
  data={posts}
  renderItem={renderPost}
  estimatedItemSize={220}
  keyExtractor={(p) => p.id}
  recycleItems
  hideItemsUntilMeasured
  preventBlanking={{ maxHoldMs: 32 }}
/>
```

- `hideItemsUntilMeasured` gates freshly bound dynamic cells natively before draw until their real height is measured (zero extra React renders).
- `preventBlanking` applies soft UI-thread boundary pacing via C++ `CoastPacing` during momentum when Fabric is still mounting leading-edge cells, capped at `maxHoldMs` (default `32 ms`, clamped `0–250 ms`) so it never freezes the UI thread — using momentum-preserving scroll clamping on Android and opt-in pre-commit gating on iOS. On low-end Android under 100 ms JS stalls, it reduces blank frames by **80%** (`3.23% -> 0.65%`) with negligible hitch impact (`+0.1`).

## Native templates (opt-in)

By default, `NitroList` renders any arbitrary React JSX through `renderItem` while running layout, recycling, measurements, MVCP, and positioning natively via the Nitro Native Host.

When you want **maximum native throughput** on data-driven feeds, chats, or photo grids — **zero React/JS calls during scroll** and **0.0% blank frames even when the JS thread is blocked for 100 ms** — you can opt into `nativeTemplate` (requires `recycleItems`).

### Feature-flag toggle (`enabled`)

`nativeTemplate` is completely **opt-in** and includes a built-in `enabled` flag (defaults to `true`). You can toggle it per list, via remote config, or with a simple feature flag — whenever `enabled` is `false` (or `nativeTemplate` is omitted), `NitroList` falls back seamlessly to your standard React `renderItem`:

```tsx
import { useMemo } from 'react';
import {
  NitroList,
  resolveNativeImageUri,
  type NativeTemplateConfig,
} from '@nhcorrea/react-native-nitro-list';

const USE_NATIVE_TEMPLATES = true; // toggle on/off per screen or via feature flag

type Post = {
  id: string;
  author: string;
  avatar: string;
  body: string;
  photo?: string;
  aspectRatio?: number;
};

function Feed({ posts, onOpenPost }: { posts: Post[]; onOpenPost: (post: Post) => void }) {
  const nativeTemplate = useMemo<NativeTemplateConfig<Post>>(
    () => ({
      enabled: USE_NATIVE_TEMPLATES,
      getTemplateKey: (item) => (item.photo ? 'photo' : 'text'),
      onPress: (index, action) => {
        if (action === 'open') onOpenPost(posts[index]!);
      },
      templates: {
        text: {
          type: 'column',
          backgroundColor: '#ffffff',
          paddingHorizontal: 16,
          paddingVertical: 12,
          gap: 8,
          borderBottomWidth: 1,
          borderBottomColor: '#e3e8ee',
          pressAction: 'open',
          children: [
            {
              type: 'row',
              alignItems: 'center',
              gap: 10,
              children: [
                { type: 'image', uriField: 'avatar', width: 40, height: 40, borderRadius: 20 },
                { type: 'text', textField: 'author', fontSize: 15, fontWeight: '600', color: '#14232f' },
              ],
            },
            { type: 'text', textField: 'body', fontSize: 15, lineHeight: 21, color: '#22313d' },
          ],
        },
        photo: {
          type: 'column',
          backgroundColor: '#ffffff',
          paddingHorizontal: 16,
          paddingVertical: 12,
          gap: 8,
          borderBottomWidth: 1,
          borderBottomColor: '#e3e8ee',
          pressAction: 'open',
          children: [
            {
              type: 'row',
              alignItems: 'center',
              gap: 10,
              children: [
                { type: 'image', uriField: 'avatar', width: 40, height: 40, borderRadius: 20 },
                { type: 'text', textField: 'author', fontSize: 15, fontWeight: '600', color: '#14232f' },
              ],
            },
            { type: 'text', textField: 'body', fontSize: 15, lineHeight: 21, color: '#22313d' },
            {
              type: 'image',
              uriField: 'photo',
              aspectRatioField: 'aspectRatio',
              borderRadius: 10,
              backgroundColor: '#d6dde4',
              resizeMode: 'cover',
            },
          ],
        },
      },
      extractFields: (item) => ({
        author: item.author,
        avatar: resolveNativeImageUri(item.avatar),
        body: item.body,
        photo: item.photo ? resolveNativeImageUri(item.photo) : null,
        aspectRatio: item.aspectRatio ?? 16 / 9,
      }),
    }),
    [posts, onOpenPost],
  );

  return (
    <NitroList
      data={posts}
      renderItem={renderPostFallback}
      nativeTemplate={nativeTemplate}
      estimatedItemSize={220}
      keyExtractor={(p) => p.id}
      getItemType={(p) => (p.photo ? 'photo' : 'text')}
      recycleItems
    />
  );
}
```

How it works in 3.0:
- **Single-View native canvas cells:** On Android 10+ (API 29+), `NitroTemplateCanvasCell` records directly into a cached HWUI **`RenderNode` DisplayList** with opaque GPU bitmap promotion (`setHasAlpha(false)` + `Bitmap.Config.HARDWARE`, saving **~14 MB / ~11% PSS**) and a viewport-distance `PriorityBlockingQueue` decoder. On iOS, `NLTemplateCanvasCell` runs layout directly on shared **C++20 `TemplateLayoutEngine`** with 1-pass `CGImageSourceCreateThumbnailAtIndex` thumbnails and non-blocking press feedback. Older Android APIs fall back automatically to recycled Android Views.
- **Write as JSX with `NitroList.*` + `/babel`:** Add `['@nhcorrea/react-native-nitro-list/babel']` to `babel.config.js` and write normal JSX or strictly typed `<NitroList.View>`, `<NitroList.Text>`, `<NitroList.Image>`, `<NitroList.Pressable>`, `<NitroList.Gradient>`, `<NitroList.Path>`, `<NitroList.Draw>`, and `<NitroList.Island>` directly from `NitroList` (single import!). Run `npx nitro-list-explain src/` to audit native compilation coverage and bailout hints.
- **Full CSS, live `< 0.1 ms` patching & Hybrid React Islands:** Supports `justifyContent`, `position: 'absolute'`, `zIndex`, asymmetric margins, `min/max`, `opacity`, per-corner radii, individual borders, shadows, `textAlign`, `fontFamily`, `italic`, `letterSpacing`, `textDecorationLine`, inline `spans[]`, `gradient`, SVG `path`, `tintColor`, `onLongPress`/`onPressIn`/`onPressOut`/`pressOpacity`/`pressScale`/`androidRippleColor`, `numericRoll`, `ref.current.patchTemplateFields(...)`, and Hybrid Canvas + React Islands (`<NitroList.Island>` / `renderIsland` / `autoIslands: true`) so interactive components (video, maps, Reanimated) run inside native canvas cutouts with lazy hydration (`immediate | onSettle | onPress`).
- **Custom vector drawing & native registries:** Encode 15 binary `'NLD1'` opcodes with `NitroListDrawWriter` / `buildNitroListDrawOps` from `@nhcorrea/react-native-nitro-list/template` for `<NitroList.Draw>`, or register custom Kotlin (`NitroTemplateRegistry`) / Objective-C & Swift (`NLTemplateRegistry`) painters for `type: 'custom'` nodes.
- **Scales to 1M+ items & zero-race 100k jumps:** Lock-free JSI chunk streaming and destination window pre-packing keep 100,000-item dynamic jumps at **27.68 ms** `frameP95` (**2.35× faster** than v2.x) with **0** mounts and **0** renders.

> **Verified on low-end Android hardware (Android 13, 5-rep PMU medians):** `nativeTemplate` uses **3.72×–6.47× less JS CPU** than LegendList and FlashList, maintains **0.00% blank frames**, **0 mounts**, **0 JS renders**, and **`longestHitchMs = 16.6 ms`** across feed, grid, chat, 100 ms JS freeze (`busy100`), and live prepend. Full guide at [nitrolist.nhcorrea.com/features/native-templates](https://nitrolist.nhcorrea.com/features/native-templates/).

## Native image prefetching

When rendering standard React cells (`renderItem`) with `recycleItems`, you can pass `getImageUris` (and optional `imagePrefetchConfig`) so the native host prefetches lookahead images into Fresco (Android) / `NSURLSession` cache (iOS) in the direction of scroll and cancels obsolete fetches when the user reverses direction:

```tsx
<NitroList
  data={photos}
  renderItem={renderPhoto}
  estimatedItemSize={240}
  keyExtractor={(p) => p.id}
  recycleItems
  getImageUris={(item) => [item.avatarUrl, item.photoUrl]}
  imagePrefetchConfig={{ lookaheadItems: 10, width: 360, height: 240 }}
/>
```

## Sections (`/section-list`)

```tsx
import { NitroSectionList } from '@nhcorrea/react-native-nitro-list/section-list';

const keyExtractor = (item: Item) => item.id;
const renderItem = ({ item }: { item: Item }) => <Row item={item} />;
const renderSectionHeader = ({ section }: { section: Section }) => <Header title={section.title} />;

<NitroSectionList
  sections={sections}
  estimatedItemSize={64}
  keyExtractor={keyExtractor}
  renderItem={renderItem}
  renderSectionHeader={renderSectionHeader}
/>;
```

Sections are flattened into a typed row union (`header | item | separator | footer`) over a single NitroList, so each row kind gets its own native size statistics for free.

| Prop | Description |
| --- | --- |
| `sections` | `ReadonlyArray<{ data, key? }>`. The section `key` falls back to its index. |
| `renderItem` | `({ item, index, section }) => ReactElement \| null` — `index` is the index **within the section**. |
| `renderSectionHeader` | Rendered once per section. Omitting it removes header rows entirely. |
| `renderSectionFooter` | Rendered after the last item of each section. |
| `ItemSeparatorComponent` | Inserted between items of the same section (never after the last one). |
| `stickySectionHeadersEnabled` | Defaults to `true`. |
| `keyExtractor` / `getItemType` | Operate on your items, not on the flattened rows. |
| `onViewableItemsChanged` | Tokens carry `section` and `sectionIndex` alongside the usual fields. |

Everything else from [`NitroListProps`](#props) is forwarded. The handle is the full [`NitroListHandle`](#imperative-handle) plus:

```tsx
await ref.current?.scrollToLocation({ sectionIndex: 3, itemIndex: 0 });
```

`itemIndex: 0` is the section header, matching React Native's `SectionList`.

The flattening helpers are exported too (`flattenSections`, `flatIndexForLocation`) if you need to map between locations and flat indices yourself.

## Keyboard-aware chat (`/keyboard`)

```tsx
import {
  KeyboardAwareNitroList,
  useKeyboardScrollToEnd,
} from '@nhcorrea/react-native-nitro-list/keyboard';

<KeyboardAwareNitroList
  data={messages}
  renderItem={renderMessage}
  estimatedItemSize={72}
  keyExtractor={m => m.id}
  anchoredEndSpace={{ anchorIndex: lastUserMessageIndex }}
  keyboardLiftBehavior="whenAtEnd"
/>;
```

Requires the optional peer `react-native-keyboard-controller` (>= 1.21.7). The wrapper renders through its `KeyboardChatScrollView`, feeds the `anchoredEndSpace` pad into the keyboard's blank-space floor — so opening the keyboard absorbs into the pad instead of shoving content — and routes content-inset changes into `reportContentInset`.

| Prop | Type | Description |
| --- | --- | --- |
| `keyboardOffset` | `number` | Extra offset above the keyboard in dp. |
| `keyboardLiftBehavior` | `'always' \| 'whenAtEnd' \| 'persistent' \| 'never'` | When the content should lift with the keyboard. |
| `extraContentPadding` | `SharedValue<number>` | Additional padding driven from the UI thread (e.g. a growing composer). |
| `keyboardFreeze` | `boolean \| SharedValue<boolean>` | Temporarily freeze keyboard-driven adjustments. |

Plus every [`NitroListProps`](#props). The ref is a [`NitroListHandle`](#imperative-handle).

`useKeyboardScrollToEnd(ref)` returns a callback that dismisses the keyboard and scrolls to the end in parallel. `getKeyboardControllerModule()` returns the peer module or `null`, so you can branch on availability without a bare `require`.

## UI-thread scroll mode (experimental)

```tsx
<NitroList
  data={items}
  renderItem={renderItem}
  estimatedItemSize={64}
  experimentalUiThreadScroll
  onScrollWorklet={event => {
    'worklet';
    headerOffset.value = event.contentOffset.y; // runs on the UI thread
  }}
/>
```

With `experimentalUiThreadScroll` on, a Reanimated worklet is the only scroll driver: it feeds the native engine and positions sticky headers every frame on the UI thread, and the JS thread wakes **only when the rendered range changes** (plus throttled ticks when `onViewableItemsChanged` is set). During a steady scroll inside the rendered window, your app's JS budget is untouched.

Notes:

- The default outer ScrollView becomes an `Animated.ScrollView` automatically. A custom `renderScrollComponent` must be backed by one.
- Turning `experimentalUiThreadScroll` on or off after mount remounts the scroll component, so its scroll handler is registered with Reanimated from the start.
- `onScrollWorklet` must carry the `'worklet'` directive — automatic workletization does not cross package boundaries.
- A plain JS `onScroll` still works but costs one JS wakeup per tick and receives a minimal synthesized event (`{ nativeEvent: { contentOffset } }`). Dev builds warn about this combination.
- If animated components stutter *during* scroll, look at Reanimated's app-side static feature flags (`DISABLE_COMMIT_PAUSING_MECHANISM`, plus React Native's `preventShadowTreeCommitExhaustion` on RN 0.81+) — only the app can set those.

## Performance monitoring (`/dev`)

```ts
import { NitroListPerfMonitor } from '@nhcorrea/react-native-nitro-list';

NitroListPerfMonitor.enable(); // also resets the counters
// ... interact with the list ...
console.log(NitroListPerfMonitor.getSnapshot());
NitroListPerfMonitor.disable();
```

`getSnapshot()` returns a `NitroListPerfSnapshot` covering:

| Group | Fields | Reads as |
| --- | --- | --- |
| Blank area | `scrollSamples`, `blankSamples`, `blankPxMax`, `blankPxSum` | Empty pixels visible during scroll. `blankSamples: 0` means the window always stayed ahead of the finger. |
| Range | `rangeEvents`, `rangeLatencySamples`, `rangeLatencySumMs`, `rangeLatencyMaxMs`, `rangeLatencyTail` | How long it takes from a scroll dispatch to a new engaged range. The tail is `{ count, max, p50, p95, p99 }`. |
| Mounting | `itemMounts`, `itemUnmounts`, `itemRenders`, `itemContentRenders`, `mountBurst` | Mount churn and how many cells mount in a single burst. |
| Native traffic | `jsiCalls`, `batchFlushes`, `batchPairsSum`, `batchPairsMax`, `layoutVersionBumps` | How much crosses into C++ — measurements batched per flush, and how often the layout version had to move. |
| Startup | `firstRangeLatencyMs` | Time from mount to the first rendered range. |
| `scrollToIndex` | `scrollToIndexStarts`, `scrollToIndexCompletions`, `lastScrollToIndex` | Convergence stats: `{ durationMs, prewarmRestarts, correctionPasses, animated }`. |
| Fling prewarm | `flingPrewarmOutcomes`, `flingPrewarmMisses` | How often a projected fling landing zone was already mounted. |

Instrumentation is compiled only when `__DEV__` is on, when `EXPO_PUBLIC_NITRO_BENCH=1`, or when `globalThis.__NITRO_LIST_PERF__ === true` — set the global before importing the library to measure a release build. In production builds without those, the counters compile out.

The `/dev` entry point also exports:

- `NitroListBenchmarkScreen` — a ready-made harness you can mount on a dev route to run scripted scroll runs and print snapshots.
- `NITRO_LIST_PERF_COMPILED` — whether instrumentation is active in this build.
- `NitroListDevFlags` / `NITRO_LIST_DEV_FLAG_KEYS` — runtime switches for debugging. Keep the defaults in production.

## Development warnings

Dev builds print a one-time `[nitro-list]` warning, with the fix, when they detect:

- `data` changing without a `keyExtractor` — every update drops measured sizes back to estimates.
- A duplicate key in the rendered window — React reuses the wrong cell and corrupts measurements.
- A list with data whose viewport still measures 0 — it needs a bounded height.
- `estimatedItemSize` off by more than 40% from the measured mean (after 8 samples) — it suggests the value to use.
- `getFixedItemSize` returning a size that doesn't match what the cell actually measured — the fixed value wins, so following items would overlap or gap.
- `maintainVisibleContentPosition` with a custom `renderScrollComponent` that may not be forwarding the prop.
- `numColumns` combined with `horizontal`.
- A JS `onScroll` under `experimentalUiThreadScroll`.
- `renderItem` changing identity on 10 consecutive renders — every mounted cell re-renders each time.
- `recycleItems` left unset on a list that has mounted 100 new cells after its first window — every item that enters the window creates its native views from scratch. Set `recycleItems`, or `recycleItems={false}` to keep fresh cells and silence it.
- Slow JS renders exceeding the 120 Hz frame budget (`> 8.333 ms` in `__DEV__`, sampled cleanly without spam).
- Hidden `0×0` containers (inactive tabs / `display: 'none'`) automatically preserve existing measured sizes and type means instead of corrupting estimates with `0 dp` samples.

## Recipes

**Chat with streaming responses**

```tsx
<NitroList
  data={messages}
  renderItem={renderMessage}
  estimatedItemSize={72}
  keyExtractor={m => m.id}
  maintainVisibleContentPosition={{ data: true }}
  alignItemsAtEnd
  maintainScrollAtEnd
  anchoredEndSpace={{ anchorIndex: lastUserMessageIndex }}
  onStartReached={loadOlderMessages}
/>
```

**Feed with uniform rows** — skip measurement entirely:

```tsx
<NitroList
  data={rows}
  renderItem={renderRow}
  estimatedItemSize={88}
  keyExtractor={r => r.id}
  getItemType={r => r.kind}
  getFixedItemSize={(_item, _index, type) => (type === 'row' ? 88 : undefined)}
/>
```

**Mixed content you can't measure up front** — let it learn:

```tsx
<NitroList
  data={rows}
  renderItem={renderRow}
  estimatedItemSize={96}
  keyExtractor={r => r.id}
  getItemType={r => r.kind}
  autoFixedItemSizes
/>
```

**Grid**

```tsx
<NitroList
  data={photos}
  renderItem={renderPhoto}
  estimatedItemSize={120}
  keyExtractor={p => p.id}
  numColumns={3}
  columnWrapperStyle={{ rowGap: 8, columnGap: 8 }}
/>
```

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Nothing renders | The viewport measures 0 — give the list a bounded height. |
| Blank space during fast scrolls | Raise `drawDistance`, or make cells cheaper with `adaptiveRenderMode`. |
| Scroll position jumps after data updates | Add a `keyExtractor`; for prepends, enable `maintainVisibleContentPosition={{ data: true }}`. |
| Items overlap or leave gaps | `getFixedItemSize` disagrees with the real layout — check the dev warning. |
| Rows re-render on every data update | Pass a stable `itemsAreEqual`, and keep `renderItem` referentially stable. |
| `maintainVisibleContentPosition` does nothing | A custom `renderScrollComponent` isn't forwarding the prop, or has `removeClippedSubviews` on. |
| Animations stutter while scrolling | See the Reanimated feature flags noted in [UI-thread scroll mode](#ui-thread-scroll-mode-experimental). |
| Frames drop on Android when many text cells mount at once | Text layout on the UI thread. Turn on `recycleItems`, and consider React Native's prepared text layout (`enablePreparedTextLayout` with `enableAndroidTextMeasurementOptimizations`), which moves text layout off the mount. NitroList works with these flags; they are app-wide React Native feature flags in 0.86–0.88 and already on by default in React Native's main branch. |

## Benchmarks

To validate real-world behavior under tight CPU/GPU budgets, we run paired **5-repetition** benchmarks on a low-end Android device (`Android 13`, `arm64-v8a` release APK, `60 Hz`, **135/135 valid runs** in the v3.0.0 shootout) measuring per-thread PMU runtime CPU (`JS CPU`, `UI CPU`, `Render CPU`, `Total CPU`), Android `FrameTimeline` (`Jank`, `Frame P95`, `Overrun`, `longestHitchMs`), mounts/renders, and visual coverage (`Blank %`). **LegendList** and **FlashList** run in the exact same release APK with each library's documented recommended props (`recycleItems`, `getItemType`, `estimatedItemSize`).

### v3.0.0 3-Way Scroll Fluidity Shootout (Low-End Android 13, 5-rep Medians)

| Scenario | Implementation | Jank | Frame P95 | Overrun | Blank % | Mounts / Renders | JS CPU | Total CPU |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Dynamic feed fling** *(`flu-feed-g3`)* | **NitroList 3.0 (`nativeTemplate`)** | **2** | **21.23 ms** | **5.84 ms** | **0.00%** | **0 / 0** | **104.56 ms** | **1,381.74 ms** |
| | **NitroList 3.0 (JSX)** | **2** | 21.99 ms | **6.08 ms** | **0.00%** | **0 / 24** | **228.17 ms** | **1,676.03 ms** |
| | LegendList | 2 | 21.27 ms | 7.99 ms | 0.00% | 0 / 25 | 426.57 ms | 1,897.41 ms |
| | FlashList | 2 | 21.22 ms | 7.70 ms | 0.00% | 6 / 26 | 520.61 ms | 2,000.33 ms |
| **3-column photo grid** *(`flu-grid-g3`)* | **NitroList 3.0 (`nativeTemplate`)** | **2** | **21.74 ms** | **8.26 ms** | **0.00%** | **0 / 0** | **104.78 ms** | **1,599.39 ms** |
| | **NitroList 3.0 (JSX)** | 4 | 27.57 ms | 20.45 ms | 0.00% | 3 / 96 | **341.13 ms** | **1,979.09 ms** |
| | LegendList | 2 | 25.77 ms | 16.49 ms | 0.00% | 3 / 99 | 656.75 ms | 2,293.00 ms |
| | FlashList | 2 | 26.18 ms | 17.26 ms | 0.00% | 3 / 99 | 677.44 ms | 2,314.65 ms |
| **Bidirectional chat** *(`flu-chat-g6`)* | **NitroList 3.0 (`nativeTemplate`)** | **2** | **23.16 ms** | **1.75 ms** | **0.00%** | **0 / 0** | **50.05 ms** | **674.53 ms** |
| | **NitroList 3.0 (JSX)** | **1** | **23.53 ms** | **1.09 ms** | **0.00%** | **0 / 19** | **95.72 ms** | **776.44 ms** |
| | LegendList | 41 | 40.06 ms | 168.29 ms | 0.00% | 1 / 21 | 186.02 ms | 793.91 ms |
| | FlashList | 45 | 40.09 ms | 187.23 ms | 0.00% | 0 / 8 | 271.29 ms | 871.06 ms |
| **Feed under 100 ms JS freeze** *(`busy100`)* | **NitroList 3.0 (`nativeTemplate`)** | **2** | **21.09 ms** | **1.28 ms** | **0.00%** | **0 / 0** | **1,056.71 ms** | **2,218.02 ms** |
| | **NitroList 3.0 (JSX)** | 3 | 22.04 ms | 2.99 ms | **3.23%** | **0 / 24** | **1,170.00 ms** | **2,514.63 ms** |
| | LegendList | 2 | 21.26 ms | 2.99 ms | 4.55% | 0 / 25 | 1,259.12 ms | 2,573.08 ms |
| | FlashList | 2 | 21.19 ms | 1.33 ms | 3.25% | 4 / 26 | 1,317.38 ms | 2,651.55 ms |
| **Live chat prepend** *(`flu-chat-g2-prepend`)* | **NitroList 3.0 (`nativeTemplate`)** | **2** | **21.44 ms** | **7.39 ms** | **0.00%** | **0 / 0** | **107.74 ms** | **987.03 ms** |
| | **NitroList 3.0 (JSX)** | **2** | 21.78 ms | **6.94 ms** | **0.00%** | **0 / 17** | **138.93 ms** | **1,082.19 ms** |
| | LegendList | 2 | 21.73 ms | 7.59 ms | 0.00% | 2 / 28 | 466.25 ms | 1,679.19 ms |
| | FlashList | 3 | 21.58 ms | 9.93 ms | 0.00% | 0 / 42 | 391.04 ms | 1,156.54 ms |
| **100,000-item dynamic jump** *(`flu-feed100k-g8`)* | **NitroList 3.0 (`nativeTemplate`, 5/5 PASS)** | **5** | **27.68 ms** | **47.85 ms** | 41.18% | **0 / 0** | **208.72 ms** | **723.43 ms** |

### Cold Mount Latency (`compare`, Low-End Android 13, 5-rep Medians)

| Scenario | Implementation | `firstRowLayoutMs` | `listReadyMs` | `contentFrameCommitMs` | JS CPU | Total CPU |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| **`mount-dynamic`** | **NitroList 3.0** | **30.86 ms** | **10.52 ms** | **44.71 ms** | **57.06 ms** | 164.53 ms |
| | LegendList | 34.98 ms | 27.97 ms | 58.00 ms | 68.29 ms | 166.33 ms |
| | FlashList | 42.47 ms | 62.22 ms | 70.91 ms | 70.75 ms | 160.46 ms |
| **`mount-fixed`** | **NitroList 3.0** | 35.96 ms | 11.79 ms | 74.74 ms | **63.56 ms** | **185.80 ms** |
| | LegendList | 34.78 ms | 9.47 ms | 68.75 ms | 75.78 ms | 197.12 ms |
| | FlashList | 50.36 ms | 74.52 ms | 76.95 ms | 86.87 ms | 202.48 ms |

> Lower is better for every metric above. Across all five 1,000-item scenarios, `nativeTemplate` hit `longestHitchMs = 16.59–16.62 ms` (zero hitches beyond a single 60 Hz frame), **0** mounts, **0** renders, and **0.00%** blank frames. See [nitrolist.nhcorrea.com/benchmarks](https://nitrolist.nhcorrea.com/benchmarks/) for speedup multipliers, 1M `NitroListDataSource`, and `androidHardwareBitmap` memory benchmarks.

### 1,000,000-Item `NitroListDataSource` & Zero-Blank Benchmarks (Low-End Android 13 / `arm64-v8a`, 5 repetitions)

| Operation *(1,000,000 items)* | On-Device `NitroListDataSource` (JSX, 5-rep median) | On-Device `NitroListDataSource` (`nativeTemplate` + HW bitmap, 5-rep median) | C++ `SparseLayoutCore` Host Microbench |
| --- | --- | --- | --- |
| **Initial mount** | **8.94 ms** *(9 `getItem` calls, 0 `getKey`, 1 parent render)* | **107.55 ms** | **0.75 µs** *(72 B memory)* |
| **`scrollToIndex(500_000)`** | **60.01 ms** · **0 px error (5/5 PASS)** | **102.83 ms** · **0 px error (5/5 PASS)** | **0.04 µs** |
| **Prepend 100 items** *(MVCP anchored)* | **0.407 ms** · **0 px drift (5/5 PASS)** · **0 parent renders** | **3.333 ms** | **0.38 µs** |
| **Mid-list insert 10 at 500k** | **0.513 ms** · **0 parent renders** | — | **1.25 µs** |
| **Single item update at 500k** | **0.287 ms** · **0 parent renders** | **0.403 ms** | **1.67 µs** |
| **Peak process PSS** | **123.24 MB** *(5-rep median across full 1M JSX + template probe)* | *(shared process)* | — |

| Opt-in Benchmark *(5-rep median on Android 13)* | Baseline | Opt-in Configuration | Delta |
| --- | --- | --- | --- |
| **Feed under 100 ms JS freeze** *(JSX default → `preventBlanking + hideItemsUntilMeasured`)* | 3.23% blank · 25.4 hitch | **0.65% blank** · 25.5 hitch | **-80% blank frames** |
| **Feed under 100 ms JS freeze** *(`nativeTemplate` SW → `androidHardwareBitmap: true`)* | 126.2 MB peak PSS | **112.0 MB peak PSS** | **-14.2 MB (-11.2%) PSS** |
| **3-column photo grid fling** *(`nativeTemplate` SW → `androidHardwareBitmap: true`)* | 129.7 MB peak PSS | **116.0 MB peak PSS** | **-13.7 MB (-10.6%) PSS** |

### Architecture at a glance

| Capability | NitroList 3.0 | FlashList v2 | LegendList | FlatList |
| --- | :---: | :---: | :---: | :---: |
| C++ layout engine & recycling pool (JSI / Nitro) | Yes | JS / native view | JS | JS |
| 1M-item sparse C++ piece-tree & `dataSource` mutations | Yes (O(log B)) | No | No | No |
| UI-thread scroll, measurement, MVCP & sticky host | Yes (built-in) | Partial | Partial | No |
| Single-View HWUI `RenderNode` / iOS Canvas `nativeTemplate` | Yes (Android + iOS) | No | No | No |
| Zero-JS JSX compiler (`/babel`), `/template` & Hybrid Islands | Yes | No | No | No |
| `< 0.1 ms` live field patching (`patchTemplateFields`) & `<NitroList.Draw>` | Yes | No | No | No |
| Native directional image prefetch (`getImageUris`) | Yes (Fresco / URLSession) | No | No | No |
| Works without Reanimated / Worklets | Yes | Yes | Yes | Yes |
| Convergent `Promise` `scrollToIndex` on 100k–1M dynamic items | Yes (0 px) | Yes | Approximate | Needs `getItemLayout` |

## Development

- [Recipes](https://nitrolist.nhcorrea.com/guides/recipes/) — examples for common list layouts and interactions.
- `npm run codegen` — regenerate Nitro bindings (`nitrogen/generated`) after touching `src/NitroListEngine.nitro.ts`, then build.
- `npm test` — Jest suite for the TypeScript layer.
- `npm run test:template-layout` — compiles and runs the C++20 `TemplateLayoutEngine` suite with ASan/UBSan.
- `npm run test:sparse` — compiles and runs the C++ `SparseLayoutCore` unit, fuzz (74,000 ops), and 1M microbench suite with ASan/UBSan.
- `npm run test:engine` — tests the production engine and generated Nitro interface with ASan/UBSan; only the host transport is stubbed.
- `npm run test:cpp` — compiles and runs the C++ `LayoutCore` host tests with ASan/UBSan (no device needed).
- `npm run typecheck` / `npm run build` — TS validation and library output (`lib/`).
- `npm run verify:package` — checks the tarball npm would publish (entry points, CLI bin, and every relative import resolve inside it).

Releases are automated from commit messages (conventional commits + semantic-release).

## License

MIT © Nathã Corrêa
