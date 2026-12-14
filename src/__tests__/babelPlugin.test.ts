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
        'nested View inside Text',
        `
        import React from 'react';
        import {View, Text} from 'react-native';
        import {NitroList} from '@nhcorrea/react-native-nitro-list';
        function Screen() { return <NitroList data={items} renderItem={({item}) => <View><Text>Hi <View /></Text></View>} />; }
        `,
        /nested-text-child/,
      ],
      [
        'unsupported style property (transform)',
        `
        import React from 'react';
        import {View, Text} from 'react-native';
        import {NitroList} from '@nhcorrea/react-native-nitro-list';
        function Screen() { return <NitroList data={items} renderItem={({item}) => <View style={{transform: [{rotate: '45deg'}]}}><Text>{item.t}</Text></View>} />; }
        `,
        /unsupported-style:transform/,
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
      expect(typeof reports[0]?.hint).toBe('string');
      expect((reports[0]?.hint ?? '').length).toBeGreaterThan(10);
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

  it('compiles Pillar 1 layout, borders, shadows, typography, absolute badges, and image tintColor', () => {
    const src = `
      import React from 'react';
      import {View, Text, Image, StyleSheet} from 'react-native';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';
      const styles = StyleSheet.create({
        card: {
          backgroundColor: '#FFFFFF',
          borderTopLeftRadius: 16,
          borderTopRightRadius: 16,
          borderBottomRightRadius: 4,
          borderBottomLeftRadius: 4,
          borderCurve: 'continuous',
          borderBottomWidth: 1,
          borderBottomColor: '#E5E7EB',
          shadowColor: '#000000',
          shadowOpacity: 0.15,
          shadowRadius: 8,
          shadowOffset: {width: 0, height: 2},
          elevation: 4,
          justifyContent: 'space-between',
          padding: 12,
          marginBottom: 8,
          minHeight: 72,
          opacity: 0.95,
        },
        badge: {
          position: 'absolute',
          top: 8,
          right: 8,
          zIndex: 5,
          backgroundColor: '#EF4444',
          borderRadius: 10,
          paddingHorizontal: 6,
          paddingVertical: 2,
        },
        title: {
          fontSize: 16,
          fontFamily: 'Inter-Bold',
          fontStyle: 'italic',
          letterSpacing: 0.4,
          textAlign: 'right',
          textDecorationLine: 'underline',
          color: '#111827',
        },
        icon: {
          width: 24,
          height: 24,
          tintColor: '#1D9BF0',
        },
      });
      function Screen() {
        return (
          <NitroList
            data={items}
            renderItem={({item}) => (
              <View style={styles.card}>
                <Image source={{uri: item.icon}} style={styles.icon} />
                <Text style={styles.title}>{item.title}</Text>
                <View style={styles.badge}>
                  <Text>{item.badge}</Text>
                </View>
              </View>
            )}
          />
        );
      }
    `;

    const {code, reports} = transformWithPlugin(src);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.compiled).toBe(true);

    const cfg = evalHoistedConfig<{icon: string; title: string; badge: string}>(code, {items: []});
    const compiled = compileNativeTemplate(cfg);
    expect(compiled.schemaJson.length).toBeGreaterThan(20);
    const root = cfg.templates.default as any;
    expect(root.justifyContent).toBe('space-between');
    expect(root.borderTopLeftRadius).toBe(16);
    expect(root.borderBottomRightRadius).toBe(4);
    expect(root.borderCurve).toBe('continuous');
    expect(root.borderBottomWidth).toBe(1);
    expect(root.borderBottomColor).toBe('#E5E7EB');
    expect(root.shadowRadius).toBe(8);
    expect(root.elevation).toBe(4);
    expect(root.marginBottom).toBe(8);
    expect(root.minHeight).toBe(72);
    expect(root.opacity).toBeCloseTo(0.95, 2);

    const iconNode = root.children[0];
    expect(iconNode.type).toBe('image');
    expect(iconNode.tintColor).toBe('#1D9BF0');

    const titleNode = root.children[1];
    expect(titleNode.type).toBe('text');
    expect(titleNode.fontFamily).toBe('Inter-Bold');
    expect(titleNode.fontStyle).toBe('italic');
    expect(titleNode.letterSpacing).toBeCloseTo(0.4, 2);
    expect(titleNode.textAlign).toBe('right');
    expect(titleNode.textDecorationLine).toBe('underline');

    const badgeNode = root.children[2];
    expect(badgeNode.position).toBe('absolute');
    expect(badgeNode.top).toBe(8);
    expect(badgeNode.right).toBe(8);
    expect(badgeNode.zIndex).toBe(5);
  });

  it('compiles nested Text into rich inline spans[] with per-span style and pressAction', () => {
    const src = `
      import React from 'react';
      import {View, Text} from 'react-native';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';
      function Screen() {
        return (
          <NitroList
            data={items}
            renderItem={({item}) => (
              <View>
                <Text style={{fontSize: 15, color: '#111111'}}>
                  Hello{' '}
                  <Text
                    style={{fontWeight: '700', color: '#1D9BF0', textDecorationLine: 'underline'}}
                    onPress={() => onMention(item.handle)}>
                    @{item.handle}
                  </Text>
                  !
                </Text>
              </View>
            )}
          />
        );
      }
    `;

    const {code, reports} = transformWithPlugin(src);
    expect(reports[0]?.compiled).toBe(true);
    const mentioned: string[] = [];
    const items = [{handle: 'natha'}];
    const cfg = evalHoistedConfig<{handle: string}>(code, {
      items,
      onMention: (h: string) => mentioned.push(h),
    });

    const compiled = compileNativeTemplate(cfg);
    const root = cfg.templates.default as any;
    const textNode = root.children[0];
    expect(textNode.type).toBe('text');
    expect(Array.isArray(textNode.spans)).toBe(true);
    expect(textNode.spans.length).toBeGreaterThanOrEqual(3);

    const mentionSpan = textNode.spans.find((s: any) => s.pressAction !== undefined);
    expect(mentionSpan).toBeDefined();
    expect(mentionSpan.color).toBe('#1D9BF0');
    expect(mentionSpan.fontWeight).toBe('700');
    expect(mentionSpan.textDecorationLine).toBe('underline');

    const packed = packNativeTemplateChunk(items, 0, 1, compiled, cfg);
    expect(packed.byteLength).toBeGreaterThan(0);

    cfg.onPress?.(0, mentionSpan.pressAction);
    expect(mentioned).toEqual(['natha']);
  });

  it('compiles Nitro.* primitives, press feedback, onLongPress, LinearGradient, Path, Draw, and static theme tokens', () => {
    const src = `
      import React from 'react';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';
      import {Nitro} from '@nhcorrea/react-native-nitro-list/template';
      import {LinearGradient} from 'expo-linear-gradient';

      const theme = {
        colors: {
          card: '#0F172A',
          accent: '#38BDF8',
          ripple: 'rgba(56,189,248,0.2)',
        },
        space: {
          md: 12,
        },
      };

      function Screen() {
        return (
          <NitroList
            data={items}
            renderItem={({item}) => (
              <Nitro.Pressable
                style={{backgroundColor: theme.colors.card, padding: theme.space.md}}
                pressOpacity={0.8}
                pressScale={0.97}
                androidRippleColor={theme.colors.ripple}
                onPress={() => onTap(item.id)}
                onLongPress={() => onMenu(item.id)}
                onPressIn={() => onDown(item.id)}
                onPressOut={() => onUp(item.id)}>
                <LinearGradient
                  colors={['#1E293B', theme.colors.accent]}
                  start={{x: 0, y: 0}}
                  end={{x: 1, y: 0}}
                  style={{height: 4, borderRadius: 2}}
                />
                <Nitro.Text numericRoll style={{color: '#FFFFFF', fontSize: 18}}>
                  {item.price}
                </Nitro.Text>
                <Nitro.Path
                  d="M12 21L3 12L12 3"
                  viewBoxWidth={24}
                  viewBoxHeight={24}
                  fill={theme.colors.accent}
                  style={{width: 18, height: 18}}
                />
                <Nitro.Draw ops={item.sparklineOps} style={{width: 100, height: 32}} />
              </Nitro.Pressable>
            )}
          />
        );
      }
    `;

    const {code, reports} = transformWithPlugin(src);
    expect(reports[0]?.compiled).toBe(true);

    const events: string[] = [];
    const items = [{id: 'btc', price: '$98,420', sparklineOps: 'TkxEMQAAAA=='}];
    const cfg = evalHoistedConfig<(typeof items)[0]>(code, {
      items,
      onTap: (id: string) => events.push(`tap:${id}`),
      onMenu: (id: string) => events.push(`long:${id}`),
      onDown: (id: string) => events.push(`in:${id}`),
      onUp: (id: string) => events.push(`out:${id}`),
    });

    const compiled = compileNativeTemplate(cfg);
    expect(compiled.schemaJson.length).toBeGreaterThan(20);
    const root = cfg.templates.default as any;
    expect(root.backgroundColor).toBe('#0F172A');
    expect(root.padding).toBe(12);
    expect(root.pressOpacity).toBeCloseTo(0.8, 2);
    expect(root.pressScale).toBeCloseTo(0.97, 2);
    expect(root.androidRippleColor).toBe('rgba(56,189,248,0.2)');
    expect(root.pressAction).toBeDefined();
    expect(root.longPressAction).toBeDefined();

    const [gradNode, priceNode, pathNode, drawNode] = root.children;
    expect(gradNode.type).toBe('gradient');
    expect(gradNode.colors).toEqual(['#1E293B', '#38BDF8']);
    expect(priceNode.type).toBe('text');
    expect(priceNode.numericRoll).toBe(true);
    expect(pathNode.type).toBe('path');
    expect(pathNode.d).toBe('M12 21L3 12L12 3');
    expect(pathNode.fill).toBe('#38BDF8');
    expect(drawNode.type).toBe('draw');
    expect(drawNode.drawField).toBeDefined();

    cfg.onPress?.(0, root.pressAction);
    cfg.onLongPress?.(0, root.longPressAction);
    cfg.onPressIn?.(0, root.pressAction);
    cfg.onPressOut?.(0, root.pressAction);
    expect(events).toEqual(['tap:btc', 'long:btc', 'in:btc', 'out:btc']);
  });

  it('compiles explicit <Nitro.Island> with native fallback and auto-emits renderIsland', () => {
    const src = `
      import React from 'react';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';
      import {Nitro} from '@nhcorrea/react-native-nitro-list/template';
      function Screen() {
        return (
          <NitroList
            data={items}
            renderItem={({item}) => (
              <Nitro.View style={{padding: 12}}>
                <Nitro.Text>{item.title}</Nitro.Text>
                <Nitro.Island
                  id="video"
                  hydrate="onSettle"
                  dragAxes="horizontal"
                  style={{height: 200}}
                  fallback={<Nitro.Image source={{uri: item.poster}} style={{height: 200}} />}>
                  <CustomVideoPlayer url={item.videoUrl} />
                </Nitro.Island>
              </Nitro.View>
            )}
          />
        );
      }
    `;

    const {code, reports} = transformWithPlugin(src);
    expect(reports[0]?.compiled).toBe(true);
    expect(code).toContain('renderIsland');

    const items = [{title: 'Clip', poster: 'https://cdn/p.jpg', videoUrl: 'https://cdn/v.mp4'}];
    const cfg = evalHoistedConfig<(typeof items)[0]>(code, {items, CustomVideoPlayer: 'CustomVideoPlayer'});
    const compiled = compileNativeTemplate(cfg);
    expect(compiled.hasIslands).toBe(true);
    const islandNode = (cfg.templates.default as any).children[1];
    expect(islandNode.type).toBe('island');
    expect(islandNode.islandId).toBe('video');
    expect(islandNode.hydrate).toBe('onSettle');
    expect(islandNode.dragAxes).toBe('horizontal');
    expect(islandNode.fallback?.type).toBe('image');
    expect(compiled.islandsByTemplate.get('default')).toHaveLength(1);
    const islandEl = cfg.renderIsland?.({
      islandId: 'video',
      item: items[0]!,
      index: 0,
      width: 300,
      height: 200,
      generation: 1,
    }) as any;
    expect(islandEl?.type).toBe('CustomVideoPlayer');
    expect(islandEl?.props?.url).toBe('https://cdn/v.mp4');
  });

  it('wraps unknown custom components as React islands when autoIslands: true, and bails out when false', () => {
    const src = `
      import React from 'react';
      import {View, Text} from 'react-native';
      import {NitroList} from '@nhcorrea/react-native-nitro-list';
      function Screen() {
        return (
          <NitroList
            data={items}
            renderItem={({item}) => (
              <View style={{padding: 12}}>
                <Text>{item.name}</Text>
                <SparklineChart height={48} values={item.points} />
              </View>
            )}
          />
        );
      }
    `;

    // Default autoIslands: false bails out cleanly
    const defaultRes = transformWithPlugin(src);
    expect(defaultRes.reports[0]?.compiled).toBe(false);
    expect(defaultRes.reports[0]?.reason).toMatch(/unsupported-component:SparklineChart/);

    // Opt-in autoIslands: true wraps SparklineChart into a React Island
    const autoRes = transformWithPlugin(src, {autoIslands: true});
    expect(autoRes.reports[0]?.compiled).toBe(true);
    expect(autoRes.code).toContain('renderIsland');

    const cfg = evalHoistedConfig<{name: string; points: number[]}>(autoRes.code, {
      items: [{name: 'ETH', points: [1, 2, 3]}],
      SparklineChart: 'SparklineChart',
    });
    const compiled = compileNativeTemplate(cfg);
    expect(compiled.hasIslands).toBe(true);
    const autoIsland = (cfg.templates.default as any).children[1];
    expect(autoIsland.type).toBe('island');
    expect(autoIsland.hydrate).toBe('onSettle');
    expect(autoIsland.height).toBe(48);
    expect(autoIsland.islandId).toMatch(/^auto_/);

    // Without static height, autoIslands still safely bails out so native layout never reflows
    const unsizedSrc = src.replace('height={48} ', '');
    const unsizedRes = transformWithPlugin(unsizedSrc, {autoIslands: true});
    expect(unsizedRes.reports[0]?.compiled).toBe(false);
    expect(unsizedRes.reports[0]?.reason).toMatch(/unsupported-component:SparklineChart/);
  });
});
