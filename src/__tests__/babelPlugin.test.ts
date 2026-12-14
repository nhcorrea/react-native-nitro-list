import {describe, expect, it} from '@jest/globals';
import {transformSync} from '@babel/core';
import nitroListBabelPlugin, {
  type NitroListBabelCompileReport,
  type NitroListBabelPluginOptions,
} from '../babel';
import {
  compileNativeTemplate,
  packNativeTemplateChunk,
  type NativeTemplateConfig,
} from '../nativeTemplate';

function transformWithPlugin(
  code: string,
  options?: Omit<NitroListBabelPluginOptions, 'onReport'>,
): {code: string; reports: NitroListBabelCompileReport[]} {
  const reports: NitroListBabelCompileReport[] = [];
  const res = transformSync(code, {
    filename: 'TestScreen.tsx',
    babelrc: false,
    configFile: false,
    parserOpts: {
      plugins: ['jsx', 'typescript'],
    },
    plugins: [
      [
        nitroListBabelPlugin,
        {
          ...options,
          onReport: (r: NitroListBabelCompileReport) => reports.push(r),
        },
      ],
    ],
  });
  return {code: res?.code ?? '', reports};
}

function evalHoistedConfig<T>(code: string, extraScope: Record<string, unknown> = {}): NativeTemplateConfig<T> {
  // Compile JSX away so we can execute the module and inspect the injected nativeTemplate prop
  const compiled = transformSync(code, {
    filename: 'EvalScreen.tsx',
    babelrc: false,
    configFile: false,
    presets: [
      ['@babel/preset-react', {runtime: 'classic'}],
      '@babel/preset-typescript',
    ],
  });
  let capturedTemplate: NativeTemplateConfig<T> | undefined;
  const React = {
    createElement: (type: unknown, props: Record<string, unknown> | null) => {
      if (type === 'NitroListMock' && props && 'nativeTemplate' in props) {
        capturedTemplate = props.nativeTemplate as NativeTemplateConfig<T>;
      }
      return {type, props};
    },
    memo: (fn: unknown) => fn,
    useCallback: (fn: unknown) => fn,
  };
  const rn = {
    View: 'View',
    Text: 'Text',
    Image: 'Image',
    Pressable: 'Pressable',
    TouchableOpacity: 'TouchableOpacity',
    StyleSheet: {create: <S,>(s: S) => s},
  };
  const body = (compiled?.code ?? '')
    .replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
    .replace(/export\s+default\s+/g, '')
    .replace(/export\s+/g, '');
  const scopeKeys = Object.keys(extraScope);
  const fn = new Function(
    'React',
    'memo',
    'useCallback',
    'NitroList',
    'View',
    'Text',
    'Image',
    'Pressable',
    'TouchableOpacity',
    'StyleSheet',
    ...scopeKeys,
    `${body}\nreturn typeof Screen === 'function' ? Screen() : null;`,
  );
  fn(
    React,
    React.memo,
    React.useCallback,
    'NitroListMock',
    rn.View,
    rn.Text,
    rn.Image,
    rn.Pressable,
    rn.TouchableOpacity,
    rn.StyleSheet,
    ...scopeKeys.map((k) => extraScope[k]),
  );
  if (!capturedTemplate) {
    throw new Error('Expected nativeTemplate prop to be injected');
  }
  return capturedTemplate;
}

describe('@nhcorrea/react-native-nitro-list/babel', () => {
  it('compiles a Feed card with StyleSheet, Image, Text, numberOfLines, nativeIdPrefix, and testID and packs cleanly', () => {
    const src = `
      import React from 'react';
      import {View, Text, Image, StyleSheet} from 'react-native';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';

      const styles = StyleSheet.create({
        card: {backgroundColor: '#ffffff', paddingHorizontal: 16, paddingVertical: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: '#e3e8ee'},
        header: {flexDirection: 'row', alignItems: 'center', gap: 10},
        avatar: {width: 40, height: 40, borderRadius: 20, backgroundColor: '#d6dde4'},
        name: {fontSize: 15, fontWeight: '600', color: '#14232f'},
        body: {fontSize: 15, lineHeight: 21, color: '#22313d'},
      });

      function Screen() {
        return (
          <NitroList
            data={items}
            estimatedItemSize={120}
            renderItem={({item, index}) => (
              <View nativeID={\`feed-\${index}\`} testID={item.id} collapsable={false} style={styles.card}>
                <View style={styles.header}>
                  <Image source={{uri: item.avatar}} resizeMode="cover" fadeDuration={0} style={styles.avatar} />
                  <Text style={styles.name}>{item.name}</Text>
                </View>
                <Text style={styles.body} numberOfLines={3}>{item.text}</Text>
              </View>
            )}
          />
        );
      }
    `;

    const {code, reports} = transformWithPlugin(src);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({compiled: true, templateKeys: ['default'], fieldCount: 3});
    // Hoisted to module top-level for zero per-render allocations
    expect(code).toContain('const _nitroTemplate =');
    expect(code).toContain('nativeTemplate={_nitroTemplate}');
    // Original renderItem is preserved intact as fallback
    expect(code).toContain('renderItem={({');

    type FeedItem = {id: string; avatar: string; name: string; text: string};
    const sampleItems: FeedItem[] = [
      {id: 'p1', avatar: 'https://cdn/a.jpg', name: 'Ada', text: 'Hello Nitro v3'},
      {id: 'p2', avatar: 'https://cdn/b.jpg', name: 'Grace', text: 'Zero JS scroll'},
    ];
    const tpl = evalHoistedConfig<FeedItem>(code, {items: sampleItems});
    expect(tpl.nativeIdPrefix).toBe('feed-');
    expect(tpl.getTestId?.(sampleItems[0]!, 0)).toBe('p1');
    expect(tpl.templates.default).toMatchObject({
      type: 'column',
      backgroundColor: '#ffffff',
      paddingHorizontal: 16,
      paddingVertical: 12,
      gap: 8,
      borderBottomWidth: 1,
      borderBottomColor: '#e3e8ee',
    });

    // End-to-end runtime compatibility check with compileNativeTemplate + packNativeTemplateChunk!
    const compiled = compileNativeTemplate(tpl);
    const buf = packNativeTemplateChunk(sampleItems, 0, sampleItems.length, compiled, tpl);
    const dv = new DataView(buf);
    expect(dv.getInt32(0, true)).toBe(2);
    expect(compiled.stringFields.length).toBeGreaterThanOrEqual(4); // avatar, name, text, testId
  });

  it('lowers conditional chat bubble styles (backgroundColorField, alignSelfField, maxWidthPercent)', () => {
    const src = `
      import React from 'react';
      import {View, Text, StyleSheet} from 'react-native';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';

      const styles = StyleSheet.create({
        row: {backgroundColor: '#ffffff', paddingHorizontal: 12, paddingVertical: 4},
        bubble: {maxWidth: '78%', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8},
        mine: {alignSelf: 'flex-end', backgroundColor: '#cfe9dc'},
        theirs: {alignSelf: 'flex-start', backgroundColor: '#e8edf2'},
        msg: {fontSize: 15, lineHeight: 21, color: '#14232f'},
      });

      function Screen() {
        return (
          <NitroList
            data={msgs}
            estimatedItemSize={60}
            renderItem={({item}) => (
              <View style={styles.row}>
                <View style={[styles.bubble, item.mine ? styles.mine : styles.theirs]}>
                  <Text style={styles.msg}>{item.text}</Text>
                </View>
              </View>
            )}
          />
        );
      }
    `;

    const {code, reports} = transformWithPlugin(src);
    expect(reports[0]).toMatchObject({compiled: true, templateKeys: ['default'], fieldCount: 3});

    type Msg = {mine: boolean; text: string};
    const msgs: Msg[] = [
      {mine: true, text: 'Oi!'},
      {mine: false, text: 'Tudo bem?'},
    ];
    const tpl = evalHoistedConfig<Msg>(code, {msgs});
    const bubble = (tpl.templates.default as {children?: Array<Record<string, unknown>>}).children![0]!;
    expect(bubble.maxWidthPercent).toBeCloseTo(0.78);
    expect(typeof bubble.alignSelfField).toBe('string');
    expect(typeof bubble.backgroundColorField).toBe('string');

    const mineFields = tpl.extractFields(msgs[0]!, 0);
    const theirsFields = tpl.extractFields(msgs[1]!, 1);
    expect(mineFields[bubble.alignSelfField as string]).toBe('flex-end');
    expect(mineFields[bubble.backgroundColorField as string]).toBe('#cfe9dc');
    expect(theirsFields[bubble.alignSelfField as string]).toBe('flex-start');
    expect(theirsFields[bubble.backgroundColorField as string]).toBe('#e8edf2');
  });

  it('lowers conditional children (ternary & &&) into visibleField and dynamic image aspectRatioField', () => {
    const src = `
      import React from 'react';
      import {View, Text, Image, StyleSheet} from 'react-native';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';

      const styles = StyleSheet.create({
        card: {padding: 12},
        photo: {borderRadius: 10, backgroundColor: '#eee'},
        badge: {width: 8, height: 8, borderRadius: 4, backgroundColor: '#ff0000'},
      });

      function Screen() {
        return (
          <NitroList
            data={items}
            estimatedItemSize={150}
            renderItem={({item}) => (
              <View style={styles.card}>
                <Text>{item.title}</Text>
                {item.unread && <View style={styles.badge} />}
                {item.photo ? (
                  <Image source={{uri: item.photo}} style={[styles.photo, {aspectRatio: item.aspect}]} />
                ) : null}
              </View>
            )}
          />
        );
      }
    `;

    const {code, reports} = transformWithPlugin(src);
    expect(reports[0]?.compiled).toBe(true);
    type Row = {title: string; unread: boolean; photo: string | null; aspect: number};
    const items: Row[] = [
      {title: 'A', unread: true, photo: 'https://cdn/1.jpg', aspect: 1.5},
      {title: 'B', unread: false, photo: null, aspect: 1},
    ];
    const tpl = evalHoistedConfig<Row>(code, {items});
    const children = (tpl.templates.default as {children?: Array<Record<string, unknown>>}).children!;
    expect(children).toHaveLength(3);
    const badgeVis = children[1]!.visibleField as string;
    const photoVis = children[2]!.visibleField as string;
    const photoAr = children[2]!.aspectRatioField as string;
    expect(tpl.extractFields(items[0]!, 0)[badgeVis]).toBe(1);
    expect(tpl.extractFields(items[1]!, 1)[badgeVis]).toBe(0);
    expect(tpl.extractFields(items[0]!, 0)[photoVis]).toBe(1);
    expect(tpl.extractFields(items[1]!, 1)[photoVis]).toBe(0);
    expect(tpl.extractFields(items[0]!, 0)[photoAr]).toBe(1.5);
  });

  it('lowers top-level conditional renderItem into multi-template map with getTemplateKey', () => {
    const src = `
      import React from 'react';
      import {View, Text, Image} from 'react-native';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';

      function Screen() {
        return (
          <NitroList
            data={items}
            estimatedItemSize={100}
            renderItem={({item}) =>
              item.kind === 'photo' ? (
                <View style={{padding: 8}}>
                  <Image source={{uri: item.url}} style={{height: 180}} />
                </View>
              ) : (
                <View style={{padding: 12}}>
                  <Text style={{fontSize: 16}}>{item.title}</Text>
                </View>
              )
            }
          />
        );
      }
    `;
    const {code, reports} = transformWithPlugin(src);
    expect(reports[0]).toMatchObject({compiled: true, templateKeys: ['t0', 't1']});
    type Row = {kind: 'photo' | 'text'; url?: string; title?: string};
    const tpl = evalHoistedConfig<Row>(code, {items: []});
    expect(tpl.getTemplateKey?.({kind: 'photo'}, 0)).toBe('t0');
    expect(tpl.getTemplateKey?.({kind: 'text'}, 1)).toBe('t1');
    const compiled = compileNativeTemplate(tpl);
    expect(compiled.templateIndexByKey.size).toBe(2);
  });

  it('inlines pure memoized leaf components and unwraps useCallback renderItem', () => {
    const src = `
      import React, {memo, useCallback} from 'react';
      import {View, Text} from 'react-native';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';

      const RowCard = memo(function RowCard({item}) {
        return (
          <View style={{padding: 10}}>
            <Text style={{fontSize: 14, fontWeight: 'bold'}}>{item.label}</Text>
          </View>
        );
      });

      function Screen() {
        const renderItem = useCallback(({item}) => <RowCard item={item} />, []);
        return <NitroList data={items} estimatedItemSize={50} renderItem={renderItem} />;
      }
    `;
    const {code, reports} = transformWithPlugin(src);
    expect(reports[0]).toMatchObject({compiled: true, templateKeys: ['default'], fieldCount: 1});
    const tpl = evalHoistedConfig<{label: string}>(code, {items: [{label: 'Nitro'}]});
    expect(tpl.extractFields({label: 'Nitro'}, 0)).toEqual({f0: 'Nitro'});
  });

  it('lowers Pressable/TouchableOpacity onPress with item lookup from data identifier', () => {
    const src = `
      import React from 'react';
      import {Pressable, Text} from 'react-native';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';

      function Screen() {
        return (
          <NitroList
            data={items}
            estimatedItemSize={50}
            renderItem={({item, index}) => (
              <Pressable style={{padding: 12}} onPress={() => onSelect(item.id, index)}>
                <Text>{item.title}</Text>
              </Pressable>
            )}
          />
        );
      }
    `;
    const {code, reports} = transformWithPlugin(src);
    expect(reports[0]?.compiled).toBe(true);
    const pressed: Array<[string, number]> = [];
    const items = [
      {id: 'a', title: 'First'},
      {id: 'b', title: 'Second'},
    ];
    const tpl = evalHoistedConfig<(typeof items)[number]>(code, {
      items,
      onSelect: (id: string, idx: number) => pressed.push([id, idx]),
    });
    expect(tpl.templates.default.pressAction).toBe('p0');
    tpl.onPress?.(1, 'p0');
    expect(pressed).toEqual([['b', 1]]);
  });

  it('supports mixed text interpolation, non-destructured info param, and aliased imports', () => {
    const src = `
      import React from 'react';
      import {View as Box, Text as Lbl} from 'react-native';
      import {NitroList as FastList} from '@nhcorrea/react-native-nitro-list';

      function Screen() {
        return (
          <FastList
            data={items}
            estimatedItemSize={48}
            renderItem={(info) => (
              <Box style={{padding: 8}}>
                <Lbl>User: {info.item.name} #{info.index}</Lbl>
              </Box>
            )}
          />
        );
      }
    `;
    const {code, reports} = transformWithPlugin(src);
    expect(reports[0]?.compiled).toBe(true);
    expect(code).toContain('nativeTemplate={_nitroTemplate}');
  });

  it('bails out cleanly when nativeTemplate is already specified or @nitro-list-no-compile pragma is set', () => {
    const explicitSrc = `
      import React from 'react';
      import {View, Text} from 'react-native';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';
      function Screen() {
        return <NitroList data={items} nativeTemplate={myTpl} renderItem={({item}) => <View><Text>{item.x}</Text></View>} />;
      }
    `;
    const r1 = transformWithPlugin(explicitSrc);
    expect(r1.reports[0]).toMatchObject({compiled: false, reason: 'explicit-native-template'});

    const pragmaSrc = `
      import React from 'react';
      import {View, Text} from 'react-native';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';
      function Screen() {
        return (
          // @nitro-list-no-compile
          <NitroList data={items} renderItem={({item}) => <View><Text>{item.x}</Text></View>} />
        );
      }
    `;
    const r2 = transformWithPlugin(pragmaSrc);
    expect(r2.reports[0]).toMatchObject({compiled: false, reason: 'opt-out-pragma'});
    expect(r2.code).not.toContain('nativeTemplate');
  });

  it('bails out safely on hooks, custom components, spread props, nested Text, and unsupported styles', () => {
    const cases: Array<[string, string, RegExp]> = [
      [
        'hook inside leaf component',
        `
        import React, {useState} from 'react';
        import {View, Text} from 'react-native';
        import {NitroList} from '@nhcorrea/react-native-nitro-list';
        function StatefulRow({item}) { const [x] = useState(0); return <View><Text>{item.t}{x}</Text></View>; }
        function Screen() { return <NitroList data={items} renderItem={({item}) => <StatefulRow item={item} />} />; }
        `,
        /non-declarative-render-item-body/,
      ],
      [
        'inline hook expression',
        `
        import React from 'react';
        import {View, Text} from 'react-native';
        import {NitroList} from '@nhcorrea/react-native-nitro-list';
        function Screen() { return <NitroList data={items} renderItem={({item}) => <View><Text>{useFormat(item.t)}</Text></View>} />; }
        `,
        /hook-call:useFormat/,
      ],
      [
        'unknown custom component',
        `
        import React from 'react';
        import {View} from 'react-native';
        import {NitroList} from '@nhcorrea/react-native-nitro-list';
        function Screen() { return <NitroList data={items} renderItem={({item}) => <View><ExternalAvatar uri={item.a} /></View>} />; }
        `,
        /unsupported-component:ExternalAvatar/,
      ],
      [
        'spread props on NitroList',
        `
        import React from 'react';
        import {View, Text} from 'react-native';
        import {NitroList} from '@nhcorrea/react-native-nitro-list';
        function Screen(props) { return <NitroList {...props} data={items} renderItem={({item}) => <View><Text>{item.t}</Text></View>} />; }
        `,
        /spread-props-on-list/,
      ],
      [
        'spread props on View',
        `
        import React from 'react';
        import {View, Text} from 'react-native';
        import {NitroList} from '@nhcorrea/react-native-nitro-list';
        function Screen() { return <NitroList data={items} renderItem={({item}) => <View {...item.extra}><Text>{item.t}</Text></View>} />; }
        `,
        /spread-prop/,
      ],
      [
        'nested Text inside Text',
        `
        import React from 'react';
        import {View, Text} from 'react-native';
        import {NitroList} from '@nhcorrea/react-native-nitro-list';
        function Screen() { return <NitroList data={items} renderItem={({item}) => <View><Text>Hi <Text>{item.name}</Text></Text></View>} />; }
        `,
        /nested-text-child/,
      ],
      [
        'unsupported style property (position absolute)',
        `
        import React from 'react';
        import {View, Text} from 'react-native';
        import {NitroList} from '@nhcorrea/react-native-nitro-list';
        function Screen() { return <NitroList data={items} renderItem={({item}) => <View style={{position: 'absolute'}}><Text>{item.t}</Text></View>} />; }
        `,
        /unsupported-style:position/,
      ],
      [
        'dynamic unsupported style property (padding)',
        `
        import React from 'react';
        import {View, Text} from 'react-native';
        import {NitroList} from '@nhcorrea/react-native-nitro-list';
        function Screen() { return <NitroList data={items} renderItem={({item}) => <View style={{padding: item.big ? 16 : 8}}><Text>{item.t}</Text></View>} />; }
        `,
        /unsupported-dynamic-style:padding/,
      ],
      [
        'unsupported Image onLoad callback',
        `
        import React from 'react';
        import {View, Image} from 'react-native';
        import {NitroList} from '@nhcorrea/react-native-nitro-list';
        function Screen() { return <NitroList data={items} renderItem={({item}) => <View><Image source={{uri: item.u}} onLoad={cb} /></View>} />; }
        `,
        /unsupported-prop:Image\.onLoad/,
      ],
    ];

    for (const [label, src, reasonRe] of cases) {
      const {code, reports} = transformWithPlugin(src);
      expect(reports).toHaveLength(1);
      expect(reports[0]?.compiled).toBe(false);
      expect(reports[0]?.reason ?? `missing reason for ${label}`).toMatch(reasonRe);
      expect(code).not.toContain('nativeTemplate');
    }
  });

  it('does nothing when plugin option enabled=false', () => {
    const src = `
      import React from 'react';
      import {View, Text} from 'react-native';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';
      function Screen() { return <NitroList data={items} renderItem={({item}) => <View><Text>{item.t}</Text></View>} />; }
    `;
    const {code, reports} = transformWithPlugin(src, {enabled: false});
    expect(reports).toHaveLength(0);
    expect(code).not.toContain('nativeTemplate');
  });
});
