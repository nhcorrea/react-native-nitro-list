/**
 * `@nhcorrea/react-native-nitro-list/babel`
 *
 * Opt-in, zero-dependency Babel AST compiler plugin for NitroList v3.
 *
 * Lowers pure declarative `<View>` / `<Text>` / `<Image>` / `<Pressable>` / `<TouchableOpacity>`
 * `renderItem` trees inside `<NitroList />` into a zero-JS `nativeTemplate` prop at build time,
 * while keeping the original `renderItem` intact as an automatic runtime fallback.
 *
 * Strict automatic bailout: any hook, custom component, spread prop, ref, nested `<Text>`,
 * unsupported style property, or dynamic non-declarative child bails out silently with zero
 * behavioral divergence.
 *
 * Usage (`babel.config.js`):
 * ```js
 * module.exports = {
 *   presets: ['module:@react-native/babel-preset'],
 *   plugins: ['@nhcorrea/react-native-nitro-list/babel'],
 * };
 * ```
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface NitroListBabelCompileReport {
  filename?: string;
  compiled: boolean;
  reason?: string;
  templateKeys?: string[];
  fieldCount?: number;
}

export interface NitroListBabelPluginOptions {
  /** Enable or disable template lowering (default: `true`). */
  enabled?: boolean;
  /** Log compilation and bailout diagnostics during bundling (default: `false`). */
  debug?: boolean;
  /** Package specifiers recognized as NitroList exports (default: `['@nhcorrea/react-native-nitro-list']`). */
  importSources?: string[];
  /** Optional hook invoked for every analyzed `<NitroList />` element. */
  onReport?: (report: NitroListBabelCompileReport) => void;
}

interface BabelNode {
  type: string;
  [key: string]: any;
}

interface BabelScope {
  getBinding(name: string): {
    path: BabelPath;
    constant: boolean;
    scope: BabelScope;
  } | undefined;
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

type PrimitiveTag = 'View' | 'Text' | 'Image' | 'Pressable' | 'TouchableOpacity';

interface DynamicField {
  key: string;
  expr: BabelNode;
}

interface PressEntry {
  action: string;
  body: BabelNode;
}

interface LoweringContext {
  t: Record<string, (...args: any[]) => any>;
  rnPrimitives: Map<string, PrimitiveTag>;
  styleSheets: Map<string, Map<string, BabelNode>>;
  itemVar: string | null;
  indexVar: string | null;
  infoVar: string | null;
  dataIdentName: string | null;
  itemAliasVar: string;
  indexAliasVar: string;
  fields: DynamicField[];
  pressEntries: PressEntry[];
  nativeIdExpr: BabelNode | null;
  nativeIdPrefix: string | null;
  testIdExpr: BabelNode | null;
  nextFieldId: number;
  nextPressId: number;
}

const DEFAULT_IMPORT_SOURCES = ['@nhcorrea/react-native-nitro-list'];

const SUPPORTED_ALIGNS = new Set(['flex-start', 'center', 'flex-end', 'stretch']);
const SUPPORTED_RESIZE_MODES = new Set(['cover', 'contain', 'stretch']);

const BOX_STYLE_KEYS = new Set([
  'flexDirection',
  'backgroundColor',
  'borderRadius',
  'borderWidth',
  'borderColor',
  'borderBottomWidth',
  'borderBottomColor',
  'padding',
  'paddingHorizontal',
  'paddingVertical',
  'marginTop',
  'marginBottom',
  'gap',
  'width',
  'height',
  'maxWidth',
  'flex',
  'flexShrink',
  'alignItems',
  'alignSelf',
]);

const TEXT_STYLE_KEYS = new Set([
  'fontSize',
  'fontWeight',
  'lineHeight',
  'color',
  'flex',
  'flexShrink',
  'marginTop',
  'marginBottom',
]);

const IMAGE_STYLE_KEYS = new Set([
  'width',
  'height',
  'aspectRatio',
  'borderRadius',
  'borderWidth',
  'borderColor',
  'backgroundColor',
  'flex',
  'flexShrink',
  'marginTop',
  'marginBottom',
  'resizeMode',
]);

const DYNAMIC_STYLE_KEYS_BY_KIND: Record<'box' | 'text' | 'image', Set<string>> = {
  box: new Set(['backgroundColor', 'alignSelf']),
  text: new Set(['color']),
  image: new Set(['aspectRatio']),
};

const BOX_ALLOWED_PROPS = new Set(['style', 'nativeID', 'testID', 'collapsable', 'key']);
const PRESSABLE_ALLOWED_PROPS = new Set([
  'style',
  'nativeID',
  'testID',
  'collapsable',
  'key',
  'onPress',
]);
const TEXT_ALLOWED_PROPS = new Set(['style', 'numberOfLines', 'nativeID', 'testID', 'key']);
const IMAGE_ALLOWED_PROPS = new Set([
  'style',
  'source',
  'resizeMode',
  'fadeDuration',
  'nativeID',
  'testID',
  'key',
]);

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

function evalStaticNumber(raw: BabelNode | null | undefined): number | null {
  const node = unwrapTS(raw);
  if (!node) return null;
  if (node.type === 'NumericLiteral') return node.value;
  if (
    node.type === 'UnaryExpression' &&
    (node.operator === '-' || node.operator === '+') &&
    node.argument?.type === 'NumericLiteral'
  ) {
    return node.operator === '-' ? -node.argument.value : node.argument.value;
  }
  if (
    node.type === 'BinaryExpression' &&
    (node.operator === '/' || node.operator === '*' || node.operator === '+' || node.operator === '-')
  ) {
    const l = evalStaticNumber(node.left);
    const r = evalStaticNumber(node.right);
    if (l == null || r == null) return null;
    if (node.operator === '/' && r !== 0) return l / r;
    if (node.operator === '*') return l * r;
    if (node.operator === '+') return l + r;
    if (node.operator === '-') return l - r;
  }
  return null;
}

function evalStaticString(raw: BabelNode | null | undefined): string | null {
  const node = unwrapTS(raw);
  if (!node) return null;
  if (node.type === 'StringLiteral') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0].value.cooked ?? node.quasis[0].value.raw;
  }
  return null;
}

function normalizeFontWeight(raw: BabelNode): string | null {
  const str = evalStaticString(raw);
  if (str != null) {
    if (str === 'normal' || str === '400') return 'normal';
    if (str === '500' || str === '600' || str === '700' || str === 'bold') return str;
    return null;
  }
  const num = evalStaticNumber(raw);
  if (num === 400) return 'normal';
  if (num === 500 || num === 600 || num === 700) return String(num);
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

    // Rewrite `info.item` / `info.index` when param was `(info) => ...`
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
        const sa = evalStaticString(a);
        const sb = evalStaticString(b);
        const na = evalStaticNumber(a);
        const nb = evalStaticNumber(b);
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
): void {
  const allowlist =
    kind === 'box' ? BOX_STYLE_KEYS : kind === 'text' ? TEXT_STYLE_KEYS : IMAGE_STYLE_KEYS;
  const dynamicAllowed = DYNAMIC_STYLE_KEYS_BY_KIND[kind];

  for (const [key, rawVal] of styleMap.entries()) {
    if (!allowlist.has(key)) {
      bail(`unsupported-style:${key}`);
    }
    const val = unwrapTS(rawVal)!;

    if (key === 'flexDirection') {
      const dir = evalStaticString(val);
      if (dir === 'row') out.type = 'row';
      else if (dir === 'column') out.type = 'column';
      else bail(`unsupported-flex-direction:${dir ?? val.type}`);
      continue;
    }

    if (key === 'maxWidth') {
      const str = evalStaticString(val);
      if (str != null && str.endsWith('%')) {
        const pct = Number(str.slice(0, -1));
        if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
          out.maxWidthPercent = pct / 100;
          continue;
        }
      }
      bail('unsupported-style:maxWidth');
    }

    if (key === 'fontWeight') {
      const fw = normalizeFontWeight(val);
      if (!fw) bail('unsupported-style:fontWeight');
      out.fontWeight = fw;
      continue;
    }

    if (key === 'resizeMode') {
      const rm = evalStaticString(val);
      if (!rm || !SUPPORTED_RESIZE_MODES.has(rm)) bail(`unsupported-resize-mode:${rm ?? val.type}`);
      out.resizeMode = rm;
      continue;
    }

    if (key === 'alignItems') {
      const ai = evalStaticString(val);
      if (!ai || !SUPPORTED_ALIGNS.has(ai)) bail(`unsupported-align-items:${ai ?? val.type}`);
      out.alignItems = ai;
      continue;
    }

    if (key === 'alignSelf') {
      const as = evalStaticString(val);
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
      const bg = evalStaticString(val);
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
      const col = evalStaticString(val);
      if (col != null) {
        out.color = col;
      } else if (dynamicAllowed.has(key)) {
        out.colorField = registerField(ctx, val);
      } else {
        bail('unsupported-dynamic-style:color');
      }
      continue;
    }

    if (key === 'borderColor' || key === 'borderBottomColor') {
      const col = evalStaticString(val);
      if (col == null) bail(`unsupported-dynamic-style:${key}`);
      out[key] = col;
      continue;
    }

    if (key === 'aspectRatio') {
      const num = evalStaticNumber(val);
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
    const num = evalStaticNumber(val);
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
      // Fast-path: `${'prefix-'}${index}` or `prefix-${index}` -> nativeIdPrefix!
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

function lowerJsxElement(node: BabelNode, isRoot: boolean, ctx: LoweringContext): Record<string, any> {
  if (node.type !== 'JSXElement') {
    bail(`unsupported-jsx-node:${node.type}`);
  }
  const opening = node.openingElement;
  if (opening.name?.type !== 'JSXIdentifier') {
    bail(`unsupported-jsx-tag:${opening.name?.type}`);
  }
  const tagName: string = opening.name.name;
  const primitive = ctx.rnPrimitives.get(tagName);
  if (!primitive) {
    bail(`unsupported-component:${tagName}`);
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
          : IMAGE_ALLOWED_PROPS;

  for (const attr of attrs) {
    if (!allowedProps.has(attr.name.name)) {
      bail(`unsupported-prop:${primitive}.${attr.name.name}`);
    }
  }

  lowerNativeIdAndTestId(attrs, isRoot, ctx);

  // Resolve style map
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
      const ml = evalStaticNumber(numLinesAttr.value.expression);
      if (ml == null || ml < 0 || !Number.isInteger(ml)) bail('unsupported-number-of-lines');
      if (ml > 0) out.maxLines = ml;
    }

    // Lower text children (static string, single expression, or mixed template literal)
    const parts: Array<{kind: 'str'; value: string} | {kind: 'expr'; node: BabelNode}> = [];
    for (const child of node.children ?? []) {
      if (child.type === 'JSXText') {
        const cleaned = child.value.replace(/\r?\n\s*/g, ' ');
        if (cleaned.trim().length > 0 || (node.children.length === 1 && cleaned.length > 0)) {
          parts.push({kind: 'str', value: node.children.length === 1 ? child.value : cleaned});
        }
      } else if (child.type === 'JSXExpressionContainer') {
        if (child.expression.type === 'JSXEmptyExpression') continue;
        const inner = unwrapTS(child.expression)!;
        const staticStr = evalStaticString(inner);
        const staticNum = evalStaticNumber(inner);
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

    if (parts.length === 0) {
      out.text = '';
    } else if (parts.every((p) => p.kind === 'str')) {
      out.text = parts.map((p) => (p as {kind: 'str'; value: string}).value).join('');
    } else if (parts.length === 1 && parts[0]!.kind === 'expr') {
      out.textField = registerField(ctx, parts[0]!.node);
    } else {
      // Combine mixed static/dynamic text parts into a TemplateLiteral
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
      out.textField = registerField(ctx, t.templateLiteral(quasis, exprs));
    }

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
            ? evalStaticString(resizeAttr.value.expression)
            : null;
      if (!rm || !SUPPORTED_RESIZE_MODES.has(rm)) bail(`unsupported-resize-mode:${rm ?? 'dynamic'}`);
      out.resizeMode = rm;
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
    const staticUri = evalStaticString(uriVal);
    if (staticUri != null) {
      out.uri = staticUri;
    } else {
      out.uriField = registerField(ctx, uriVal);
    }

    return out;
  }

  // Container: View / Pressable / TouchableOpacity
  const out: Record<string, any> = {type: 'column'};
  applyStylesToTemplateNode('box', styleMap, out, ctx);

  if (primitive === 'Pressable' || primitive === 'TouchableOpacity') {
    const pressAttr = extractJsxAttr(attrs, 'onPress');
    if (pressAttr) {
      if (pressAttr.value?.type !== 'JSXExpressionContainer') bail('unsupported-on-press');
      const fn = unwrapTS(pressAttr.value.expression)!;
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
      const rewrittenBody = rewriteItemAndIndex(fn.body, ctx, itemLookup);
      const action = `p${ctx.nextPressId++}`;
      out.pressAction = action;
      ctx.pressEntries.push({action, body: rewrittenBody});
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
  if (!binding) return true; // global (Math, String, Number, etc.)
  return binding.scope === programScope;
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
          const nitroListNames = new Set<string>();
          const rnPrimitives = new Map<string, PrimitiveTag>();
          const styleSheetNames = new Set<string>();
          const memoNames = new Set<string>();
          const useCallbackNames = new Set<string>();
          const styleSheets = new Map<string, Map<string, BabelNode>>();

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

          // Collect top-level `const styles = StyleSheet.create({ ... })`
          for (const stmt of body) {
            const decl =
              stmt.type === 'VariableDeclaration'
                ? stmt
                : stmt.type === 'ExportNamedDeclaration' && stmt.declaration?.type === 'VariableDeclaration'
                  ? stmt.declaration
                  : null;
            if (!decl) continue;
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
              }
            }
          }

          (state as any).__nitroState = {
            opts,
            programPath,
            nitroListNames,
            rnPrimitives,
            memoNames,
            useCallbackNames,
            styleSheets,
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
          const full: NitroListBabelCompileReport = {filename, ...r};
          if (ns.opts.onReport) ns.opts.onReport(full);
          if (ns.opts.debug) {
            // eslint-disable-next-line no-console
            console.log(
              `[nitro-list/babel] ${filename ?? '<anon>'}: ${
                full.compiled ? `compiled (${full.templateKeys?.join(',')}, ${full.fieldCount} fields)` : `bailout (${full.reason})`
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

          // Optional 1-level pure leaf component inlining: `renderItem={({item}) => <PostCard item={item} />}`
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
            styleSheets: ns.styleSheets,
            itemVar,
            indexVar,
            infoVar,
            dataIdentName,
            itemAliasVar: '__ni',
            indexAliasVar: '__nx',
            fields: [],
            pressEntries: [],
            nativeIdExpr: null,
            nativeIdPrefix: null,
            testIdExpr: null,
            nextFieldId: 0,
            nextPressId: 0,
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

          // Check whether any generated expression captures component-local bindings (non-module scope)
          const referenced = new Set<string>();
          for (const f of ctx.fields) collectReferencedIdents(f.expr, referenced);
          if (getTemplateKeyExpr) collectReferencedIdents(getTemplateKeyExpr, referenced);
          if (ctx.nativeIdExpr) collectReferencedIdents(ctx.nativeIdExpr, referenced);
          if (ctx.testIdExpr) collectReferencedIdents(ctx.testIdExpr, referenced);
          for (const p of ctx.pressEntries) collectReferencedIdents(p.body, referenced);
          referenced.delete(ctx.itemAliasVar);
          referenced.delete(ctx.indexAliasVar);

          const programScope = ns.programPath.scope;
          let capturesLocalScope = ctx.pressEntries.length > 0;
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
              const actVar = '__na';
              const stmts: BabelNode[] = ctx.pressEntries.map((entry) => {
                const bodyStmt =
                  entry.body.type === 'BlockStatement'
                    ? entry.body
                    : t.blockStatement([t.expressionStatement(entry.body)]);
                return t.ifStatement(
                  t.binaryExpression('===', t.identifier(actVar), t.stringLiteral(entry.action)),
                  bodyStmt,
                );
              });
              props.push(
                t.objectProperty(
                  t.identifier('onPress'),
                  t.arrowFunctionExpression(
                    [t.identifier(ctx.indexAliasVar), t.identifier(actVar)],
                    t.blockStatement(stmts),
                  ),
                ),
              );
            }
            return props;
          };

          let propValueAst: BabelNode;
          if (!capturesLocalScope) {
            // Pure module-level config: hoist entire nativeTemplate config for 100% referential stability!
            const hoistedId = programScope.generateUidIdentifier('nitroTemplate');
            const configObj = t.objectExpression(buildConfigProps(templatesAst));
            ns.hoistedDecls.push(
              t.variableDeclaration('const', [t.variableDeclarator(hoistedId, configObj)]),
            );
            propValueAst = hoistedId;
          } else {
            // Hoist static templates schema to module level; keep closure-capturing extractors inline.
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
