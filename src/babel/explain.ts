/**
 * Human-readable diagnostic hints for `@nhcorrea/react-native-nitro-list/babel` bailouts
 * (inspired by Nitro UI `createTextRendererHint.ts` owner-attributed actionable diagnostics).
 */

export interface NitroListExplainHint {
  code: string;
  suggestion: string;
}

export function buildBailoutHint(reason: string): string {
  if (reason.startsWith('unsupported-component:')) {
    const comp = reason.slice('unsupported-component:'.length);
    return `Wrap <${comp} /> inside <NitroList.Island id="${comp.toLowerCase()}" hydrate="onSettle" style={{width, height}}> (or enable Babel option autoIslands: true) so the rest of the row still compiles natively.`;
  }
  if (reason.startsWith('unsupported-style:')) {
    const key = reason.slice('unsupported-style:'.length);
    return `Style "${key}" is not supported natively in canvas cells. Remove it, approximate it with supported box/text/shadow/gradient props, or isolate that subtree in <NitroList.Island>.`;
  }
  if (reason.startsWith('unsupported-dynamic-style:')) {
    const key = reason.slice('unsupported-dynamic-style:'.length);
    return `Dynamic "${key}" requires static layout values. Use static "${key}" or split into two static conditional templates (e.g., item.flag ? <CardA /> : <CardB />).`;
  }
  if (reason.startsWith('unsupported-prop:')) {
    const prop = reason.slice('unsupported-prop:'.length);
    return `Prop "${prop}" cannot run on the native UI thread. Remove it for native templates or move that interactive widget into <NitroList.Island>.`;
  }
  if (reason === 'non-declarative-render-item-body') {
    return 'Move hooks/state out of renderItem into a <NitroList.Island> child, or return a single declarative JSX expression so Babel can lower the row to native canvas.';
  }
  if (reason === 'spread-prop' || reason === 'spread-props-on-list') {
    return 'Pass explicit JSX props instead of {...spread} so the compiler can statically verify every bound field.';
  }
  if (reason === 'explicit-native-template') {
    return 'Already using an explicit nativeTemplate prop — no Babel compilation needed.';
  }
  if (reason === 'opt-out-pragma') {
    return 'Skipped due to @nitro-list-no-compile pragma.';
  }
  if (reason.startsWith('nested-text-child:')) {
    return 'Only text, expressions, and nested <Text>/<NitroList.Text> spans are allowed inside <Text>. Move layout Views out of <Text>.';
  }
  if (reason === 'unsupported-on-press-item-capture') {
    return 'Pass data={myArray} as a plain identifier on <NitroList /> so onPress handlers can look up item[index] natively.';
  }
  return `Review bailout "${reason}" or wrap dynamic subtrees in <NitroList.Island>.`;
}
