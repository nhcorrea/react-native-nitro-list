import type React from 'react';
import {Image, type ImageSourcePropType} from 'react-native';

import {NitroModules} from './nitroModules';

export type NativeTemplateAlign = 'flex-start' | 'center' | 'flex-end' | 'stretch';
export type NativeTemplateJustify =
  | 'flex-start'
  | 'center'
  | 'flex-end'
  | 'space-between'
  | 'space-around'
  | 'space-evenly';
export type NativeTemplateFontWeight = 'normal' | '500' | '600' | '700' | 'bold';
export type NativeTemplateResizeMode = 'cover' | 'contain' | 'stretch';
export type NativeTemplateIosTextRenderer = 'label' | 'core-text';
export type NativeTemplateTextAlign = 'left' | 'center' | 'right';
export type NativeTemplateTextDecoration =
  | 'none'
  | 'underline'
  | 'line-through'
  | 'underline line-through';
export type NativeTemplateIslandHydrate = 'immediate' | 'onSettle' | 'onPress';
export type NativeTemplateDragAxes = 'none' | 'horizontal' | 'vertical' | 'both';

export interface NativeTemplateBaseNode {
  id?: string;
  marginTop?: number;
  marginBottom?: number;
  marginLeft?: number;
  marginRight?: number;
  width?: number;
  height?: number;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  maxWidthPercent?: number;
  flex?: number;
  flexShrink?: number;
  alignSelf?: NativeTemplateAlign;
  alignSelfField?: string;
  position?: 'relative' | 'absolute';
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
  zIndex?: number;
  opacity?: number;
  opacityField?: string;
  visibleField?: string;
  pressAction?: string;
  longPressAction?: string;
  pressOpacity?: number;
  pressScale?: number;
  androidRippleColor?: string;
}

export interface NativeTemplateBoxNode extends NativeTemplateBaseNode {
  type: 'column' | 'row' | 'box';
  backgroundColor?: string;
  backgroundColorField?: string;
  borderRadius?: number;
  borderTopLeftRadius?: number;
  borderTopRightRadius?: number;
  borderBottomRightRadius?: number;
  borderBottomLeftRadius?: number;
  borderCurve?: 'circular' | 'continuous';
  borderWidth?: number;
  borderColor?: string;
  borderTopWidth?: number;
  borderTopColor?: string;
  borderRightWidth?: number;
  borderRightColor?: string;
  borderBottomWidth?: number;
  borderBottomColor?: string;
  borderLeftWidth?: number;
  borderLeftColor?: string;
  shadowColor?: string;
  shadowOpacity?: number;
  shadowRadius?: number;
  shadowOffsetX?: number;
  shadowOffsetY?: number;
  elevation?: number;
  overflow?: 'visible' | 'hidden';
  padding?: number;
  paddingHorizontal?: number;
  paddingVertical?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  gap?: number;
  aspectRatio?: number;
  aspectRatioField?: string;
  alignItems?: NativeTemplateAlign;
  justifyContent?: NativeTemplateJustify;
  children?: NativeTemplateNode[];
}

export interface NativeTemplateTextSpan {
  text?: string;
  textField?: string;
  color?: string;
  colorField?: string;
  backgroundColor?: string;
  fontSize?: number;
  fontWeight?: NativeTemplateFontWeight;
  fontStyle?: 'normal' | 'italic';
  textDecorationLine?: NativeTemplateTextDecoration;
}

export interface NativeTemplateTextNode extends NativeTemplateBaseNode {
  type: 'text';
  text?: string;
  textField?: string;
  spans?: NativeTemplateTextSpan[];
  fontSize?: number;
  fontWeight?: NativeTemplateFontWeight;
  fontFamily?: string;
  fontStyle?: 'normal' | 'italic';
  lineHeight?: number;
  letterSpacing?: number;
  textAlign?: NativeTemplateTextAlign;
  textDecorationLine?: NativeTemplateTextDecoration;
  color?: string;
  colorField?: string;
  maxLines?: number;
  numericRoll?: boolean;
  /**
   * iOS-only single-line text renderer. When set to `'core-text'` alongside `maxLines: 1`,
   * shapes and draws the line via CoreText (`CTLine`) in a lightweight `CALayer`, bypassing
   * `UILabel`/TextKit overhead. Ignored on Android and when `maxLines !== 1`.
   */
  iosRenderer?: NativeTemplateIosTextRenderer;
}

export interface NativeTemplateImageNode extends NativeTemplateBaseNode {
  type: 'image';
  uri?: string;
  uriField?: string;
  aspectRatio?: number;
  aspectRatioField?: string;
  borderRadius?: number;
  borderTopLeftRadius?: number;
  borderTopRightRadius?: number;
  borderBottomRightRadius?: number;
  borderBottomLeftRadius?: number;
  borderCurve?: 'circular' | 'continuous';
  borderWidth?: number;
  borderColor?: string;
  backgroundColor?: string;
  tintColor?: string;
  tintColorField?: string;
  resizeMode?: NativeTemplateResizeMode;
  /**
   * Android-only opt-in (API 29+, images >= 128px): copies decoded Fresco bitmaps into
   * `Bitmap.Config.HARDWARE` GPU buffers to avoid duplicate Java/native heap backing stores.
   * Ignored on iOS and below Android 10.
   */
  androidHardwareBitmap?: boolean;
}

export interface NativeTemplateGradientNode extends Omit<NativeTemplateBoxNode, 'type'> {
  type: 'gradient';
  colors: string[];
  colorsField?: string;
  locations?: number[];
  startX?: number;
  startY?: number;
  endX?: number;
  endY?: number;
}

export interface NativeTemplatePathNode extends NativeTemplateBaseNode {
  type: 'path';
  d?: string;
  dField?: string;
  viewBoxWidth?: number;
  viewBoxHeight?: number;
  fill?: string;
  fillField?: string;
  stroke?: string;
  strokeField?: string;
  strokeWidth?: number;
  fillRule?: 'nonzero' | 'evenodd';
  aspectRatio?: number;
  aspectRatioField?: string;
}

export interface NativeTemplateDrawNode extends NativeTemplateBaseNode {
  type: 'draw';
  drawField: string;
  aspectRatio?: number;
  aspectRatioField?: string;
  cullOffscreen?: boolean;
}

export interface NativeTemplateIslandNode extends NativeTemplateBaseNode {
  type: 'island';
  islandId: string;
  hydrate?: NativeTemplateIslandHydrate;
  dragAxes?: NativeTemplateDragAxes;
  aspectRatio?: number;
  aspectRatioField?: string;
  fallback?: NativeTemplateNode;
}

export interface NativeTemplateCustomNode extends NativeTemplateBaseNode {
  type: 'custom';
  customType: string;
  propsField?: string;
  staticProps?: Record<string, string | number | boolean>;
  aspectRatio?: number;
  aspectRatioField?: string;
}

export type NativeTemplateNode =
  | NativeTemplateBoxNode
  | NativeTemplateTextNode
  | NativeTemplateImageNode
  | NativeTemplateGradientNode
  | NativeTemplatePathNode
  | NativeTemplateDrawNode
  | NativeTemplateIslandNode
  | NativeTemplateCustomNode;

export type NativeTemplateFieldValue = string | number | boolean | null | undefined;

export interface NativeTemplateConfig<T> {
  /**
   * Opt-in toggle flag. Defaults to `true` when `nativeTemplate` is provided.
   * Set to `false` to fall back cleanly to standard React `renderItem` rendering
   * (useful for feature flags, A/B experiments, or gradual rollouts).
   */
  enabled?: boolean;
  /** Declarative native view tree per template key (defaults to 'default'). */
  templates: Record<string, NativeTemplateNode>;
  /** Maps each item to a template key in `templates` (defaults to 'default'). */
  getTemplateKey?: (item: T, index: number) => string;
  /** Extracts flat field values bound natively on the UI thread without invoking React. */
  extractFields: (item: T, index: number) => Record<string, NativeTemplateFieldValue>;
  /** Optional static nativeID prefix (e.g. 'benchmark-row-') formatted as `${prefix}${index}` natively. */
  nativeIdPrefix?: string;
  /** Optional dynamic nativeID per item (overrides `nativeIdPrefix` when set). */
  getNativeId?: (item: T, index: number) => string | undefined;
  /** Optional testID per item. */
  getTestId?: (item: T, index: number) => string | undefined;
  /** Optional press callback for template nodes that specify `pressAction`. */
  onPress?: (index: number, action: string) => void;
  /** Optional long-press callback for template nodes that specify `longPressAction`. */
  onLongPress?: (index: number, action: string) => void;
  /** Optional press-in callback for template nodes that specify `pressAction`. */
  onPressIn?: (index: number, action: string) => void;
  /** Optional press-out callback for template nodes that specify `pressAction`. */
  onPressOut?: (index: number, action: string) => void;
  /**
   * Level 3 Hybrid Islands: renders live React subtrees inside `type: 'island'` cutouts embedded
   * within a native canvas cell. Only called for hydrated islands (`immediate`, `onSettle`, or `onPress`).
   */
  renderIsland?: (info: NativeTemplateIslandRenderInfo<T>) => React.ReactElement | null;
}

export interface NativeTemplateIslandRenderInfo<T> {
  islandId: string;
  item: T;
  index: number;
  width: number;
  height: number;
  /** Monotonically incremented whenever a recycled island slot binds to a different row/island. */
  generation: number;
}

export interface NativeTemplateIslandSpec {
  templateKey: string;
  islandId: string;
  hydrate: NativeTemplateIslandHydrate;
  dragAxes: NativeTemplateDragAxes;
  width?: number;
  height?: number;
  left?: number;
  top?: number;
  aspectRatio?: number;
}

export interface NativeTemplateIslandPlacement {
  itemIndex: number;
  islandId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hydrate: NativeTemplateIslandHydrate;
  dragAxes: NativeTemplateDragAxes;
}

export interface NativeTemplateFieldPatch {
  /** Zero-based item index in the list. */
  index: number;
  /** Partial map of field names (declared in template `*Field` bindings) to new values. */
  fields: Record<string, NativeTemplateFieldValue>;
  /**
   * `'preserve'` (default) skips re-layout and re-records ONLY the affected cell's DisplayList
   * (`< 0.1 ms`). Pass `'invalidate'` when a patched text or visibility field changes cell height.
   */
  layout?: 'preserve' | 'invalidate';
}

export interface CompiledNativeTemplate {
  schemaJson: string;
  templateIndexByKey: Map<string, number>;
  defaultTemplateIndex: number;
  stringFields: string[];
  numberFields: string[];
  stringFieldMap: Map<string, number>;
  numberFieldMap: Map<string, number>;
  nativeIdFieldIdx: number;
  testIdFieldIdx: number;
  hasIslands: boolean;
  islandsByTemplate: Map<string, NativeTemplateIslandSpec[]>;
}

interface WireSpan {
  txt?: string;
  txtF?: number;
  col?: string;
  colF?: number;
  bg?: string;
  fs?: number;
  fw?: number;
  it?: number;
  td?: number;
}

interface WireNode {
  t: 'column' | 'row' | 'box' | 'text' | 'image' | 'gradient' | 'path' | 'draw' | 'island' | 'custom';
  bg?: string;
  bgF?: number;
  br?: number;
  brTL?: number;
  brTR?: number;
  brBR?: number;
  brBL?: number;
  bcCurve?: number;
  bw?: number;
  bc?: string;
  btw?: number;
  btc?: string;
  brw?: number;
  brc?: string;
  bbw?: number;
  bbc?: string;
  blw?: number;
  blc?: string;
  shC?: string;
  shO?: number;
  shR?: number;
  shX?: number;
  shY?: number;
  ovf?: number;
  pl?: number;
  pt?: number;
  pr?: number;
  pb?: number;
  mL?: number;
  mt?: number;
  mR?: number;
  mb?: number;
  gap?: number;
  w?: number;
  h?: number;
  minW?: number;
  maxW?: number;
  minH?: number;
  maxH?: number;
  mwp?: number;
  fx?: number;
  fsr?: number;
  ai?: number;
  jc?: number;
  as?: number;
  asF?: number;
  abs?: number;
  pL?: number;
  pT?: number;
  pR?: number;
  pB?: number;
  zi?: number;
  op?: number;
  opF?: number;
  visF?: number;
  act?: string;
  lAct?: string;
  pOp?: number;
  pSc?: number;
  rip?: string;
  txt?: string;
  txtF?: number;
  sp?: WireSpan[];
  fs?: number;
  fw?: number;
  ff?: string;
  it?: number;
  lh?: number;
  ls?: number;
  ta?: number;
  td?: number;
  col?: string;
  colF?: number;
  ml?: number;
  nRoll?: number;
  ir?: number;
  uri?: string;
  uriF?: number;
  tint?: string;
  tintF?: number;
  ar?: number;
  arF?: number;
  rm?: number;
  ahb?: number;
  gCols?: string[];
  gColsF?: number;
  gLocs?: number[];
  gSX?: number;
  gSY?: number;
  gEX?: number;
  gEY?: number;
  d?: string;
  dF?: number;
  vbW?: number;
  vbH?: number;
  fill?: string;
  fillF?: number;
  stk?: string;
  stkF?: number;
  stkW?: number;
  fRule?: number;
  drawF?: number;
  cull?: number;
  islId?: string;
  hyd?: number;
  dAxes?: number;
  fb?: WireNode;
  cType?: string;
  cPF?: number;
  cSP?: Record<string, string | number | boolean>;
  ch?: WireNode[];
}

function encodeAlign(value: NativeTemplateAlign | undefined): number | undefined {
  switch (value) {
    case 'stretch':
      return 0;
    case 'flex-start':
      return 1;
    case 'center':
      return 2;
    case 'flex-end':
      return 3;
    default:
      return undefined;
  }
}

function encodeFontWeight(value: NativeTemplateFontWeight | undefined): number | undefined {
  switch (value) {
    case 'normal':
      return 400;
    case '500':
      return 500;
    case '600':
      return 600;
    case '700':
    case 'bold':
      return 700;
    default:
      return undefined;
  }
}

function encodeJustify(value: NativeTemplateJustify | undefined): number | undefined {
  switch (value) {
    case 'flex-start':
      return 0;
    case 'center':
      return 1;
    case 'flex-end':
      return 2;
    case 'space-between':
      return 3;
    case 'space-around':
      return 4;
    case 'space-evenly':
      return 5;
    default:
      return undefined;
  }
}

function encodeTextAlign(value: NativeTemplateTextAlign | undefined): number | undefined {
  switch (value) {
    case 'left':
      return 0;
    case 'center':
      return 1;
    case 'right':
      return 2;
    default:
      return undefined;
  }
}

function encodeTextDecoration(value: NativeTemplateTextDecoration | undefined): number | undefined {
  switch (value) {
    case 'underline':
      return 1;
    case 'line-through':
      return 2;
    case 'underline line-through':
      return 3;
    default:
      return undefined;
  }
}

function encodeHydrate(value: NativeTemplateIslandHydrate | undefined): number | undefined {
  switch (value) {
    case 'immediate':
      return 0;
    case 'onSettle':
      return 1;
    case 'onPress':
      return 2;
    default:
      return undefined;
  }
}

function encodeDragAxes(value: NativeTemplateDragAxes | undefined): number | undefined {
  switch (value) {
    case 'horizontal':
      return 1;
    case 'vertical':
      return 2;
    case 'both':
      return 3;
    default:
      return undefined;
  }
}

function encodeResizeMode(value: NativeTemplateResizeMode | undefined): number | undefined {
  switch (value) {
    case 'cover':
      return 0;
    case 'contain':
      return 1;
    case 'stretch':
      return 2;
    default:
      return undefined;
  }
}

const resolvedUriCache = new Map<unknown, string>();

/**
 * Resolves a React Native image source (`require(...)` asset ID or `{uri}`) into a URI string
 * compatible with native Fresco/UIKit image loading in both debug and release builds.
 */
export function resolveNativeImageUri(source: ImageSourcePropType | string | null | undefined): string {
  if (source == null) return '';
  if (typeof source === 'string') return source;
  const cached = resolvedUriCache.get(source);
  if (cached !== undefined) return cached;
  const resolved = Image.resolveAssetSource(source);
  const uri = resolved?.uri ?? '';
  if (resolvedUriCache.size < 512) {
    resolvedUriCache.set(source, uri);
  }
  return uri;
}

export function compileNativeTemplate<T>(config: NativeTemplateConfig<T>): CompiledNativeTemplate {
  const stringFields: string[] = [];
  const stringFieldMap = new Map<string, number>();
  const numberFields: string[] = [];
  const numberFieldMap = new Map<string, number>();
  const imageFieldSet = new Set<number>();
  const hwImageFieldSet = new Set<number>();

  const strIdx = (name: string | undefined): number | undefined => {
    if (!name) return undefined;
    let idx = stringFieldMap.get(name);
    if (idx === undefined) {
      idx = stringFields.length;
      stringFields.push(name);
      stringFieldMap.set(name, idx);
    }
    return idx;
  };

  const numIdx = (name: string | undefined): number | undefined => {
    if (!name) return undefined;
    let idx = numberFieldMap.get(name);
    if (idx === undefined) {
      idx = numberFields.length;
      numberFields.push(name);
      numberFieldMap.set(name, idx);
    }
    return idx;
  };

  const compileNode = (node: NativeTemplateNode): WireNode => {
    const out: WireNode = {t: node.type};
    if (node.marginTop != null) out.mt = node.marginTop;
    if (node.marginBottom != null) out.mb = node.marginBottom;
    if (node.marginLeft != null) out.mL = node.marginLeft;
    if (node.marginRight != null) out.mR = node.marginRight;
    if (node.width != null) out.w = node.width;
    if (node.height != null) out.h = node.height;
    if (node.minWidth != null) out.minW = node.minWidth;
    if (node.maxWidth != null) out.maxW = node.maxWidth;
    if (node.minHeight != null) out.minH = node.minHeight;
    if (node.maxHeight != null) out.maxH = node.maxHeight;
    if (node.maxWidthPercent != null) out.mwp = node.maxWidthPercent;
    if (node.flex != null && node.flex > 0) out.fx = node.flex;
    if (node.flexShrink != null && node.flexShrink > 0) out.fsr = node.flexShrink;
    const asVal = encodeAlign(node.alignSelf);
    if (asVal !== undefined) out.as = asVal;
    if (node.alignSelfField != null) out.asF = strIdx(node.alignSelfField);
    if (node.position === 'absolute') out.abs = 1;
    if (node.left != null) out.pL = node.left;
    if (node.top != null) out.pT = node.top;
    if (node.right != null) out.pR = node.right;
    if (node.bottom != null) out.pB = node.bottom;
    if (node.zIndex != null && node.zIndex !== 0) out.zi = node.zIndex;
    if (node.opacity != null && node.opacity !== 1) out.op = node.opacity;
    if (node.opacityField != null) out.opF = numIdx(node.opacityField);
    if (node.visibleField != null) out.visF = numIdx(node.visibleField);
    if (node.pressAction != null) out.act = node.pressAction;
    if (node.longPressAction != null) out.lAct = node.longPressAction;
    if (node.pressOpacity != null) out.pOp = node.pressOpacity;
    if (node.pressScale != null) out.pSc = node.pressScale;
    if (node.androidRippleColor != null) out.rip = node.androidRippleColor;

    if (
      node.type === 'column' ||
      node.type === 'row' ||
      node.type === 'box' ||
      node.type === 'gradient'
    ) {
      if (node.backgroundColor != null) out.bg = node.backgroundColor;
      if (node.backgroundColorField != null) out.bgF = strIdx(node.backgroundColorField);
      if (node.borderRadius != null) out.br = node.borderRadius;
      if (node.borderTopLeftRadius != null) out.brTL = node.borderTopLeftRadius;
      if (node.borderTopRightRadius != null) out.brTR = node.borderTopRightRadius;
      if (node.borderBottomRightRadius != null) out.brBR = node.borderBottomRightRadius;
      if (node.borderBottomLeftRadius != null) out.brBL = node.borderBottomLeftRadius;
      if (node.borderCurve === 'continuous') out.bcCurve = 1;
      if (node.borderWidth != null && node.borderWidth > 0) out.bw = node.borderWidth;
      if (node.borderColor != null) out.bc = node.borderColor;
      if (node.borderTopWidth != null) out.btw = node.borderTopWidth;
      if (node.borderTopColor != null) out.btc = node.borderTopColor;
      if (node.borderRightWidth != null) out.brw = node.borderRightWidth;
      if (node.borderRightColor != null) out.brc = node.borderRightColor;
      if (node.borderBottomWidth != null) out.bbw = node.borderBottomWidth;
      if (node.borderBottomColor != null) out.bbc = node.borderBottomColor;
      if (node.borderLeftWidth != null) out.blw = node.borderLeftWidth;
      if (node.borderLeftColor != null) out.blc = node.borderLeftColor;
      if (node.shadowColor != null) out.shC = node.shadowColor;
      if (node.shadowOpacity != null) out.shO = node.shadowOpacity;
      if (node.shadowRadius != null) out.shR = node.shadowRadius;
      else if (node.elevation != null && node.elevation > 0) {
        out.shR = node.elevation * 1.5;
        if (out.shO == null) out.shO = 0.22;
        if (out.shC == null) out.shC = '#000000';
        if (out.shY == null) out.shY = node.elevation * 0.5;
      }
      if (node.shadowOffsetX != null) out.shX = node.shadowOffsetX;
      if (node.shadowOffsetY != null) out.shY = node.shadowOffsetY;
      if (node.overflow === 'hidden') out.ovf = 1;
      const p = node.padding ?? 0;
      const pl = node.paddingLeft ?? node.paddingHorizontal ?? p;
      const pr = node.paddingRight ?? node.paddingHorizontal ?? p;
      const pt = node.paddingTop ?? node.paddingVertical ?? p;
      const pb = node.paddingBottom ?? node.paddingVertical ?? p;
      if (pl > 0) out.pl = pl;
      if (pt > 0) out.pt = pt;
      if (pr > 0) out.pr = pr;
      if (pb > 0) out.pb = pb;
      if (node.gap != null) out.gap = node.gap;
      if (node.aspectRatio != null) out.ar = node.aspectRatio;
      if (node.aspectRatioField != null) out.arF = numIdx(node.aspectRatioField);
      const ai = encodeAlign(node.alignItems);
      if (ai !== undefined) out.ai = ai;
      const jc = encodeJustify(node.justifyContent);
      if (jc !== undefined) out.jc = jc;
      if (node.type === 'gradient') {
        out.gCols = node.colors;
        if (node.colorsField != null) out.gColsF = strIdx(node.colorsField);
        if (node.locations != null) out.gLocs = node.locations;
        if (node.startX != null) out.gSX = node.startX;
        if (node.startY != null) out.gSY = node.startY;
        if (node.endX != null) out.gEX = node.endX;
        if (node.endY != null) out.gEY = node.endY;
      }
      if (node.children != null && node.children.length > 0) {
        out.ch = node.children.map(compileNode);
      }
    } else if (node.type === 'text') {
      if (node.text != null) out.txt = node.text;
      if (node.textField != null) out.txtF = strIdx(node.textField);
      if (node.spans != null && node.spans.length > 0) {
        out.sp = node.spans.map((s) => {
          const ws: WireSpan = {};
          if (s.text != null) ws.txt = s.text;
          if (s.textField != null) ws.txtF = strIdx(s.textField);
          if (s.color != null) ws.col = s.color;
          if (s.colorField != null) ws.colF = strIdx(s.colorField);
          if (s.backgroundColor != null) ws.bg = s.backgroundColor;
          if (s.fontSize != null) ws.fs = s.fontSize;
          const sfw = encodeFontWeight(s.fontWeight);
          if (sfw !== undefined) ws.fw = sfw;
          if (s.fontStyle === 'italic') ws.it = 1;
          const std = encodeTextDecoration(s.textDecorationLine);
          if (std !== undefined) ws.td = std;
          return ws;
        });
      }
      if (node.fontSize != null) out.fs = node.fontSize;
      const fw = encodeFontWeight(node.fontWeight);
      if (fw !== undefined) out.fw = fw;
      if (node.fontFamily != null) out.ff = node.fontFamily;
      if (node.fontStyle === 'italic') out.it = 1;
      if (node.lineHeight != null) out.lh = node.lineHeight;
      if (node.letterSpacing != null) out.ls = node.letterSpacing;
      const ta = encodeTextAlign(node.textAlign);
      if (ta !== undefined) out.ta = ta;
      const td = encodeTextDecoration(node.textDecorationLine);
      if (td !== undefined) out.td = td;
      if (node.color != null) out.col = node.color;
      if (node.colorField != null) out.colF = strIdx(node.colorField);
      if (node.maxLines != null) out.ml = node.maxLines;
      if (node.numericRoll === true) out.nRoll = 1;
      if (node.iosRenderer === 'core-text' && node.maxLines === 1) out.ir = 1;
    } else if (node.type === 'image') {
      if (node.uri != null) out.uri = node.uri;
      if (node.uriField != null) {
        const idx = strIdx(node.uriField)!;
        out.uriF = idx;
        imageFieldSet.add(idx);
        if (node.androidHardwareBitmap === true) {
          hwImageFieldSet.add(idx);
        }
      }
      if (node.aspectRatio != null) out.ar = node.aspectRatio;
      if (node.aspectRatioField != null) out.arF = numIdx(node.aspectRatioField);
      if (node.borderRadius != null) out.br = node.borderRadius;
      if (node.borderTopLeftRadius != null) out.brTL = node.borderTopLeftRadius;
      if (node.borderTopRightRadius != null) out.brTR = node.borderTopRightRadius;
      if (node.borderBottomRightRadius != null) out.brBR = node.borderBottomRightRadius;
      if (node.borderBottomLeftRadius != null) out.brBL = node.borderBottomLeftRadius;
      if (node.borderCurve === 'continuous') out.bcCurve = 1;
      if (node.borderWidth != null && node.borderWidth > 0) out.bw = node.borderWidth;
      if (node.borderColor != null) out.bc = node.borderColor;
      if (node.backgroundColor != null) out.bg = node.backgroundColor;
      if (node.tintColor != null) out.tint = node.tintColor;
      if (node.tintColorField != null) out.tintF = strIdx(node.tintColorField);
      const rm = encodeResizeMode(node.resizeMode);
      if (rm !== undefined) out.rm = rm;
      if (node.androidHardwareBitmap === true) out.ahb = 1;
    } else if (node.type === 'path') {
      if (node.d != null) out.d = node.d;
      if (node.dField != null) out.dF = strIdx(node.dField);
      if (node.viewBoxWidth != null) out.vbW = node.viewBoxWidth;
      if (node.viewBoxHeight != null) out.vbH = node.viewBoxHeight;
      if (node.fill != null) out.fill = node.fill;
      if (node.fillField != null) out.fillF = strIdx(node.fillField);
      if (node.stroke != null) out.stk = node.stroke;
      if (node.strokeField != null) out.stkF = strIdx(node.strokeField);
      if (node.strokeWidth != null) out.stkW = node.strokeWidth;
      if (node.fillRule === 'evenodd') out.fRule = 1;
      if (node.aspectRatio != null) out.ar = node.aspectRatio;
      if (node.aspectRatioField != null) out.arF = numIdx(node.aspectRatioField);
    } else if (node.type === 'draw') {
      out.drawF = strIdx(node.drawField);
      if (node.aspectRatio != null) out.ar = node.aspectRatio;
      if (node.aspectRatioField != null) out.arF = numIdx(node.aspectRatioField);
      if (node.cullOffscreen === false) out.cull = 0;
    } else if (node.type === 'island') {
      out.islId = node.islandId;
      const hyd = encodeHydrate(node.hydrate);
      if (hyd !== undefined) out.hyd = hyd;
      const dAxes = encodeDragAxes(node.dragAxes);
      if (dAxes !== undefined) out.dAxes = dAxes;
      if (node.aspectRatio != null) out.ar = node.aspectRatio;
      if (node.aspectRatioField != null) out.arF = numIdx(node.aspectRatioField);
      if (node.fallback != null) out.fb = compileNode(node.fallback);
    } else if (node.type === 'custom') {
      out.cType = node.customType;
      if (node.propsField != null) out.cPF = strIdx(node.propsField);
      if (node.staticProps != null) out.cSP = node.staticProps;
      if (node.aspectRatio != null) out.ar = node.aspectRatio;
      if (node.aspectRatioField != null) out.arF = numIdx(node.aspectRatioField);
    }
    return out;
  };

  const templateIndexByKey = new Map<string, number>();
  const wireTemplates: Array<{key: string; root: WireNode}> = [];
  const islandsByTemplate = new Map<string, NativeTemplateIslandSpec[]>();
  let hasIslands = false;

  const collectIslands = (templateKey: string, node: NativeTemplateNode, acc: NativeTemplateIslandSpec[]): void => {
    if (node.type === 'island') {
      hasIslands = true;
      acc.push({
        templateKey,
        islandId: node.islandId,
        hydrate: node.hydrate ?? 'immediate',
        dragAxes: node.dragAxes ?? 'none',
        width: node.width,
        height: node.height,
        left: node.left,
        top: node.top,
        aspectRatio: node.aspectRatio,
      });
    }
    if (
      (node.type === 'column' || node.type === 'row' || node.type === 'box' || node.type === 'gradient') &&
      node.children != null
    ) {
      for (let i = 0; i < node.children.length; i++) {
        collectIslands(templateKey, node.children[i]!, acc);
      }
    }
  };

  for (const key of Object.keys(config.templates)) {
    const rootNode = config.templates[key]!;
    templateIndexByKey.set(key, wireTemplates.length);
    wireTemplates.push({key, root: compileNode(rootNode)});
    const specs: NativeTemplateIslandSpec[] = [];
    collectIslands(key, rootNode, specs);
    if (specs.length > 0) {
      islandsByTemplate.set(key, specs);
    }
  }
  const defaultTemplateIndex = templateIndexByKey.get('default') ?? 0;

  const nativeIdFieldIdx = config.getNativeId != null ? strIdx('$nativeId')! : -1;
  const testIdFieldIdx = config.getTestId != null ? strIdx('$testId')! : -1;

  const schemaJson = JSON.stringify({
    v: 1,
    ns: stringFields.length,
    nn: numberFields.length,
    nidF: nativeIdFieldIdx,
    nidP: config.nativeIdPrefix ?? '',
    tidF: testIdFieldIdx,
    imgFs: Array.from(imageFieldSet),
    ...(hwImageFieldSet.size > 0 ? {hwImgFs: Array.from(hwImageFieldSet)} : {}),
    tmpls: wireTemplates,
  });

  return {
    schemaJson,
    templateIndexByKey,
    defaultTemplateIndex,
    stringFields,
    numberFields,
    stringFieldMap,
    numberFieldMap,
    nativeIdFieldIdx,
    testIdFieldIdx,
    hasIslands,
    islandsByTemplate,
  };
}

let scratchUtf8Pool = new Uint8Array(65536);

function ensureScratchUtf8(needed: number): Uint8Array {
  if (needed <= scratchUtf8Pool.length) return scratchUtf8Pool;
  let cap = scratchUtf8Pool.length;
  while (cap < needed) cap *= 2;
  const next = new Uint8Array(cap);
  next.set(scratchUtf8Pool);
  scratchUtf8Pool = next;
  return next;
}

function writeUtf8ToScratch(str: string, pos: number): number {
  const len = str.length;
  // Worst-case UTF-8 expansion for UTF-16 code units is 3 bytes/unit (surrogate pairs are 2 units -> 4 bytes).
  const out = ensureScratchUtf8(pos + len * 3);
  let p = pos;
  for (let i = 0; i < len; i++) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      out[p++] = code;
    } else if (code < 0x800) {
      out[p++] = 0xc0 | (code >> 6);
      out[p++] = 0x80 | (code & 0x3f);
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = str.charCodeAt(++i);
      code = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
      out[p++] = 0xf0 | (code >> 18);
      out[p++] = 0x80 | ((code >> 12) & 0x3f);
      out[p++] = 0x80 | ((code >> 6) & 0x3f);
      out[p++] = 0x80 | (code & 0x3f);
    } else {
      out[p++] = 0xe0 | (code >> 12);
      out[p++] = 0x80 | ((code >> 6) & 0x3f);
      out[p++] = 0x80 | (code & 0x3f);
    }
  }
  return p - pos;
}

/**
 * Packs a contiguous slice `[start, start + count)` of items into a single compact little-endian
 * binary `ArrayBuffer` for zero-JS UI-thread binding. Repeated short strings (image URIs, author
 * names, colors, alignments) are deduplicated in a single UTF-8 scratch pass so native code can
 * cache parsed `ImageRequest` / `Color` / `String` objects by byte offset in O(1).
 */
export function packNativeTemplateChunk<T>(
  items: ReadonlyArray<T>,
  start: number,
  count: number,
  compiled: CompiledNativeTemplate,
  config: NativeTemplateConfig<T>,
): ArrayBuffer {
  const S = compiled.stringFields.length;
  const F = compiled.numberFields.length;
  const tmplAligned = (count + 3) & ~3;
  const numBytes = count * F * 4;
  const strTableBytes = count * S * 8;
  const strPoolOffset = 16 + tmplAligned + numBytes + strTableBytes;

  // Single-pass binary encoding into scratch UTF-8 pool (zero per-string wrapper allocations).
  const tmplIds = new Uint8Array(count);
  const numVals = F > 0 ? new Float32Array(count * F) : null;
  const strTable = S > 0 ? new Int32Array(count * S * 2) : null;
  const dedupOff = new Map<string, number>();
  const dedupLen = new Map<string, number>();
  let poolCursor = 0;

  const getTemplateKey = config.getTemplateKey;
  const extractFields = config.extractFields;
  const getNativeId = config.getNativeId;
  const getTestId = config.getTestId;
  const strFields = compiled.stringFields;
  const numFields = compiled.numberFields;
  const nidIdx = compiled.nativeIdFieldIdx;
  const tidIdx = compiled.testIdFieldIdx;
  const tmplMap = compiled.templateIndexByKey;
  const defTmpl = compiled.defaultTemplateIndex;

  for (let i = 0; i < count; i++) {
    const idx = start + i;
    const item = items[idx];
    if (item === undefined) {
      tmplIds[i] = defTmpl;
      if (numVals != null) {
        const nBase = i * F;
        for (let f = 0; f < F; f++) numVals[nBase + f] = Number.NaN;
      }
      if (strTable != null) {
        const sBase = i * S * 2;
        for (let s = 0; s < S; s++) {
          strTable[sBase + s * 2] = 0;
          strTable[sBase + s * 2 + 1] = -1;
        }
      }
      continue;
    }
    tmplIds[i] =
      getTemplateKey != null ? (tmplMap.get(getTemplateKey(item, idx)) ?? defTmpl) : defTmpl;
    const fields = extractFields(item, idx);

    if (numVals != null) {
      const nBase = i * F;
      for (let f = 0; f < F; f++) {
        const raw = fields[numFields[f]!];
        if (typeof raw === 'number') {
          numVals[nBase + f] = raw;
        } else if (typeof raw === 'boolean') {
          numVals[nBase + f] = raw ? 1 : 0;
        } else {
          numVals[nBase + f] = Number.NaN;
        }
      }
    }

    if (strTable != null) {
      const sBase = i * S * 2;
      for (let s = 0; s < S; s++) {
        let raw: NativeTemplateFieldValue;
        if (s === nidIdx) {
          raw = getNativeId!(item, idx);
        } else if (s === tidIdx) {
          raw = getTestId!(item, idx);
        } else {
          raw = fields[strFields[s]!];
        }
        if (raw == null) {
          strTable[sBase + s * 2] = 0;
          strTable[sBase + s * 2 + 1] = -1;
        } else {
          const str = typeof raw === 'string' ? raw : String(raw);
          if (str.length === 0) {
            strTable[sBase + s * 2] = 0;
            strTable[sBase + s * 2 + 1] = 0;
          } else if (str.length <= 160) {
            const existingOff = dedupOff.get(str);
            if (existingOff !== undefined) {
              strTable[sBase + s * 2] = existingOff;
              strTable[sBase + s * 2 + 1] = dedupLen.get(str)!;
            } else {
              const off = poolCursor;
              const byteLen = writeUtf8ToScratch(str, off);
              poolCursor = off + byteLen;
              dedupOff.set(str, off);
              dedupLen.set(str, byteLen);
              strTable[sBase + s * 2] = off;
              strTable[sBase + s * 2 + 1] = byteLen;
            }
          } else {
            const off = poolCursor;
            const byteLen = writeUtf8ToScratch(str, off);
            poolCursor = off + byteLen;
            strTable[sBase + s * 2] = off;
            strTable[sBase + s * 2 + 1] = byteLen;
          }
        }
      }
    }
  }

  const totalBytes = strPoolOffset + ((poolCursor + 3) & ~3);
  const buffer = NitroModules.createNativeArrayBuffer(totalBytes);
  const view = new DataView(buffer);
  view.setInt32(0, count, true);
  view.setInt32(4, S, true);
  view.setInt32(8, F, true);
  view.setInt32(12, strPoolOffset, true);

  const u8 = new Uint8Array(buffer);
  u8.set(tmplIds, 16);

  if (numVals != null) {
    const f32 = new Float32Array(buffer, 16 + tmplAligned, count * F);
    f32.set(numVals);
  }

  if (strTable != null) {
    const i32 = new Int32Array(buffer, 16 + tmplAligned + numBytes, count * S * 2);
    i32.set(strTable);
  }

  if (poolCursor > 0) {
    u8.set(scratchUtf8Pool.subarray(0, poolCursor), strPoolOffset);
  }

  // Keep long-lived scratch pool bounded to 256 KiB after unusually huge chunks.
  if (scratchUtf8Pool.length > 262144) {
    scratchUtf8Pool = new Uint8Array(65536);
  }

  return buffer;
}

/** Magic header for compact binary live field patches (`'NLPT'` little-endian). */
export const NATIVE_TEMPLATE_PATCH_MAGIC = 0x54504c4e;

/**
 * Encodes one or more per-item partial field patches into a tiny little-endian binary `ArrayBuffer`
 * so native UI thread updates affected cells in-place (`< 0.1 ms`, 0 chunk repacks, 0 React renders).
 *
 * Binary layout:
 * - Header (16 bytes): `[u32 magic('NLPT'), u32 patchCount, u32 flags(bit0=preserveLayout), u32 strPoolOffset]`
 * - For each patch:
 *   - `[i32 itemIndex, u16 numStrPatches, u16 numNumPatches]` (8 bytes)
 *   - `numStrPatches * [u16 fieldIdx, u16 0, i32 strPoolRelOff, i32 strPoolByteLen]` (12 bytes each)
 *   - `numNumPatches * [u16 fieldIdx, u16 0, f32 value]` (8 bytes each)
 * - Followed by UTF-8 string pool at `strPoolOffset`.
 */
export function packNativeTemplatePatches(
  patches: ReadonlyArray<NativeTemplateFieldPatch>,
  compiled: CompiledNativeTemplate,
): {buffer: ArrayBuffer; patchCount: number; preserveLayout: boolean} | null {
  if (patches.length === 0) return null;

  const strMap = compiled.stringFieldMap;
  const numMap = compiled.numberFieldMap;
  let preserveLayout = true;

  type EncodedPatch = {
    index: number;
    strEntries: Array<{fieldIdx: number; off: number; len: number}>;
    numEntries: Array<{fieldIdx: number; val: number}>;
  };
  const encoded: EncodedPatch[] = [];
  let recordsBytes = 0;
  let poolCursor = 0;

  for (let i = 0; i < patches.length; i++) {
    const p = patches[i];
    if (p == null || !Number.isInteger(p.index) || p.index < 0 || p.fields == null) continue;
    if (p.layout === 'invalidate') preserveLayout = false;

    const strEntries: Array<{fieldIdx: number; off: number; len: number}> = [];
    const numEntries: Array<{fieldIdx: number; val: number}> = [];

    const keys = Object.keys(p.fields);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k]!;
      const raw = p.fields[key];
      const sIdx = strMap.get(key);
      if (sIdx !== undefined) {
        if (raw == null) {
          strEntries.push({fieldIdx: sIdx, off: 0, len: 0});
        } else {
          const str = typeof raw === 'string' ? raw : String(raw);
          if (str.length === 0) {
            strEntries.push({fieldIdx: sIdx, off: 0, len: 0});
          } else {
            const off = poolCursor;
            const byteLen = writeUtf8ToScratch(str, off);
            poolCursor = off + byteLen;
            strEntries.push({fieldIdx: sIdx, off, len: byteLen});
          }
        }
      }
      const nIdx = numMap.get(key);
      if (nIdx !== undefined) {
        const val =
          typeof raw === 'number'
            ? raw
            : typeof raw === 'boolean'
              ? raw
                ? 1
                : 0
              : Number.NaN;
        numEntries.push({fieldIdx: nIdx, val});
      }
    }

    if (strEntries.length === 0 && numEntries.length === 0) continue;
    encoded.push({index: p.index, strEntries, numEntries});
    recordsBytes += 8 + strEntries.length * 12 + numEntries.length * 8;
  }

  if (encoded.length === 0) return null;

  const strPoolOffset = 16 + recordsBytes;
  const totalBytes = strPoolOffset + ((poolCursor + 3) & ~3);
  const buffer = NitroModules.createNativeArrayBuffer(totalBytes);
  const view = new DataView(buffer);
  view.setUint32(0, NATIVE_TEMPLATE_PATCH_MAGIC, true);
  view.setUint32(4, encoded.length, true);
  view.setUint32(8, preserveLayout ? 1 : 0, true);
  view.setUint32(12, strPoolOffset, true);

  let pos = 16;
  for (let i = 0; i < encoded.length; i++) {
    const ep = encoded[i]!;
    view.setInt32(pos, ep.index, true);
    view.setUint16(pos + 4, ep.strEntries.length, true);
    view.setUint16(pos + 6, ep.numEntries.length, true);
    pos += 8;
    for (let j = 0; j < ep.strEntries.length; j++) {
      const se = ep.strEntries[j]!;
      view.setUint16(pos, se.fieldIdx, true);
      view.setUint16(pos + 2, 0, true);
      view.setInt32(pos + 4, se.off, true);
      view.setInt32(pos + 8, se.len, true);
      pos += 12;
    }
    for (let j = 0; j < ep.numEntries.length; j++) {
      const ne = ep.numEntries[j]!;
      view.setUint16(pos, ne.fieldIdx, true);
      view.setUint16(pos + 2, 0, true);
      view.setFloat32(pos + 4, ne.val, true);
      pos += 8;
    }
  }

  if (poolCursor > 0) {
    const u8 = new Uint8Array(buffer);
    u8.set(scratchUtf8Pool.subarray(0, poolCursor), strPoolOffset);
  }

  return {buffer, patchCount: encoded.length, preserveLayout};
}
