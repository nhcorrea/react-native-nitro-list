/**
 * `@nhcorrea/react-native-nitro-list/babel`
 *
 * Opt-in, zero-dependency Babel AST compiler plugin for NitroList v3.1.
 *
 * Lowers declarative `<View>` / `<Text>` / `<Image>` / `<Pressable>` / `<TouchableOpacity>`,
 * `<NitroList.*>` primitives (directly on `NitroList` or via `@nhcorrea/react-native-nitro-list/template`), `<LinearGradient>`,
 * nested `<Text>` spans, SVG `<NitroList.Path>`, programmatic `<NitroList.Draw>`, and hybrid
 * `<NitroList.Island>` cutouts inside `<NitroList />` into a zero-JS `nativeTemplate` prop at build
 * time while keeping `renderItem` intact as an automatic runtime fallback.
 *
 * Strict automatic bailout with actionable `explain` hints (`buildBailoutHint`): any unsupported
 * hook, spread prop, ref, or dynamic non-declarative child bails out cleanly with zero behavioral
 * divergence.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import {buildBailoutHint} from './explain';

export {buildBailoutHint} from './explain';

export interface NitroListBabelCompileReport {
  filename?: string;
  compiled: boolean;
  reason?: string;
  /** Actionable human-readable suggestion when `compiled === false`. */
  hint?: string;
  templateKeys?: string[];
  fieldCount?: number;
  islandIds?: string[];
}

export interface NitroListBabelPluginOptions {
  /** Enable or disable template lowering (default: `true`). */
  enabled?: boolean;
  /** Log compilation and bailout diagnostics during bundling (default: `false`). */
  debug?: boolean;
  /**
   * Opt-in: automatically wrap unsupported child components with explicit static `height`
   * as `<NitroList.Island hydrate="onSettle">` instead of bailing out the entire row (default: `false`).
   */
  autoIslands?: boolean;
  /** Package specifiers recognized as NitroList exports (default: `['@nhcorrea/react-native-nitro-list']`). */
  importSources?: string[];
  /** Package specifiers recognized as `NitroListTemplate` / `NitroList*` template primitive exports. */
  templateImportSources?: string[];
  /** Optional hook invoked for every analyzed `<NitroList />` element. */
  onReport?: (report: NitroListBabelCompileReport) => void;
}

interface BabelNode {
  type: string;
  [key: string]: any;
}

interface BabelScope {
  getBinding(name: string):
    | {
        path: BabelPath;
        constant: boolean;
        scope: BabelScope;
      }
    | undefined;
  hasOwnBinding?(name: string): boolean;
  parent: BabelScope | null;
  block: BabelNode;
  generateUidIdentifier(name: string): BabelNode;
}

interface BabelPath {
  node: BabelNode;
  parent: BabelNode;
  parentPath: BabelPath | null;
  scope: BabelScope;
  isIdentifier?: () => boolean;
  findParent?: (predicate: (p: BabelPath) => boolean) => BabelPath | null;
}

interface BabelPluginApi {
  types: Record<string, (...args: any[]) => any>;
}

interface BabelPassState {
  file?: {opts?: {filename?: string}};
  opts?: NitroListBabelPluginOptions;
}

type PrimitiveTag =
  | 'View'
  | 'Text'
  | 'Image'
  | 'Pressable'
  | 'TouchableOpacity'
  | 'Gradient'
  | 'Path'
  | 'Draw'
  | 'Island';

interface DynamicField {
  key: string;
  expr: BabelNode;
}

interface PressEntry {
  action: string;
  body: BabelNode;
}

interface IslandEntry {
  islandId: string;
  jsxNode: BabelNode;
}

type StaticTokenValue = string | number | boolean | StaticTokenMap;
interface StaticTokenMap {
  [key: string]: StaticTokenValue;
}

interface LoweringContext {
  t: Record<string, (...args: any[]) => any>;
  rnPrimitives: Map<string, PrimitiveTag>;
  nitroNamespaceNames: Set<string>;
  styleSheets: Map<string, Map<string, BabelNode>>;
  staticTokens: Map<string, StaticTokenValue>;
  autoIslands: boolean;
  itemVar: string | null;
  indexVar: string | null;
  infoVar: string | null;
  dataIdentName: string | null;
  itemAliasVar: string;
  indexAliasVar: string;
  fields: DynamicField[];
  pressEntries: PressEntry[];
  longPressEntries: PressEntry[];
  pressInEntries: PressEntry[];
  pressOutEntries: PressEntry[];
  islandEntries: IslandEntry[];
  nativeIdExpr: BabelNode | null;
  nativeIdPrefix: string | null;
  testIdExpr: BabelNode | null;
  nextFieldId: number;
  nextPressId: number;
  nextLongPressId: number;
  nextAutoIslandId: number;
}

const DEFAULT_IMPORT_SOURCES = ['@nhcorrea/react-native-nitro-list'];
const DEFAULT_TEMPLATE_IMPORT_SOURCES = ['@nhcorrea/react-native-nitro-list/template'];
const GRADIENT_IMPORT_SOURCES = new Set([
  'expo-linear-gradient',
  'react-native-linear-gradient',
]);

const SUPPORTED_ALIGNS = new Set(['flex-start', 'center', 'flex-end', 'stretch']);
const SUPPORTED_JUSTIFIES = new Set([
  'flex-start',
  'center',
  'flex-end',
  'space-between',
  'space-around',
  'space-evenly',
]);
const SUPPORTED_RESIZE_MODES = new Set(['cover', 'contain', 'stretch']);
const SUPPORTED_TEXT_ALIGNS = new Set(['auto', 'left', 'center', 'right', 'justify']);
const SUPPORTED_TEXT_DECORATIONS = new Set([
  'none',
  'underline',
  'line-through',
  'underline line-through',
]);
const SUPPORTED_HYDRATES = new Set(['immediate', 'onSettle', 'onPress']);
const SUPPORTED_DRAG_AXES = new Set(['none', 'horizontal', 'vertical', 'both']);

const COMMON_LAYOUT_STYLE_KEYS = [
  'width',
  'height',
  'minWidth',
  'maxWidth',
  'minHeight',
  'maxHeight',
  'aspectRatio',
  'flex',
  'flexShrink',
  'alignSelf',
  'marginTop',
  'marginBottom',
  'marginLeft',
  'marginRight',
  'position',
  'left',
  'top',
  'right',
  'bottom',
  'zIndex',
  'opacity',
];

const BOX_STYLE_KEYS = new Set([
  ...COMMON_LAYOUT_STYLE_KEYS,
  'flexDirection',
  'justifyContent',
  'alignItems',
  'backgroundColor',
  'borderRadius',
  'borderTopLeftRadius',
  'borderTopRightRadius',
  'borderBottomRightRadius',
  'borderBottomLeftRadius',
  'borderCurve',
  'borderWidth',
  'borderColor',
  'borderTopWidth',
  'borderTopColor',
  'borderRightWidth',
  'borderRightColor',
  'borderBottomWidth',
  'borderBottomColor',
  'borderLeftWidth',
  'borderLeftColor',
  'shadowColor',
  'shadowOpacity',
  'shadowRadius',
  'shadowOffset',
  'elevation',
  'overflow',
  'padding',
  'paddingHorizontal',
  'paddingVertical',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'gap',
]);

const TEXT_STYLE_KEYS = new Set([
  ...COMMON_LAYOUT_STYLE_KEYS,
  'fontSize',
  'fontWeight',
  'fontFamily',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'textAlign',
  'textDecorationLine',
  'color',
  'backgroundColor',
]);

const IMAGE_STYLE_KEYS = new Set([
  ...COMMON_LAYOUT_STYLE_KEYS,
  'borderRadius',
  'borderTopLeftRadius',
  'borderTopRightRadius',
  'borderBottomRightRadius',
  'borderBottomLeftRadius',
  'borderCurve',
  'borderWidth',
  'borderColor',
  'backgroundColor',
  'tintColor',
  'resizeMode',
]);

const DYNAMIC_STYLE_KEYS_BY_KIND: Record<'box' | 'text' | 'image', Set<string>> = {
  box: new Set(['backgroundColor', 'alignSelf', 'opacity', 'aspectRatio']),
  text: new Set(['color', 'opacity']),
  image: new Set(['aspectRatio', 'tintColor', 'opacity']),
};

const BOX_ALLOWED_PROPS = new Set(['style', 'nativeID', 'testID', 'collapsable', 'key']);
const PRESSABLE_ALLOWED_PROPS = new Set([
  'style',
  'nativeID',
  'testID',
  'collapsable',
  'key',
  'onPress',
  'onLongPress',
  'onPressIn',
  'onPressOut',
  'pressOpacity',
  'activeOpacity',
  'pressScale',
  'androidRippleColor',
]);
const TEXT_ALLOWED_PROPS = new Set([
  'style',
  'numberOfLines',
  'numericRoll',
  'nativeID',
  'testID',
  'key',
]);
const IMAGE_ALLOWED_PROPS = new Set([
  'style',
  'source',
  'resizeMode',
  'fadeDuration',
  'androidHardwareBitmap',
  'nativeID',
  'testID',
  'key',
]);
const GRADIENT_ALLOWED_PROPS = new Set([
  'style',
  'colors',
  'locations',
  'start',
  'end',
  'nativeID',
  'testID',
  'key',
]);
const PATH_ALLOWED_PROPS = new Set([
  'style',
  'd',
  'viewBoxWidth',
  'viewBoxHeight',
  'fill',
  'stroke',
  'strokeWidth',
  'fillRule',
  'key',
]);
const DRAW_ALLOWED_PROPS = new Set(['style', 'ops', 'cullOffscreen', 'key']);
const ISLAND_ALLOWED_PROPS = new Set(['style', 'id', 'hydrate', 'dragAxes', 'fallback', 'key']);

class BailoutError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

function bail(reason: string): never {
  throw new BailoutError(reason);
}

function unwrapTS(node: BabelNode | null | undefined): BabelNode | null {
  let cur = node ?? null;
  while (
    cur &&
    (cur.type === 'TSAsExpression' ||
      cur.type === 'TSTypeAssertion' ||
      cur.type === 'TSSatisfiesExpression' ||
      cur.type === 'TSNonNullExpression' ||
      cur.type === 'ParenthesizedExpression')
  ) {
    cur = cur.expression;
  }
  return cur;
}

function getPropertyKeyName(prop: BabelNode): string | null {
  if (prop.computed) return null;
  if (prop.key?.type === 'Identifier') return prop.key.name;
  if (prop.key?.type === 'StringLiteral') return prop.key.value;
  return null;
}

function resolveStaticTokenValue(
  raw: BabelNode | null | undefined,
  tokens?: Map<string, StaticTokenValue>,
): StaticTokenValue | undefined {
  if (!tokens || tokens.size === 0) return undefined;
  const node = unwrapTS(raw);
  if (!node) return undefined;
  if (node.type === 'Identifier') {
    return tokens.get(node.name);
  }
  if (node.type === 'MemberExpression' && !node.computed && node.property?.type === 'Identifier') {
    const parent = resolveStaticTokenValue(node.object, tokens);
    if (parent && typeof parent === 'object') {
      return (parent as StaticTokenMap)[node.property.name];
    }
  }
  return undefined;
}

function evalStaticNumber(
  raw: BabelNode | null | undefined,
  tokens?: Map<string, StaticTokenValue>,
): number | null {
  const node = unwrapTS(raw);
  if (!node) return null;
  if (node.type === 'NumericLiteral') return node.value;
  const tok = resolveStaticTokenValue(node, tokens);
  if (typeof tok === 'number' && Number.isFinite(tok)) return tok;
  if (
    node.type === 'UnaryExpression' &&
    (node.operator === '-' || node.operator === '+')
  ) {
    const inner = evalStaticNumber(node.argument, tokens);
    if (inner != null) return node.operator === '-' ? -inner : inner;
  }
  if (
    node.type === 'BinaryExpression' &&
    (node.operator === '/' || node.operator === '*' || node.operator === '+' || node.operator === '-')
  ) {
    const l = evalStaticNumber(node.left, tokens);
    const r = evalStaticNumber(node.right, tokens);
    if (l == null || r == null) return null;
    if (node.operator === '/' && r !== 0) return l / r;
    if (node.operator === '*') return l * r;
    if (node.operator === '+') return l + r;
    if (node.operator === '-') return l - r;
  }
  return null;
}

function evalStaticString(
  raw: BabelNode | null | undefined,
  tokens?: Map<string, StaticTokenValue>,
): string | null {
  const node = unwrapTS(raw);
  if (!node) return null;
  if (node.type === 'StringLiteral') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0].value.cooked ?? node.quasis[0].value.raw;
  }
  const tok = resolveStaticTokenValue(node, tokens);
  if (typeof tok === 'string') return tok;
  return null;
}

function evalStaticTokenExpr(
  raw: BabelNode | null | undefined,
  tokens: Map<string, StaticTokenValue>,
): StaticTokenValue | undefined {
  const node = unwrapTS(raw);
  if (!node) return undefined;
  if (node.type === 'StringLiteral') return node.value;
  if (node.type === 'NumericLiteral') return node.value;
  if (node.type === 'BooleanLiteral') return node.value;
  if (node.type === 'UnaryExpression' && (node.operator === '-' || node.operator === '+')) {
    const n = evalStaticNumber(node, tokens);
    return n ?? undefined;
  }
  if (node.type === 'ObjectExpression') {
    const map: StaticTokenMap = {};
    for (const prop of node.properties ?? []) {
      if (prop.type !== 'ObjectProperty') return undefined;
      const k = getPropertyKeyName(prop);
      if (!k) return undefined;
      const v = evalStaticTokenExpr(prop.value, tokens);
      if (v === undefined) return undefined;
      map[k] = v;
    }
    return map;
  }
  return undefined;
}

function normalizeFontWeight(
  raw: BabelNode,
  tokens?: Map<string, StaticTokenValue>,
): string | null {
  const str = evalStaticString(raw, tokens);
  if (str != null) {
    if (str === 'normal' || str === '400') return 'normal';
    if (
      str === '100' ||
      str === '200' ||
      str === '300' ||
      str === '500' ||
      str === '600' ||
      str === '700' ||
      str === '800' ||
      str === '900' ||
      str === 'bold'
    ) {
      return str;
    }
    return null;
  }
  const num = evalStaticNumber(raw, tokens);
  if (num === 400) return 'normal';
  if (
    num === 100 ||
    num === 200 ||
    num === 300 ||
    num === 500 ||
    num === 600 ||
    num === 700 ||
    num === 800 ||
    num === 900
  ) {
    return String(num);
  }
  return null;
}

function cloneAst(node: BabelNode): BabelNode {
  if (node === null || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((x) => cloneAst(x)) as unknown as BabelNode;
  const out: Record<string, any> = {};
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra' || key === 'tokens') {
      continue;
    }
    const v = node[key];
    out[key] = v && typeof v === 'object' ? cloneAst(v) : v;
  }
  return out as BabelNode;
}

function rewriteItemAndIndex(
  rawNode: BabelNode,
  ctx: LoweringContext,
  overrideItemExpr?: BabelNode,
): BabelNode {
  const t = ctx.t;
  function visit(node: BabelNode): BabelNode {
    if (!node || typeof node !== 'object') return node;
    if (
      node.type === 'ThisExpression' ||
      node.type === 'Super' ||
      node.type === 'AwaitExpression' ||
      node.type === 'YieldExpression'
    ) {
      bail(`unsupported-expression:${node.type}`);
    }
    if (
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression' ||
      node.type === 'ClassExpression'
    ) {
      bail(`unsupported-nested-function:${node.type}`);
    }
    if (node.type === 'Identifier' && node.name === 'arguments') {
      bail('unsupported-expression:arguments');
    }
    if (node.type === 'CallExpression') {
      const calleeName =
        node.callee?.type === 'Identifier'
          ? node.callee.name
          : node.callee?.type === 'MemberExpression' &&
              !node.callee.computed &&
              node.callee.property?.type === 'Identifier'
            ? node.callee.property.name
            : null;
      if (calleeName && /^use[A-Z]/.test(calleeName)) {
        bail(`hook-call:${calleeName}`);
      }
    }

    if (
      ctx.infoVar &&
      node.type === 'MemberExpression' &&
      !node.computed &&
      node.object?.type === 'Identifier' &&
      node.object.name === ctx.infoVar &&
      node.property?.type === 'Identifier'
    ) {
      if (node.property.name === 'item') {
        return overrideItemExpr ? cloneAst(overrideItemExpr) : t.identifier(ctx.itemAliasVar);
      }
      if (node.property.name === 'index') {
        return t.identifier(ctx.indexAliasVar);
      }
      bail(`unsupported-info-property:${node.property.name}`);
    }

    if (node.type === 'Identifier') {
      if (ctx.itemVar && node.name === ctx.itemVar) {
        return overrideItemExpr ? cloneAst(overrideItemExpr) : t.identifier(ctx.itemAliasVar);
      }
      if (ctx.indexVar && node.name === ctx.indexVar) {
        return t.identifier(ctx.indexAliasVar);
      }
      if (ctx.infoVar && node.name === ctx.infoVar) {
        bail('unsupported-bare-info-ref');
      }
      return t.identifier(node.name);
    }

    if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
      const nextObj = visit(node.object);
      const nextProp = node.computed ? visit(node.property) : cloneAst(node.property);
      const copy = cloneAst(node);
      copy.object = nextObj;
      copy.property = nextProp;
      return copy;
    }

    if (node.type === 'ObjectProperty') {
      const copy = cloneAst(node);
      copy.key = node.computed ? visit(node.key) : cloneAst(node.key);
      copy.value = visit(node.value);
      copy.shorthand = false;
      return copy;
    }

    const copy: Record<string, any> = {};
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra' || key === 'tokens') {
        continue;
      }
      const val = node[key];
      if (Array.isArray(val)) {
        copy[key] = val.map((child) => (child && typeof child === 'object' ? visit(child) : child));
      } else if (val && typeof val === 'object' && typeof val.type === 'string') {
        copy[key] = visit(val);
      } else {
        copy[key] = val;
      }
    }
    return copy as BabelNode;
  }

  return visit(rawNode);
}

/** Rewrites item/index references inside arbitrary JSX subtree (e.g., `<NitroList.Island>` children). */
function rewriteJsxSubtree(rawNode: BabelNode, ctx: LoweringContext): BabelNode {
  const t = ctx.t;
  function visit(node: BabelNode): BabelNode {
    if (!node || typeof node !== 'object') return node;
    if (
      ctx.infoVar &&
      node.type === 'MemberExpression' &&
      !node.computed &&
      node.object?.type === 'Identifier' &&
      node.object.name === ctx.infoVar &&
      node.property?.type === 'Identifier'
    ) {
      if (node.property.name === 'item') return t.identifier(ctx.itemAliasVar);
      if (node.property.name === 'index') return t.identifier(ctx.indexAliasVar);
    }
    if (node.type === 'Identifier') {
      if (ctx.itemVar && node.name === ctx.itemVar) return t.identifier(ctx.itemAliasVar);
      if (ctx.indexVar && node.name === ctx.indexVar) return t.identifier(ctx.indexAliasVar);
      return t.identifier(node.name);
    }
    if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
      const copy = cloneAst(node);
      copy.object = visit(node.object);
      copy.property = node.computed ? visit(node.property) : cloneAst(node.property);
      return copy;
    }
    if (node.type === 'JSXAttribute') {
      const copy = cloneAst(node);
      copy.name = cloneAst(node.name);
      copy.value = node.value ? visit(node.value) : null;
      return copy;
    }
    if (node.type === 'JSXOpeningElement' || node.type === 'JSXClosingElement') {
      const copy = cloneAst(node);
      copy.name = cloneAst(node.name);
      if (Array.isArray(node.attributes)) {
        copy.attributes = node.attributes.map((a: BabelNode) => visit(a));
      }
      return copy;
    }
    if (node.type === 'ObjectProperty') {
      const copy = cloneAst(node);
      copy.key = node.computed ? visit(node.key) : cloneAst(node.key);
      copy.value = visit(node.value);
      copy.shorthand = false;
      return copy;
    }
    const copy: Record<string, any> = {};
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra' || key === 'tokens') {
        continue;
      }
      const val = node[key];
      if (Array.isArray(val)) {
        copy[key] = val.map((child) => (child && typeof child === 'object' ? visit(child) : child));
      } else if (val && typeof val === 'object' && typeof val.type === 'string') {
        copy[key] = visit(val);
      } else {
        copy[key] = val;
      }
    }
    return copy as BabelNode;
  }
  return visit(rawNode);
}

function exprReferencesIdent(node: BabelNode | null | undefined, name: string): boolean {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'Identifier') return node.name === name;
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    if (exprReferencesIdent(node.object, name)) return true;
    return node.computed ? exprReferencesIdent(node.property, name) : false;
  }
  if (node.type === 'ObjectProperty') {
    if (node.computed && exprReferencesIdent(node.key, name)) return true;
    return exprReferencesIdent(node.value, name);
  }
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra' || key === 'tokens') {
      continue;
    }
    const v = node[key];
    if (Array.isArray(v)) {
      for (const c of v) {
        if (exprReferencesIdent(c, name)) return true;
      }
    } else if (v && typeof v === 'object' && typeof v.type === 'string') {
      if (exprReferencesIdent(v, name)) return true;
    }
  }
  return false;
}

function collectReferencedIdents(node: BabelNode | null | undefined, out: Set<string>): void {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'Identifier') {
    out.add(node.name);
    return;
  }
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    collectReferencedIdents(node.object, out);
    if (node.computed) collectReferencedIdents(node.property, out);
    return;
  }
  if (node.type === 'ObjectProperty') {
    if (node.computed) collectReferencedIdents(node.key, out);
    collectReferencedIdents(node.value, out);
    return;
  }
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra' || key === 'tokens') {
      continue;
    }
    const v = node[key];
    if (Array.isArray(v)) {
      for (const c of v) collectReferencedIdents(c, out);
    } else if (v && typeof v === 'object' && typeof v.type === 'string') {
      collectReferencedIdents(v, out);
    }
  }
}

function registerField(ctx: LoweringContext, expr: BabelNode): string {
  const key = `f${ctx.nextFieldId++}`;
  ctx.fields.push({key, expr: rewriteItemAndIndex(expr, ctx)});
  return key;
}

function hasNoCompilePragma(node: BabelNode | null | undefined): boolean {
  if (!node) return false;
  const comments: Array<{value?: string}> = [
    ...(node.leadingComments ?? []),
    ...(node.trailingComments ?? []),
  ];
  return comments.some((c) => typeof c.value === 'string' && c.value.includes('@nitro-list-no-compile'));
}

function extractJsxAttr(attrs: BabelNode[], name: string): BabelNode | null {
  for (const attr of attrs) {
    if (attr.type === 'JSXAttribute' && attr.name?.type === 'JSXIdentifier' && attr.name.name === name) {
      return attr;
    }
  }
  return null;
}

function resolveStyleEntryToMap(
  rawNode: BabelNode | null | undefined,
  ctx: LoweringContext,
): Map<string, BabelNode> {
  const node = unwrapTS(rawNode);
  if (!node || node.type === 'NullLiteral' || (node.type === 'BooleanLiteral' && !node.value)) {
    return new Map();
  }
  if (node.type === 'Identifier' && node.name === 'undefined') {
    return new Map();
  }
  if (node.type === 'ObjectExpression') {
    const map = new Map<string, BabelNode>();
    for (const prop of node.properties) {
      if (prop.type !== 'ObjectProperty') {
        bail(`unsupported-style-object-entry:${prop.type}`);
      }
      const key = getPropertyKeyName(prop);
      if (!key) bail('unsupported-computed-style-key');
      map.set(key, prop.value);
    }
    return map;
  }
  if (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.object?.type === 'Identifier' &&
    node.property?.type === 'Identifier'
  ) {
    const sheet = ctx.styleSheets.get(node.object.name);
    if (!sheet) bail(`unresolved-stylesheet:${node.object.name}`);
    const styleObj = sheet.get(node.property.name);
    if (!styleObj) bail(`unresolved-style-key:${node.object.name}.${node.property.name}`);
    return resolveStyleEntryToMap(styleObj, ctx);
  }
  if (node.type === 'ArrayExpression') {
    const merged = new Map<string, BabelNode>();
    for (const el of node.elements) {
      if (!el) continue;
      if (el.type === 'SpreadElement') bail('unsupported-style-spread');
      const sub = resolveStyleEntryToMap(el, ctx);
      for (const [k, v] of sub.entries()) {
        merged.set(k, v);
      }
    }
    return merged;
  }
  if (node.type === 'ConditionalExpression') {
    const cons = resolveStyleEntryToMap(node.consequent, ctx);
    const alt = resolveStyleEntryToMap(node.alternate, ctx);
    const merged = new Map<string, BabelNode>();
    const allKeys = new Set<string>([...cons.keys(), ...alt.keys()]);
    const t = ctx.t;
    for (const key of allKeys) {
      const a = cons.get(key);
      const b = alt.get(key);
      if (a && b) {
        const sa = evalStaticString(a, ctx.staticTokens);
        const sb = evalStaticString(b, ctx.staticTokens);
        const na = evalStaticNumber(a, ctx.staticTokens);
        const nb = evalStaticNumber(b, ctx.staticTokens);
        if ((sa != null && sa === sb) || (na != null && na === nb)) {
          merged.set(key, a);
        } else {
          merged.set(key, t.conditionalExpression(cloneAst(node.test), cloneAst(a), cloneAst(b)));
        }
      } else {
        const present = a ?? b!;
        const fallback = t.nullLiteral();
        merged.set(
          key,
          a
            ? t.conditionalExpression(cloneAst(node.test), cloneAst(present), fallback)
            : t.conditionalExpression(cloneAst(node.test), fallback, cloneAst(present)),
        );
      }
    }
    return merged;
  }
  if (node.type === 'LogicalExpression' && node.operator === '&&') {
    const rhs = resolveStyleEntryToMap(node.right, ctx);
    const merged = new Map<string, BabelNode>();
    const t = ctx.t;
    for (const [k, v] of rhs.entries()) {
      merged.set(k, t.conditionalExpression(cloneAst(node.left), cloneAst(v), t.nullLiteral()));
    }
    return merged;
  }
  bail(`unsupported-style-expression:${node.type}`);
}

function applyStylesToTemplateNode(
  kind: 'box' | 'text' | 'image',
  styleMap: Map<string, BabelNode>,
  out: Record<string, any>,
  ctx: LoweringContext,
  preserveType = false,
): void {
  const allowlist =
    kind === 'box' ? BOX_STYLE_KEYS : kind === 'text' ? TEXT_STYLE_KEYS : IMAGE_STYLE_KEYS;
  const dynamicAllowed = DYNAMIC_STYLE_KEYS_BY_KIND[kind];
  const toks = ctx.staticTokens;

  for (const [key, rawVal] of styleMap.entries()) {
    if (!allowlist.has(key)) {
      bail(`unsupported-style:${key}`);
    }
    const val = unwrapTS(rawVal)!;

    if (key === 'flexDirection') {
      const dir = evalStaticString(val, toks);
      if (!preserveType) {
        if (dir === 'row') out.type = 'row';
        else if (dir === 'column') out.type = 'column';
        else bail(`unsupported-flex-direction:${dir ?? val.type}`);
      }
      continue;
    }

    if (key === 'justifyContent') {
      const jc = evalStaticString(val, toks);
      if (!jc || !SUPPORTED_JUSTIFIES.has(jc)) bail(`unsupported-justify-content:${jc ?? val.type}`);
      out.justifyContent = jc;
      continue;
    }

    if (key === 'position') {
      const pos = evalStaticString(val, toks);
      if (pos === 'absolute' || pos === 'relative') {
        if (pos === 'absolute') out.position = 'absolute';
      } else {
        bail(`unsupported-style:position`);
      }
      continue;
    }

    if (key === 'overflow') {
      const ov = evalStaticString(val, toks);
      if (ov === 'hidden' || ov === 'visible') {
        if (ov === 'hidden') out.overflow = 'hidden';
      } else {
        bail(`unsupported-style:overflow`);
      }
      continue;
    }

    if (key === 'borderCurve') {
      const bc = evalStaticString(val, toks);
      if (bc === 'continuous' || bc === 'circular') {
        out.borderCurve = bc;
      } else {
        bail('unsupported-style:borderCurve');
      }
      continue;
    }

    if (key === 'maxWidth') {
      const str = evalStaticString(val, toks);
      if (str != null && str.endsWith('%')) {
        const pct = Number(str.slice(0, -1));
        if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
          out.maxWidthPercent = pct / 100;
          continue;
        }
      }
      const num = evalStaticNumber(val, toks);
      if (num != null && num >= 0) {
        out.maxWidth = num;
        continue;
      }
      bail('unsupported-style:maxWidth');
    }

    if (key === 'fontWeight') {
      const fw = normalizeFontWeight(val, toks);
      if (!fw) bail('unsupported-style:fontWeight');
      out.fontWeight = fw;
      continue;
    }

    if (key === 'fontFamily') {
      const ff = evalStaticString(val, toks);
      if (ff == null) bail('unsupported-dynamic-style:fontFamily');
      out.fontFamily = ff;
      continue;
    }

    if (key === 'fontStyle') {
      const fs = evalStaticString(val, toks);
      if (fs === 'italic' || fs === 'normal') {
        out.fontStyle = fs;
      } else {
        bail('unsupported-style:fontStyle');
      }
      continue;
    }

    if (key === 'textAlign') {
      const ta = evalStaticString(val, toks);
      if (!ta || !SUPPORTED_TEXT_ALIGNS.has(ta)) bail(`unsupported-style:textAlign`);
      out.textAlign = ta;
      continue;
    }

    if (key === 'textDecorationLine') {
      const td = evalStaticString(val, toks);
      if (!td || !SUPPORTED_TEXT_DECORATIONS.has(td)) bail(`unsupported-style:textDecorationLine`);
      out.textDecorationLine = td;
      continue;
    }

    if (key === 'resizeMode') {
      const rm = evalStaticString(val, toks);
      if (!rm || !SUPPORTED_RESIZE_MODES.has(rm)) bail(`unsupported-resize-mode:${rm ?? val.type}`);
      out.resizeMode = rm;
      continue;
    }

    if (key === 'alignItems') {
      const ai = evalStaticString(val, toks);
      if (!ai || !SUPPORTED_ALIGNS.has(ai)) bail(`unsupported-align-items:${ai ?? val.type}`);
      out.alignItems = ai;
      continue;
    }

    if (key === 'alignSelf') {
      const as = evalStaticString(val, toks);
      if (as != null) {
        if (!SUPPORTED_ALIGNS.has(as)) bail(`unsupported-align-self:${as}`);
        out.alignSelf = as;
      } else if (dynamicAllowed.has(key)) {
        out.alignSelfField = registerField(ctx, val);
      } else {
        bail('unsupported-dynamic-style:alignSelf');
      }
      continue;
    }

    if (key === 'backgroundColor') {
      const bg = evalStaticString(val, toks);
      if (bg != null) {
        out.backgroundColor = bg;
      } else if (dynamicAllowed.has(key)) {
        out.backgroundColorField = registerField(ctx, val);
      } else {
        bail('unsupported-dynamic-style:backgroundColor');
      }
      continue;
    }

    if (key === 'color') {
      const col = evalStaticString(val, toks);
      if (col != null) {
        out.color = col;
      } else if (dynamicAllowed.has(key)) {
        out.colorField = registerField(ctx, val);
      } else {
        bail('unsupported-dynamic-style:color');
      }
      continue;
    }

    if (key === 'tintColor') {
      const col = evalStaticString(val, toks);
      if (col != null) {
        out.tintColor = col;
      } else if (dynamicAllowed.has(key)) {
        out.tintColorField = registerField(ctx, val);
      } else {
        bail('unsupported-dynamic-style:tintColor');
      }
      continue;
    }

    if (key === 'opacity') {
      const num = evalStaticNumber(val, toks);
      if (num != null) {
        out.opacity = num;
      } else if (dynamicAllowed.has(key)) {
        out.opacityField = registerField(ctx, val);
      } else {
        bail('unsupported-dynamic-style:opacity');
      }
      continue;
    }

    if (
      key === 'borderColor' ||
      key === 'borderTopColor' ||
      key === 'borderRightColor' ||
      key === 'borderBottomColor' ||
      key === 'borderLeftColor' ||
      key === 'shadowColor'
    ) {
      const col = evalStaticString(val, toks);
      if (col == null) bail(`unsupported-dynamic-style:${key}`);
      out[key] = col;
      continue;
    }

    if (key === 'shadowOffset') {
      if (val.type !== 'ObjectExpression') bail('unsupported-style:shadowOffset');
      for (const prop of val.properties ?? []) {
        if (prop.type !== 'ObjectProperty') bail('unsupported-style:shadowOffset');
        const pk = getPropertyKeyName(prop);
        const pv = evalStaticNumber(prop.value, toks);
        if (pv == null) bail('unsupported-dynamic-style:shadowOffset');
        if (pk === 'width') out.shadowOffsetX = pv;
        else if (pk === 'height') out.shadowOffsetY = pv;
      }
      continue;
    }

    if (key === 'aspectRatio') {
      const num = evalStaticNumber(val, toks);
      if (num != null && num > 0) {
        out.aspectRatio = num;
      } else if (dynamicAllowed.has(key)) {
        out.aspectRatioField = registerField(ctx, val);
      } else {
        bail('unsupported-style:aspectRatio');
      }
      continue;
    }

    // All remaining keys are numeric dp/sp dimensions
    const num = evalStaticNumber(val, toks);
    if (num == null) {
      bail(`unsupported-dynamic-style:${key}`);
    }
    out[key] = num;
  }
}

function lowerNativeIdAndTestId(attrs: BabelNode[], isRoot: boolean, ctx: LoweringContext): void {
  const nativeIdAttr = extractJsxAttr(attrs, 'nativeID');
  if (nativeIdAttr) {
    if (!isRoot) bail('unsupported-non-root-native-id');
    if (nativeIdAttr.value?.type === 'StringLiteral') {
      ctx.nativeIdExpr = ctx.t.stringLiteral(nativeIdAttr.value.value);
    } else if (nativeIdAttr.value?.type === 'JSXExpressionContainer') {
      const expr = unwrapTS(nativeIdAttr.value.expression)!;
      if (
        expr.type === 'TemplateLiteral' &&
        expr.expressions.length === 1 &&
        expr.quasis.length === 2 &&
        expr.quasis[1].value.raw === '' &&
        ctx.indexVar &&
        expr.expressions[0].type === 'Identifier' &&
        expr.expressions[0].name === ctx.indexVar
      ) {
        ctx.nativeIdPrefix = expr.quasis[0].value.cooked ?? expr.quasis[0].value.raw;
      } else {
        ctx.nativeIdExpr = rewriteItemAndIndex(expr, ctx);
      }
    } else {
      bail('unsupported-native-id-attr');
    }
  }

  const testIdAttr = extractJsxAttr(attrs, 'testID');
  if (testIdAttr) {
    if (!isRoot) bail('unsupported-non-root-test-id');
    if (testIdAttr.value?.type === 'StringLiteral') {
      ctx.testIdExpr = ctx.t.stringLiteral(testIdAttr.value.value);
    } else if (testIdAttr.value?.type === 'JSXExpressionContainer') {
      ctx.testIdExpr = rewriteItemAndIndex(unwrapTS(testIdAttr.value.expression)!, ctx);
    } else {
      bail('unsupported-test-id-attr');
    }
  }
}

function resolveJsxPrimitiveTag(opening: BabelNode, ctx: LoweringContext): {
  primitive: PrimitiveTag | null;
  tagLabel: string;
} {
  const nameNode = opening.name;
  if (nameNode?.type === 'JSXIdentifier') {
    return {
      primitive: ctx.rnPrimitives.get(nameNode.name) ?? null,
      tagLabel: nameNode.name,
    };
  }
  if (
    nameNode?.type === 'JSXMemberExpression' &&
    nameNode.object?.type === 'JSXIdentifier' &&
    ctx.nitroNamespaceNames.has(nameNode.object.name) &&
    nameNode.property?.type === 'JSXIdentifier'
  ) {
    const member: string = nameNode.property.name;
    if (
      member === 'View' ||
      member === 'Text' ||
      member === 'Image' ||
      member === 'Pressable' ||
      member === 'Gradient' ||
      member === 'Path' ||
      member === 'Draw' ||
      member === 'Island'
    ) {
      return {primitive: member, tagLabel: `${nameNode.object.name}.${member}`};
    }
    return {primitive: null, tagLabel: `${nameNode.object.name}.${member}`};
  }
  return {primitive: null, tagLabel: nameNode?.type ?? 'unknown'};
}

function lowerTextParts(
  children: BabelNode[],
  ctx: LoweringContext,
): Array<{kind: 'str'; value: string} | {kind: 'expr'; node: BabelNode}> {
  const parts: Array<{kind: 'str'; value: string} | {kind: 'expr'; node: BabelNode}> = [];
  for (const child of children) {
    if (child.type === 'JSXText') {
      const cleaned = child.value.replace(/\r?\n\s*/g, ' ');
      if (cleaned.trim().length > 0 || (children.length === 1 && cleaned.length > 0)) {
        parts.push({kind: 'str', value: children.length === 1 ? child.value : cleaned});
      }
    } else if (child.type === 'JSXExpressionContainer') {
      if (child.expression.type === 'JSXEmptyExpression') continue;
      const inner = unwrapTS(child.expression)!;
      const staticStr = evalStaticString(inner, ctx.staticTokens);
      const staticNum = evalStaticNumber(inner, ctx.staticTokens);
      if (staticStr != null) {
        parts.push({kind: 'str', value: staticStr});
      } else if (staticNum != null) {
        parts.push({kind: 'str', value: String(staticNum)});
      } else {
        parts.push({kind: 'expr', node: inner});
      }
    } else {
      bail(`nested-text-child:${child.type}`);
    }
  }
  return parts;
}

function combineTextPartsToSpan(
  parts: Array<{kind: 'str'; value: string} | {kind: 'expr'; node: BabelNode}>,
  span: Record<string, any>,
  ctx: LoweringContext,
): void {
  if (parts.length === 0) {
    span.text = '';
  } else if (parts.every((p) => p.kind === 'str')) {
    span.text = parts.map((p) => (p as {kind: 'str'; value: string}).value).join('');
  } else if (parts.length === 1 && parts[0]!.kind === 'expr') {
    span.textField = registerField(ctx, parts[0]!.node);
  } else {
    const t = ctx.t;
    const quasis: BabelNode[] = [];
    const exprs: BabelNode[] = [];
    let curText = '';
    for (const p of parts) {
      if (p.kind === 'str') {
        curText += p.value;
      } else {
        quasis.push(t.templateElement({raw: curText, cooked: curText}, false));
        curText = '';
        exprs.push(cloneAst(p.node));
      }
    }
    quasis.push(t.templateElement({raw: curText, cooked: curText}, true));
    span.textField = registerField(ctx, t.templateLiteral(quasis, exprs));
  }
}

function lowerPressHandlerFn(
  attr: BabelNode,
  ctx: LoweringContext,
): BabelNode {
  if (attr.value?.type !== 'JSXExpressionContainer') bail('unsupported-on-press');
  const fn = unwrapTS(attr.value.expression)!;
  if (
    (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression') ||
    (fn.params?.length ?? 0) > 0 ||
    fn.async ||
    fn.generator
  ) {
    bail('unsupported-on-press-handler');
  }
  const usesItem =
    (ctx.itemVar != null && exprReferencesIdent(fn.body, ctx.itemVar)) ||
    (ctx.infoVar != null && exprReferencesIdent(fn.body, ctx.infoVar));
  if (usesItem && !ctx.dataIdentName) {
    bail('unsupported-on-press-item-capture');
  }
  const t = ctx.t;
  const itemLookup = ctx.dataIdentName
    ? t.memberExpression(t.identifier(ctx.dataIdentName), t.identifier(ctx.indexAliasVar), true)
    : undefined;
  return rewriteItemAndIndex(fn.body, ctx, itemLookup);
}

function lowerJsxElement(node: BabelNode, isRoot: boolean, ctx: LoweringContext): Record<string, any> {
  if (node.type !== 'JSXElement') {
    bail(`unsupported-jsx-node:${node.type}`);
  }
  const opening = node.openingElement;
  const {primitive, tagLabel} = resolveJsxPrimitiveTag(opening, ctx);

  if (!primitive) {
    // Opt-in `autoIslands`: wrap an unsupported non-root component with static width/height as an Island!
    if (!isRoot && ctx.autoIslands) {
      const attrs: BabelNode[] = opening.attributes ?? [];
      let w: number | null = null;
      let h: number | null = null;
      const wAttr = extractJsxAttr(attrs, 'width');
      const hAttr = extractJsxAttr(attrs, 'height');
      if (wAttr?.value?.type === 'JSXExpressionContainer') {
        w = evalStaticNumber(wAttr.value.expression, ctx.staticTokens);
      }
      if (hAttr?.value?.type === 'JSXExpressionContainer') {
        h = evalStaticNumber(hAttr.value.expression, ctx.staticTokens);
      }
      const styleAttr = extractJsxAttr(attrs, 'style');
      if (styleAttr?.value?.type === 'JSXExpressionContainer') {
        try {
          const sm = resolveStyleEntryToMap(styleAttr.value.expression, ctx);
          if (w == null && sm.has('width')) w = evalStaticNumber(sm.get('width'), ctx.staticTokens);
          if (h == null && sm.has('height')) h = evalStaticNumber(sm.get('height'), ctx.staticTokens);
        } catch {
          // ignore unresolvable style on auto-island
        }
      }
      if (h != null && h > 0) {
        const islandId = `auto_${ctx.nextAutoIslandId++}`;
        ctx.islandEntries.push({islandId, jsxNode: rewriteJsxSubtree(node, ctx)});
        return {
          type: 'island',
          islandId,
          ...(w != null && w > 0 ? {width: w} : {}),
          height: h,
          hydrate: 'onSettle',
        };
      }
    }
    bail(`unsupported-component:${tagLabel}`);
  }

  const attrs: BabelNode[] = opening.attributes ?? [];
  for (const attr of attrs) {
    if (attr.type === 'JSXSpreadAttribute') bail('spread-prop');
    if (attr.type !== 'JSXAttribute' || attr.name?.type !== 'JSXIdentifier') {
      bail('unsupported-attr');
    }
  }

  const allowedProps =
    primitive === 'View'
      ? BOX_ALLOWED_PROPS
      : primitive === 'Pressable' || primitive === 'TouchableOpacity'
        ? PRESSABLE_ALLOWED_PROPS
        : primitive === 'Text'
          ? TEXT_ALLOWED_PROPS
          : primitive === 'Image'
            ? IMAGE_ALLOWED_PROPS
            : primitive === 'Gradient'
              ? GRADIENT_ALLOWED_PROPS
              : primitive === 'Path'
                ? PATH_ALLOWED_PROPS
                : primitive === 'Draw'
                  ? DRAW_ALLOWED_PROPS
                  : ISLAND_ALLOWED_PROPS;

  for (const attr of attrs) {
    if (!allowedProps.has(attr.name.name)) {
      bail(`unsupported-prop:${primitive}.${attr.name.name}`);
    }
  }

  lowerNativeIdAndTestId(attrs, isRoot, ctx);

  const styleAttr = extractJsxAttr(attrs, 'style');
  const styleMap =
    styleAttr && styleAttr.value?.type === 'JSXExpressionContainer'
      ? resolveStyleEntryToMap(styleAttr.value.expression, ctx)
      : styleAttr
        ? bail('unsupported-style-attr')
        : new Map<string, BabelNode>();

  if (primitive === 'Text') {
    const out: Record<string, any> = {type: 'text'};
    applyStylesToTemplateNode('text', styleMap, out, ctx);

    const numLinesAttr = extractJsxAttr(attrs, 'numberOfLines');
    if (numLinesAttr) {
      if (numLinesAttr.value?.type !== 'JSXExpressionContainer') bail('unsupported-number-of-lines');
      const ml = evalStaticNumber(numLinesAttr.value.expression, ctx.staticTokens);
      if (ml == null || ml < 0 || !Number.isInteger(ml)) bail('unsupported-number-of-lines');
      if (ml > 0) out.maxLines = ml;
    }

    const rollAttr = extractJsxAttr(attrs, 'numericRoll');
    if (rollAttr) {
      if (rollAttr.value == null) out.numericRoll = true;
      else if (rollAttr.value.type === 'JSXExpressionContainer') {
        const inner = unwrapTS(rollAttr.value.expression);
        if (inner?.type === 'BooleanLiteral' && inner.value) out.numericRoll = true;
      }
    }

    const rawChildren: BabelNode[] = node.children ?? [];
    const hasNestedText = rawChildren.some((c) => {
      if (c.type !== 'JSXElement') return false;
      return resolveJsxPrimitiveTag(c.openingElement, ctx).primitive === 'Text';
    });

    if (hasNestedText) {
      // Rich inline spans[] lowering (Pillar 1)!
      const spans: Array<Record<string, any>> = [];
      for (const child of rawChildren) {
        if (child.type === 'JSXText') {
          const cleaned = child.value.replace(/\r?\n\s*/g, ' ');
          if (cleaned.length > 0 && (cleaned.trim().length > 0 || spans.length > 0)) {
            spans.push({text: cleaned});
          }
        } else if (child.type === 'JSXExpressionContainer') {
          if (child.expression.type === 'JSXEmptyExpression') continue;
          const inner = unwrapTS(child.expression)!;
          const staticStr = evalStaticString(inner, ctx.staticTokens);
          const staticNum = evalStaticNumber(inner, ctx.staticTokens);
          if (staticStr != null) spans.push({text: staticStr});
          else if (staticNum != null) spans.push({text: String(staticNum)});
          else spans.push({textField: registerField(ctx, inner)});
        } else if (child.type === 'JSXElement') {
          const subTag = resolveJsxPrimitiveTag(child.openingElement, ctx);
          if (subTag.primitive !== 'Text') {
            bail(`nested-text-child:${child.type}`);
          }
          const spanObj: Record<string, any> = {};
          const subAttrs: BabelNode[] = child.openingElement.attributes ?? [];
          for (const sa of subAttrs) {
            if (sa.type === 'JSXSpreadAttribute') bail('spread-prop');
            if (
              sa.type !== 'JSXAttribute' ||
              sa.name?.type !== 'JSXIdentifier' ||
              (sa.name.name !== 'style' && sa.name.name !== 'onPress' && sa.name.name !== 'key')
            ) {
              bail(`unsupported-prop:TextSpan.${sa.name?.name ?? 'unknown'}`);
            }
          }
          const subStyleAttr = extractJsxAttr(subAttrs, 'style');
          if (subStyleAttr?.value?.type === 'JSXExpressionContainer') {
            const subMap = resolveStyleEntryToMap(subStyleAttr.value.expression, ctx);
            applyStylesToTemplateNode('text', subMap, spanObj, ctx);
          }
          const subPressAttr = extractJsxAttr(subAttrs, 'onPress');
          if (subPressAttr) {
            const rewrittenBody = lowerPressHandlerFn(subPressAttr, ctx);
            const action = `p${ctx.nextPressId++}`;
            spanObj.pressAction = action;
            ctx.pressEntries.push({action, body: rewrittenBody});
          }
          const subParts = lowerTextParts(child.children ?? [], ctx);
          combineTextPartsToSpan(subParts, spanObj, ctx);
          spans.push(spanObj);
        } else {
          bail(`nested-text-child:${child.type}`);
        }
      }
      out.spans = spans;
      return out;
    }

    const parts = lowerTextParts(rawChildren, ctx);
    combineTextPartsToSpan(parts, out, ctx);
    return out;
  }

  if (primitive === 'Image') {
    if ((node.children ?? []).some((c: BabelNode) => c.type !== 'JSXText' || c.value.trim().length > 0)) {
      bail('unsupported-image-children');
    }
    const out: Record<string, any> = {type: 'image'};
    applyStylesToTemplateNode('image', styleMap, out, ctx);

    const resizeAttr = extractJsxAttr(attrs, 'resizeMode');
    if (resizeAttr) {
      const rm =
        resizeAttr.value?.type === 'StringLiteral'
          ? resizeAttr.value.value
          : resizeAttr.value?.type === 'JSXExpressionContainer'
            ? evalStaticString(resizeAttr.value.expression, ctx.staticTokens)
            : null;
      if (!rm || !SUPPORTED_RESIZE_MODES.has(rm)) bail(`unsupported-resize-mode:${rm ?? 'dynamic'}`);
      out.resizeMode = rm;
    }

    const hwAttr = extractJsxAttr(attrs, 'androidHardwareBitmap');
    if (hwAttr) {
      if (hwAttr.value == null) out.androidHardwareBitmap = true;
      else if (hwAttr.value.type === 'JSXExpressionContainer') {
        const inner = unwrapTS(hwAttr.value.expression);
        if (inner?.type === 'BooleanLiteral' && inner.value) out.androidHardwareBitmap = true;
      }
    }

    const sourceAttr = extractJsxAttr(attrs, 'source');
    if (!sourceAttr || sourceAttr.value?.type !== 'JSXExpressionContainer') {
      bail('unsupported-image-source');
    }
    const srcExpr = unwrapTS(sourceAttr.value.expression)!;
    if (srcExpr.type !== 'ObjectExpression') {
      bail(`unsupported-image-source:${srcExpr.type}`);
    }
    let uriVal: BabelNode | null = null;
    for (const prop of srcExpr.properties) {
      if (prop.type !== 'ObjectProperty') bail('unsupported-image-source-prop');
      const k = getPropertyKeyName(prop);
      if (k === 'uri') uriVal = unwrapTS(prop.value);
      else bail(`unsupported-image-source-prop:${k ?? 'computed'}`);
    }
    if (!uriVal) bail('missing-image-uri');
    const staticUri = evalStaticString(uriVal, ctx.staticTokens);
    if (staticUri != null) {
      out.uri = staticUri;
    } else {
      out.uriField = registerField(ctx, uriVal);
    }

    return out;
  }

  if (primitive === 'Path') {
    const out: Record<string, any> = {type: 'path'};
    applyStylesToTemplateNode('box', styleMap, out, ctx, true);

    const dAttr = extractJsxAttr(attrs, 'd');
    if (!dAttr) bail('missing-path-d');
    if (dAttr.value?.type === 'StringLiteral') {
      out.d = dAttr.value.value;
    } else if (dAttr.value?.type === 'JSXExpressionContainer') {
      const staticD = evalStaticString(dAttr.value.expression, ctx.staticTokens);
      if (staticD != null) out.d = staticD;
      else out.dField = registerField(ctx, unwrapTS(dAttr.value.expression)!);
    } else {
      bail('unsupported-path-d');
    }

    for (const [attrName, outKey] of [
      ['viewBoxWidth', 'viewBoxWidth'],
      ['viewBoxHeight', 'viewBoxHeight'],
      ['strokeWidth', 'strokeWidth'],
    ] as const) {
      const a = extractJsxAttr(attrs, attrName);
      if (a?.value?.type === 'JSXExpressionContainer') {
        const n = evalStaticNumber(a.value.expression, ctx.staticTokens);
        if (n == null) bail(`unsupported-dynamic-prop:Path.${attrName}`);
        out[outKey] = n;
      }
    }

    for (const [attrName, staticKey, fieldKey] of [
      ['fill', 'fill', 'fillField'],
      ['stroke', 'stroke', 'strokeField'],
    ] as const) {
      const a = extractJsxAttr(attrs, attrName);
      if (!a) continue;
      if (a.value?.type === 'StringLiteral') out[staticKey] = a.value.value;
      else if (a.value?.type === 'JSXExpressionContainer') {
        const sc = evalStaticString(a.value.expression, ctx.staticTokens);
        if (sc != null) out[staticKey] = sc;
        else out[fieldKey] = registerField(ctx, unwrapTS(a.value.expression)!);
      }
    }

    const frAttr = extractJsxAttr(attrs, 'fillRule');
    if (frAttr) {
      const fr =
        frAttr.value?.type === 'StringLiteral'
          ? frAttr.value.value
          : frAttr.value?.type === 'JSXExpressionContainer'
            ? evalStaticString(frAttr.value.expression, ctx.staticTokens)
            : null;
      if (fr === 'evenodd' || fr === 'nonzero') out.fillRule = fr;
    }
    return out;
  }

  if (primitive === 'Draw') {
    const out: Record<string, any> = {type: 'draw'};
    applyStylesToTemplateNode('box', styleMap, out, ctx, true);
    const opsAttr = extractJsxAttr(attrs, 'ops');
    if (!opsAttr || opsAttr.value?.type !== 'JSXExpressionContainer') {
      bail('missing-draw-ops');
    }
    out.drawField = registerField(ctx, unwrapTS(opsAttr.value.expression)!);
    const cullAttr = extractJsxAttr(attrs, 'cullOffscreen');
    if (cullAttr?.value?.type === 'JSXExpressionContainer') {
      const inner = unwrapTS(cullAttr.value.expression);
      if (inner?.type === 'BooleanLiteral') out.cullOffscreen = inner.value;
    }
    return out;
  }

  if (primitive === 'Island') {
    const out: Record<string, any> = {type: 'island'};
    applyStylesToTemplateNode('box', styleMap, out, ctx, true);

    const idAttr = extractJsxAttr(attrs, 'id');
    const islandId =
      idAttr?.value?.type === 'StringLiteral'
        ? idAttr.value.value
        : idAttr?.value?.type === 'JSXExpressionContainer'
          ? evalStaticString(idAttr.value.expression, ctx.staticTokens)
          : null;
    if (!islandId) bail('missing-island-id');
    out.islandId = islandId;

    const hydAttr = extractJsxAttr(attrs, 'hydrate');
    if (hydAttr) {
      const h =
        hydAttr.value?.type === 'StringLiteral'
          ? hydAttr.value.value
          : hydAttr.value?.type === 'JSXExpressionContainer'
            ? evalStaticString(hydAttr.value.expression, ctx.staticTokens)
            : null;
      if (!h || !SUPPORTED_HYDRATES.has(h)) bail(`unsupported-island-hydrate:${h ?? 'dynamic'}`);
      out.hydrate = h;
    }

    const axAttr = extractJsxAttr(attrs, 'dragAxes');
    if (axAttr) {
      const ax =
        axAttr.value?.type === 'StringLiteral'
          ? axAttr.value.value
          : axAttr.value?.type === 'JSXExpressionContainer'
            ? evalStaticString(axAttr.value.expression, ctx.staticTokens)
            : null;
      if (!ax || !SUPPORTED_DRAG_AXES.has(ax)) bail(`unsupported-island-dragAxes:${ax ?? 'dynamic'}`);
      out.dragAxes = ax;
    }

    const fbAttr = extractJsxAttr(attrs, 'fallback');
    if (fbAttr?.value?.type === 'JSXExpressionContainer') {
      const fbExpr = unwrapTS(fbAttr.value.expression);
      if (fbExpr?.type === 'JSXElement') {
        out.fallback = lowerJsxElement(fbExpr, false, ctx);
      } else {
        bail('unsupported-island-fallback');
      }
    }

    // Capture live React JSX children to auto-generate `renderIsland`!
    const liveChildren = (node.children ?? []).filter(
      (c: BabelNode) => c.type !== 'JSXText' || c.value.trim().length > 0,
    );
    if (liveChildren.length === 1 && liveChildren[0]!.type === 'JSXElement') {
      ctx.islandEntries.push({
        islandId,
        jsxNode: rewriteJsxSubtree(liveChildren[0]!, ctx),
      });
    } else if (liveChildren.length > 0) {
      const t = ctx.t;
      const frag = t.jsxFragment(
        t.jsxOpeningFragment(),
        t.jsxClosingFragment(),
        liveChildren.map((c: BabelNode) => rewriteJsxSubtree(c, ctx)),
      );
      ctx.islandEntries.push({islandId, jsxNode: frag});
    }

    return out;
  }

  // Container: View / Pressable / TouchableOpacity / Gradient
  const out: Record<string, any> = {
    type: primitive === 'Gradient' ? 'gradient' : 'column',
  };
  applyStylesToTemplateNode('box', styleMap, out, ctx, primitive === 'Gradient');

  if (primitive === 'Gradient') {
    const colorsAttr = extractJsxAttr(attrs, 'colors');
    if (!colorsAttr || colorsAttr.value?.type !== 'JSXExpressionContainer') {
      bail('missing-gradient-colors');
    }
    const cExpr = unwrapTS(colorsAttr.value.expression)!;
    if (cExpr.type === 'ArrayExpression') {
      const cols: string[] = [];
      let allStatic = true;
      for (const el of cExpr.elements ?? []) {
        const s = evalStaticString(el, ctx.staticTokens);
        if (s != null) cols.push(s);
        else {
          allStatic = false;
          break;
        }
      }
      if (allStatic && cols.length >= 2) {
        out.colors = cols;
      } else {
        out.colors = [];
        out.colorsField = registerField(
          ctx,
          ctx.t.callExpression(
            ctx.t.memberExpression(cloneAst(cExpr), ctx.t.identifier('join')),
            [ctx.t.stringLiteral(',')],
          ),
        );
      }
    } else {
      out.colors = [];
      out.colorsField = registerField(
        ctx,
        ctx.t.callExpression(
          ctx.t.memberExpression(cloneAst(cExpr), ctx.t.identifier('join')),
          [ctx.t.stringLiteral(',')],
        ),
      );
    }

    const locsAttr = extractJsxAttr(attrs, 'locations');
    if (locsAttr?.value?.type === 'JSXExpressionContainer') {
      const lExpr = unwrapTS(locsAttr.value.expression);
      if (lExpr?.type === 'ArrayExpression') {
        const locs: number[] = [];
        for (const el of lExpr.elements ?? []) {
          const n = evalStaticNumber(el, ctx.staticTokens);
          if (n == null) bail('unsupported-gradient-locations');
          locs.push(n);
        }
        out.locations = locs;
      }
    }

    for (const [propName, xKey, yKey] of [
      ['start', 'startX', 'startY'],
      ['end', 'endX', 'endY'],
    ] as const) {
      const ptAttr = extractJsxAttr(attrs, propName);
      if (ptAttr?.value?.type === 'JSXExpressionContainer') {
        const ptObj = unwrapTS(ptAttr.value.expression);
        if (ptObj?.type !== 'ObjectExpression') bail(`unsupported-gradient-${propName}`);
        for (const prop of ptObj.properties ?? []) {
          if (prop.type !== 'ObjectProperty') bail(`unsupported-gradient-${propName}`);
          const k = getPropertyKeyName(prop);
          const v = evalStaticNumber(prop.value, ctx.staticTokens);
          if (v == null) bail(`unsupported-gradient-${propName}`);
          if (k === 'x') out[xKey] = v;
          else if (k === 'y') out[yKey] = v;
        }
      }
    }
  }

  if (primitive === 'Pressable' || primitive === 'TouchableOpacity') {
    const pressAttr = extractJsxAttr(attrs, 'onPress');
    if (pressAttr) {
      const rewrittenBody = lowerPressHandlerFn(pressAttr, ctx);
      const action = `p${ctx.nextPressId++}`;
      out.pressAction = action;
      ctx.pressEntries.push({action, body: rewrittenBody});
    }
    const longPressAttr = extractJsxAttr(attrs, 'onLongPress');
    if (longPressAttr) {
      const rewrittenBody = lowerPressHandlerFn(longPressAttr, ctx);
      const action = `lp${ctx.nextLongPressId++}`;
      out.longPressAction = action;
      ctx.longPressEntries.push({action, body: rewrittenBody});
    }
    const pressInAttr = extractJsxAttr(attrs, 'onPressIn');
    if (pressInAttr) {
      const rewrittenBody = lowerPressHandlerFn(pressInAttr, ctx);
      const action = (out.pressAction as string | undefined) ?? `p${ctx.nextPressId++}`;
      out.pressAction = action;
      ctx.pressInEntries.push({action, body: rewrittenBody});
    }
    const pressOutAttr = extractJsxAttr(attrs, 'onPressOut');
    if (pressOutAttr) {
      const rewrittenBody = lowerPressHandlerFn(pressOutAttr, ctx);
      const action = (out.pressAction as string | undefined) ?? `p${ctx.nextPressId++}`;
      out.pressAction = action;
      ctx.pressOutEntries.push({action, body: rewrittenBody});
    }
    const opAttr = extractJsxAttr(attrs, 'pressOpacity') ?? extractJsxAttr(attrs, 'activeOpacity');
    if (opAttr?.value?.type === 'JSXExpressionContainer') {
      const n = evalStaticNumber(opAttr.value.expression, ctx.staticTokens);
      if (n != null) out.pressOpacity = n;
    } else if (primitive === 'TouchableOpacity') {
      out.pressOpacity = 0.7;
    }
    const scAttr = extractJsxAttr(attrs, 'pressScale');
    if (scAttr?.value?.type === 'JSXExpressionContainer') {
      const n = evalStaticNumber(scAttr.value.expression, ctx.staticTokens);
      if (n != null) out.pressScale = n;
    }
    const ripAttr = extractJsxAttr(attrs, 'androidRippleColor');
    if (ripAttr) {
      const c =
        ripAttr.value?.type === 'StringLiteral'
          ? ripAttr.value.value
          : ripAttr.value?.type === 'JSXExpressionContainer'
            ? evalStaticString(ripAttr.value.expression, ctx.staticTokens)
            : null;
      if (c != null) out.androidRippleColor = c;
    }
  }

  // Lower container children
  const loweredChildren: Array<Record<string, any>> = [];
  for (const child of node.children ?? []) {
    if (child.type === 'JSXText') {
      if (child.value.trim().length > 0) bail('raw-text-in-view');
      continue;
    }
    if (child.type === 'JSXElement') {
      loweredChildren.push(lowerJsxElement(child, false, ctx));
      continue;
    }
    if (child.type === 'JSXExpressionContainer') {
      const expr = unwrapTS(child.expression);
      if (!expr || expr.type === 'JSXEmptyExpression' || expr.type === 'NullLiteral') continue;
      if (expr.type === 'BooleanLiteral' && !expr.value) continue;
      if (expr.type === 'Identifier' && expr.name === 'undefined') continue;

      if (expr.type === 'LogicalExpression' && expr.operator === '&&') {
        const rhs = unwrapTS(expr.right);
        if (rhs?.type === 'JSXElement') {
          const childNode = lowerJsxElement(rhs, false, ctx);
          const visExpr = ctx.t.conditionalExpression(
            cloneAst(expr.left),
            ctx.t.numericLiteral(1),
            ctx.t.numericLiteral(0),
          );
          childNode.visibleField = registerField(ctx, visExpr);
          loweredChildren.push(childNode);
          continue;
        }
      }

      if (expr.type === 'ConditionalExpression') {
        const cons = unwrapTS(expr.consequent);
        const alt = unwrapTS(expr.alternate);
        const isNullish = (n: BabelNode | null) =>
          !n ||
          n.type === 'NullLiteral' ||
          (n.type === 'BooleanLiteral' && !n.value) ||
          (n.type === 'Identifier' && n.name === 'undefined');

        if (cons?.type === 'JSXElement' && isNullish(alt)) {
          const childNode = lowerJsxElement(cons, false, ctx);
          const visExpr = ctx.t.conditionalExpression(
            cloneAst(expr.test),
            ctx.t.numericLiteral(1),
            ctx.t.numericLiteral(0),
          );
          childNode.visibleField = registerField(ctx, visExpr);
          loweredChildren.push(childNode);
          continue;
        }
        if (alt?.type === 'JSXElement' && isNullish(cons)) {
          const childNode = lowerJsxElement(alt, false, ctx);
          const visExpr = ctx.t.conditionalExpression(
            cloneAst(expr.test),
            ctx.t.numericLiteral(0),
            ctx.t.numericLiteral(1),
          );
          childNode.visibleField = registerField(ctx, visExpr);
          loweredChildren.push(childNode);
          continue;
        }
      }

      bail(`unsupported-child-expression:${expr.type}`);
    }
    bail(`unsupported-child:${child.type}`);
  }

  if (loweredChildren.length > 0) {
    out.children = loweredChildren;
  }
  return out;
}

function jsValueToAst(val: any, t: Record<string, (...args: any[]) => any>): BabelNode {
  if (val === null) return t.nullLiteral();
  if (typeof val === 'string') return t.stringLiteral(val);
  if (typeof val === 'number') {
    return val < 0 ? t.unaryExpression('-', t.numericLiteral(-val)) : t.numericLiteral(val);
  }
  if (typeof val === 'boolean') return t.booleanLiteral(val);
  if (Array.isArray(val)) {
    return t.arrayExpression(val.map((item) => jsValueToAst(item, t)));
  }
  if (typeof val === 'object') {
    const props = Object.entries(val)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => t.objectProperty(t.identifier(k), jsValueToAst(v, t)));
    return t.objectExpression(props);
  }
  bail(`unsupported-ast-value:${typeof val}`);
}

function extractSingleReturnExpression(fn: BabelNode): BabelNode {
  if (fn.async || fn.generator) bail('unsupported-async-render-item');
  if (fn.body.type !== 'BlockStatement') {
    return unwrapTS(fn.body)!;
  }
  const stmts: BabelNode[] = fn.body.body ?? [];
  if (stmts.length !== 1 || stmts[0]!.type !== 'ReturnStatement' || !stmts[0]!.argument) {
    bail('non-declarative-render-item-body');
  }
  return unwrapTS(stmts[0]!.argument)!;
}

function extractRenderItemParams(fn: BabelNode): {
  itemVar: string | null;
  indexVar: string | null;
  infoVar: string | null;
} {
  const params: BabelNode[] = fn.params ?? [];
  if (params.length === 0) {
    return {itemVar: null, indexVar: null, infoVar: null};
  }
  if (params.length > 1) {
    bail('unsupported-render-item-params');
  }
  const first = params[0]!;
  if (first.type === 'Identifier') {
    return {itemVar: null, indexVar: null, infoVar: first.name};
  }
  if (first.type === 'ObjectPattern') {
    let itemVar: string | null = null;
    let indexVar: string | null = null;
    for (const prop of first.properties ?? []) {
      if (prop.type !== 'ObjectProperty' || prop.computed) {
        bail('unsupported-render-item-destructure');
      }
      const key = getPropertyKeyName(prop);
      if (prop.value?.type !== 'Identifier') {
        bail('unsupported-render-item-destructure-pattern');
      }
      if (key === 'item') itemVar = prop.value.name;
      else if (key === 'index') indexVar = prop.value.name;
      else bail(`unsupported-render-item-param:${key ?? 'unknown'}`);
    }
    return {itemVar, indexVar, infoVar: null};
  }
  bail(`unsupported-render-item-param:${first.type}`);
}

function unwrapMemoOrCallback(
  rawNode: BabelNode | null | undefined,
  memoNames: Set<string>,
  useCallbackNames: Set<string>,
): BabelNode | null {
  const node = unwrapTS(rawNode);
  if (!node) return null;
  if (node.type === 'CallExpression' && node.arguments?.length >= 1) {
    const callee = node.callee;
    const isMemo =
      (callee.type === 'Identifier' && memoNames.has(callee.name)) ||
      (callee.type === 'MemberExpression' &&
        !callee.computed &&
        callee.property?.type === 'Identifier' &&
        callee.property.name === 'memo');
    const isUseCallback =
      (callee.type === 'Identifier' && useCallbackNames.has(callee.name)) ||
      (callee.type === 'MemberExpression' &&
        !callee.computed &&
        callee.property?.type === 'Identifier' &&
        callee.property.name === 'useCallback');
    if (isMemo || isUseCallback) {
      return unwrapMemoOrCallback(node.arguments[0], memoNames, useCallbackNames);
    }
  }
  return node;
}

function resolveFunctionNode(
  rawNode: BabelNode | null | undefined,
  scope: BabelScope,
  memoNames: Set<string>,
  useCallbackNames: Set<string>,
): {fn: BabelNode; scope: BabelScope} | null {
  const unwrapped = unwrapMemoOrCallback(rawNode, memoNames, useCallbackNames);
  if (!unwrapped) return null;
  if (unwrapped.type === 'ArrowFunctionExpression' || unwrapped.type === 'FunctionExpression') {
    return {fn: unwrapped, scope};
  }
  if (unwrapped.type === 'Identifier') {
    const binding = scope.getBinding(unwrapped.name);
    if (!binding || !binding.constant) return null;
    const bNode = binding.path.node;
    if (bNode.type === 'FunctionDeclaration') {
      return {fn: bNode, scope: binding.scope};
    }
    if (bNode.type === 'VariableDeclarator' && bNode.init) {
      const inner = unwrapMemoOrCallback(bNode.init, memoNames, useCallbackNames);
      if (inner && (inner.type === 'ArrowFunctionExpression' || inner.type === 'FunctionExpression')) {
        return {fn: inner, scope: binding.scope};
      }
    }
  }
  return null;
}

function isModuleScopedOrGlobal(name: string, scope: BabelScope, programScope: BabelScope): boolean {
  const binding = scope.getBinding(name);
  if (!binding) return true;
  return binding.scope === programScope;
}

function buildActionDispatcher(
  entries: PressEntry[],
  ctx: LoweringContext,
): BabelNode {
  const t = ctx.t;
  const actVar = '__na';
  const stmts: BabelNode[] = entries.map((entry) => {
    const bodyStmt =
      entry.body.type === 'BlockStatement'
        ? entry.body
        : t.blockStatement([t.expressionStatement(entry.body)]);
    return t.ifStatement(
      t.binaryExpression('===', t.identifier(actVar), t.stringLiteral(entry.action)),
      bodyStmt,
    );
  });
  return t.arrowFunctionExpression(
    [t.identifier(ctx.indexAliasVar), t.identifier(actVar)],
    t.blockStatement(stmts),
  );
}

export function nitroListBabelPlugin(
  api: BabelPluginApi,
  rawOptions?: NitroListBabelPluginOptions,
): {name: string; visitor: Record<string, any>} {
  const t = api.types;

  return {
    name: '@nhcorrea/react-native-nitro-list/babel',
    visitor: {
      Program: {
        enter(programPath: BabelPath, state: BabelPassState) {
          const opts: NitroListBabelPluginOptions = rawOptions ?? state.opts ?? {};
          if (opts.enabled === false) return;

          const importSources = new Set<string>(opts.importSources ?? DEFAULT_IMPORT_SOURCES);
          const templateImportSources = new Set<string>(
            opts.templateImportSources ?? DEFAULT_TEMPLATE_IMPORT_SOURCES,
          );
          const nitroListNames = new Set<string>();
          const nitroNamespaceNames = new Set<string>();
          const rnPrimitives = new Map<string, PrimitiveTag>();
          const styleSheetNames = new Set<string>();
          const memoNames = new Set<string>();
          const useCallbackNames = new Set<string>();
          const styleSheets = new Map<string, Map<string, BabelNode>>();
          const staticTokens = new Map<string, StaticTokenValue>();

          const body: BabelNode[] = programPath.node.body ?? [];
          for (const stmt of body) {
            if (stmt.type !== 'ImportDeclaration') continue;
            const source: string = stmt.source?.value;
            if (importSources.has(source)) {
              for (const spec of stmt.specifiers ?? []) {
                if (
                  spec.type === 'ImportSpecifier' &&
                  (spec.imported?.name === 'NitroList' || spec.imported?.value === 'NitroList')
                ) {
                  nitroListNames.add(spec.local.name);
                  nitroNamespaceNames.add(spec.local.name);
                }
              }
            } else if (templateImportSources.has(source)) {
              for (const spec of stmt.specifiers ?? []) {
                if (spec.type !== 'ImportSpecifier') continue;
                const imp: string = spec.imported?.name ?? spec.imported?.value;
                if (imp === 'NitroListTemplate') nitroNamespaceNames.add(spec.local.name);
                else if (imp === 'NitroListView') rnPrimitives.set(spec.local.name, 'View');
                else if (imp === 'NitroListText') rnPrimitives.set(spec.local.name, 'Text');
                else if (imp === 'NitroListImage') rnPrimitives.set(spec.local.name, 'Image');
                else if (imp === 'NitroListPressable') rnPrimitives.set(spec.local.name, 'Pressable');
                else if (imp === 'NitroListGradient') rnPrimitives.set(spec.local.name, 'Gradient');
                else if (imp === 'NitroListPath') rnPrimitives.set(spec.local.name, 'Path');
                else if (imp === 'NitroListDraw') rnPrimitives.set(spec.local.name, 'Draw');
                else if (imp === 'NitroListIsland') rnPrimitives.set(spec.local.name, 'Island');
              }
            } else if (GRADIENT_IMPORT_SOURCES.has(source)) {
              for (const spec of stmt.specifiers ?? []) {
                if (
                  spec.type === 'ImportDefaultSpecifier' ||
                  (spec.type === 'ImportSpecifier' &&
                    (spec.imported?.name === 'LinearGradient' ||
                      spec.imported?.value === 'LinearGradient'))
                ) {
                  rnPrimitives.set(spec.local.name, 'Gradient');
                }
              }
            } else if (source === 'react-native') {
              for (const spec of stmt.specifiers ?? []) {
                if (spec.type !== 'ImportSpecifier') continue;
                const imp: string = spec.imported?.name ?? spec.imported?.value;
                if (
                  imp === 'View' ||
                  imp === 'Text' ||
                  imp === 'Image' ||
                  imp === 'Pressable' ||
                  imp === 'TouchableOpacity'
                ) {
                  rnPrimitives.set(spec.local.name, imp);
                } else if (imp === 'StyleSheet') {
                  styleSheetNames.add(spec.local.name);
                }
              }
            } else if (source === 'react') {
              for (const spec of stmt.specifiers ?? []) {
                if (spec.type !== 'ImportSpecifier') continue;
                const imp: string = spec.imported?.name ?? spec.imported?.value;
                if (imp === 'memo') memoNames.add(spec.local.name);
                else if (imp === 'useCallback') useCallbackNames.add(spec.local.name);
              }
            }
          }

          // Collect top-level StyleSheet.create(...) AND static theme/token consts!
          for (const stmt of body) {
            const decl =
              stmt.type === 'VariableDeclaration'
                ? stmt
                : stmt.type === 'ExportNamedDeclaration' &&
                    stmt.declaration?.type === 'VariableDeclaration'
                  ? stmt.declaration
                  : null;
            if (!decl || decl.kind !== 'const') continue;
            for (const d of decl.declarations ?? []) {
              if (d.id?.type !== 'Identifier' || !d.init) continue;
              const init = unwrapTS(d.init);
              if (
                init?.type === 'CallExpression' &&
                init.callee?.type === 'MemberExpression' &&
                !init.callee.computed &&
                init.callee.object?.type === 'Identifier' &&
                styleSheetNames.has(init.callee.object.name) &&
                init.callee.property?.type === 'Identifier' &&
                init.callee.property.name === 'create' &&
                init.arguments?.length === 1
              ) {
                const arg = unwrapTS(init.arguments[0]);
                if (arg?.type === 'ObjectExpression') {
                  const map = new Map<string, BabelNode>();
                  for (const prop of arg.properties ?? []) {
                    if (prop.type === 'ObjectProperty') {
                      const k = getPropertyKeyName(prop);
                      if (k) map.set(k, prop.value);
                    }
                  }
                  styleSheets.set(d.id.name, map);
                }
              } else {
                const tokenVal = evalStaticTokenExpr(init, staticTokens);
                if (tokenVal !== undefined) {
                  staticTokens.set(d.id.name, tokenVal);
                }
              }
            }
          }

          (state as any).__nitroState = {
            opts,
            programPath,
            nitroListNames,
            nitroNamespaceNames,
            rnPrimitives,
            memoNames,
            useCallbackNames,
            styleSheets,
            staticTokens,
            hoistedDecls: [] as BabelNode[],
          };
        },
        exit(programPath: BabelPath, state: BabelPassState) {
          const ns = (state as any).__nitroState;
          if (!ns || !ns.hoistedDecls.length) return;
          const body: BabelNode[] = programPath.node.body;
          let insertIdx = 0;
          while (insertIdx < body.length && body[insertIdx]!.type === 'ImportDeclaration') {
            insertIdx++;
          }
          body.splice(insertIdx, 0, ...ns.hoistedDecls);
        },
      },

      JSXOpeningElement(path: BabelPath, state: BabelPassState) {
        const ns = (state as any).__nitroState;
        if (!ns || ns.nitroListNames.size === 0) return;

        const nameNode = path.node.name;
        if (nameNode?.type !== 'JSXIdentifier' || !ns.nitroListNames.has(nameNode.name)) {
          return;
        }

        const filename: string | undefined = state.file?.opts?.filename;
        const report = (r: Omit<NitroListBabelCompileReport, 'filename'>) => {
          const full: NitroListBabelCompileReport = {
            filename,
            ...r,
            ...(!r.compiled && r.reason ? {hint: buildBailoutHint(r.reason)} : {}),
          };
          if (ns.opts.onReport) ns.opts.onReport(full);
          if (ns.opts.debug) {
            // eslint-disable-next-line no-console
            console.log(
              `[nitro-list/babel] ${filename ?? '<anon>'}: ${
                full.compiled
                  ? `compiled (${full.templateKeys?.join(',')}, ${full.fieldCount} fields${
                      full.islandIds?.length ? `, islands: ${full.islandIds.join(',')}` : ''
                    })`
                  : `bailout (${full.reason}) — ${full.hint}`
              }`,
            );
          }
        };

        try {
          if (
            hasNoCompilePragma(path.parent) ||
            hasNoCompilePragma(path.parentPath?.parent)
          ) {
            bail('opt-out-pragma');
          }

          const attrs: BabelNode[] = path.node.attributes ?? [];
          for (const attr of attrs) {
            if (attr.type === 'JSXSpreadAttribute') bail('spread-props-on-list');
          }
          if (extractJsxAttr(attrs, 'nativeTemplate')) {
            bail('explicit-native-template');
          }

          const renderItemAttr = extractJsxAttr(attrs, 'renderItem');
          if (!renderItemAttr || renderItemAttr.value?.type !== 'JSXExpressionContainer') {
            bail('missing-render-item');
          }

          const dataAttr = extractJsxAttr(attrs, 'data');
          let dataIdentName: string | null = null;
          if (dataAttr?.value?.type === 'JSXExpressionContainer') {
            const dExpr = unwrapTS(dataAttr.value.expression);
            if (dExpr?.type === 'Identifier') {
              dataIdentName = dExpr.name;
            }
          }

          const resolved = resolveFunctionNode(
            renderItemAttr.value.expression,
            path.scope,
            ns.memoNames,
            ns.useCallbackNames,
          );
          if (!resolved) bail('unresolvable-render-item');

          let activeFn = resolved.fn;
          let activeScope = resolved.scope;
          let {itemVar, indexVar, infoVar} = extractRenderItemParams(activeFn);
          let rootExpr = extractSingleReturnExpression(activeFn);

          // Optional 1-level pure leaf component inlining
          if (
            rootExpr.type === 'JSXElement' &&
            rootExpr.openingElement?.name?.type === 'JSXIdentifier' &&
            !ns.rnPrimitives.has(rootExpr.openingElement.name.name)
          ) {
            const compName: string = rootExpr.openingElement.name.name;
            const compResolved = resolveFunctionNode(
              t.identifier(compName),
              activeScope,
              ns.memoNames,
              ns.useCallbackNames,
            );
            if (compResolved) {
              const compAttrs: BabelNode[] = rootExpr.openingElement.attributes ?? [];
              let canInline = true;
              let passesItem = false;
              let passesIndex = false;
              for (const ca of compAttrs) {
                if (ca.type !== 'JSXAttribute' || ca.name?.type !== 'JSXIdentifier') {
                  canInline = false;
                  break;
                }
                const propName = ca.name.name;
                if (propName === 'key') continue;
                if (ca.value?.type !== 'JSXExpressionContainer') {
                  canInline = false;
                  break;
                }
                const val = unwrapTS(ca.value.expression);
                if (
                  propName === 'item' &&
                  ((itemVar && val?.type === 'Identifier' && val.name === itemVar) ||
                    (infoVar &&
                      val?.type === 'MemberExpression' &&
                      !val.computed &&
                      val.object?.type === 'Identifier' &&
                      val.object.name === infoVar &&
                      val.property?.name === 'item'))
                ) {
                  passesItem = true;
                } else if (
                  propName === 'index' &&
                  ((indexVar && val?.type === 'Identifier' && val.name === indexVar) ||
                    (infoVar &&
                      val?.type === 'MemberExpression' &&
                      !val.computed &&
                      val.object?.type === 'Identifier' &&
                      val.object.name === infoVar &&
                      val.property?.name === 'index'))
                ) {
                  passesIndex = true;
                } else {
                  canInline = false;
                  break;
                }
              }
              if (canInline && (passesItem || passesIndex)) {
                const innerParams = extractRenderItemParams(compResolved.fn);
                const innerRoot = extractSingleReturnExpression(compResolved.fn);
                activeFn = compResolved.fn;
                activeScope = compResolved.scope;
                itemVar = innerParams.itemVar;
                indexVar = innerParams.indexVar;
                infoVar = innerParams.infoVar;
                rootExpr = innerRoot;
              }
            }
          }

          const ctx: LoweringContext = {
            t,
            rnPrimitives: ns.rnPrimitives,
            nitroNamespaceNames: ns.nitroNamespaceNames,
            styleSheets: ns.styleSheets,
            staticTokens: ns.staticTokens,
            autoIslands: ns.opts.autoIslands === true,
            itemVar,
            indexVar,
            infoVar,
            dataIdentName,
            itemAliasVar: '__ni',
            indexAliasVar: '__nx',
            fields: [],
            pressEntries: [],
            longPressEntries: [],
            pressInEntries: [],
            pressOutEntries: [],
            islandEntries: [],
            nativeIdExpr: null,
            nativeIdPrefix: null,
            testIdExpr: null,
            nextFieldId: 0,
            nextPressId: 0,
            nextLongPressId: 0,
            nextAutoIslandId: 0,
          };

          const templates: Record<string, any> = {};
          let getTemplateKeyExpr: BabelNode | null = null;

          if (rootExpr.type === 'ConditionalExpression') {
            const cons = unwrapTS(rootExpr.consequent);
            const alt = unwrapTS(rootExpr.alternate);
            if (cons?.type === 'JSXElement' && alt?.type === 'JSXElement') {
              templates.t0 = lowerJsxElement(cons, true, ctx);
              templates.t1 = lowerJsxElement(alt, true, ctx);
              getTemplateKeyExpr = t.conditionalExpression(
                rewriteItemAndIndex(rootExpr.test, ctx),
                t.stringLiteral('t0'),
                t.stringLiteral('t1'),
              );
            } else {
              bail('unsupported-top-level-conditional');
            }
          } else if (rootExpr.type === 'JSXElement') {
            templates.default = lowerJsxElement(rootExpr, true, ctx);
          } else {
            bail(`unsupported-root-expression:${rootExpr.type}`);
          }

          const referenced = new Set<string>();
          for (const f of ctx.fields) collectReferencedIdents(f.expr, referenced);
          if (getTemplateKeyExpr) collectReferencedIdents(getTemplateKeyExpr, referenced);
          if (ctx.nativeIdExpr) collectReferencedIdents(ctx.nativeIdExpr, referenced);
          if (ctx.testIdExpr) collectReferencedIdents(ctx.testIdExpr, referenced);
          for (const p of ctx.pressEntries) collectReferencedIdents(p.body, referenced);
          for (const lp of ctx.longPressEntries) collectReferencedIdents(lp.body, referenced);
          for (const pi of ctx.pressInEntries) collectReferencedIdents(pi.body, referenced);
          for (const po of ctx.pressOutEntries) collectReferencedIdents(po.body, referenced);
          referenced.delete(ctx.itemAliasVar);
          referenced.delete(ctx.indexAliasVar);

          const programScope = ns.programPath.scope;
          let capturesLocalScope =
            ctx.pressEntries.length > 0 ||
            ctx.longPressEntries.length > 0 ||
            ctx.pressInEntries.length > 0 ||
            ctx.pressOutEntries.length > 0 ||
            ctx.islandEntries.length > 0;
          for (const ident of referenced) {
            if (!isModuleScopedOrGlobal(ident, path.scope, programScope)) {
              capturesLocalScope = true;
              break;
            }
          }

          const templatesAst = jsValueToAst(templates, t);
          const extractProps = ctx.fields.map((f) =>
            t.objectProperty(t.identifier(f.key), f.expr),
          );
          const extractFnAst = t.arrowFunctionExpression(
            [t.identifier(ctx.itemAliasVar), t.identifier(ctx.indexAliasVar)],
            t.objectExpression(extractProps),
          );

          const buildConfigProps = (templatesRefAst: BabelNode): BabelNode[] => {
            const props: BabelNode[] = [
              t.objectProperty(t.identifier('templates'), templatesRefAst),
              t.objectProperty(t.identifier('extractFields'), extractFnAst),
            ];
            if (getTemplateKeyExpr) {
              props.push(
                t.objectProperty(
                  t.identifier('getTemplateKey'),
                  t.arrowFunctionExpression(
                    [t.identifier(ctx.itemAliasVar), t.identifier(ctx.indexAliasVar)],
                    getTemplateKeyExpr,
                  ),
                ),
              );
            }
            if (ctx.nativeIdPrefix != null) {
              props.push(
                t.objectProperty(
                  t.identifier('nativeIdPrefix'),
                  t.stringLiteral(ctx.nativeIdPrefix),
                ),
              );
            } else if (ctx.nativeIdExpr) {
              props.push(
                t.objectProperty(
                  t.identifier('getNativeId'),
                  t.arrowFunctionExpression(
                    [t.identifier(ctx.itemAliasVar), t.identifier(ctx.indexAliasVar)],
                    ctx.nativeIdExpr,
                  ),
                ),
              );
            }
            if (ctx.testIdExpr) {
              props.push(
                t.objectProperty(
                  t.identifier('getTestId'),
                  t.arrowFunctionExpression(
                    [t.identifier(ctx.itemAliasVar), t.identifier(ctx.indexAliasVar)],
                    ctx.testIdExpr,
                  ),
                ),
              );
            }
            if (ctx.pressEntries.length > 0) {
              props.push(
                t.objectProperty(
                  t.identifier('onPress'),
                  buildActionDispatcher(ctx.pressEntries, ctx),
                ),
              );
            }
            if (ctx.longPressEntries.length > 0) {
              props.push(
                t.objectProperty(
                  t.identifier('onLongPress'),
                  buildActionDispatcher(ctx.longPressEntries, ctx),
                ),
              );
            }
            if (ctx.pressInEntries.length > 0) {
              props.push(
                t.objectProperty(
                  t.identifier('onPressIn'),
                  buildActionDispatcher(ctx.pressInEntries, ctx),
                ),
              );
            }
            if (ctx.pressOutEntries.length > 0) {
              props.push(
                t.objectProperty(
                  t.identifier('onPressOut'),
                  buildActionDispatcher(ctx.pressOutEntries, ctx),
                ),
              );
            }
            if (ctx.islandEntries.length > 0) {
              const idVar = '__nid';
              const stmts: BabelNode[] = ctx.islandEntries.map((entry) =>
                t.ifStatement(
                  t.binaryExpression('===', t.identifier(idVar), t.stringLiteral(entry.islandId)),
                  t.blockStatement([t.returnStatement(entry.jsxNode)]),
                ),
              );
              stmts.push(t.returnStatement(t.nullLiteral()));
              const paramObj = t.objectPattern([
                t.objectProperty(t.identifier('islandId'), t.identifier(idVar), false, false),
                t.objectProperty(
                  t.identifier('item'),
                  t.identifier(ctx.itemAliasVar),
                  false,
                  false,
                ),
                t.objectProperty(
                  t.identifier('index'),
                  t.identifier(ctx.indexAliasVar),
                  false,
                  false,
                ),
              ]);
              props.push(
                t.objectProperty(
                  t.identifier('renderIsland'),
                  t.arrowFunctionExpression([paramObj], t.blockStatement(stmts)),
                ),
              );
            }
            return props;
          };

          let propValueAst: BabelNode;
          if (!capturesLocalScope) {
            const hoistedId = programScope.generateUidIdentifier('nitroTemplate');
            const configObj = t.objectExpression(buildConfigProps(templatesAst));
            ns.hoistedDecls.push(
              t.variableDeclaration('const', [t.variableDeclarator(hoistedId, configObj)]),
            );
            propValueAst = hoistedId;
          } else {
            const hoistedTplId = programScope.generateUidIdentifier('nitroTemplates');
            ns.hoistedDecls.push(
              t.variableDeclaration('const', [t.variableDeclarator(hoistedTplId, templatesAst)]),
            );
            propValueAst = t.objectExpression(buildConfigProps(hoistedTplId));
          }

          attrs.push(
            t.jsxAttribute(
              t.jsxIdentifier('nativeTemplate'),
              t.jsxExpressionContainer(propValueAst),
            ),
          );

          report({
            compiled: true,
            templateKeys: Object.keys(templates),
            fieldCount: ctx.fields.length,
            ...(ctx.islandEntries.length > 0
              ? {islandIds: ctx.islandEntries.map((e) => e.islandId)}
              : {}),
          });
        } catch (err) {
          if (err instanceof BailoutError) {
            report({compiled: false, reason: err.reason});
            return;
          }
          throw err;
        }
      },
    },
  };
}

export default nitroListBabelPlugin;
