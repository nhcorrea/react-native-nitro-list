import {describe, expect, it} from '@jest/globals';
import {
  compileNativeTemplate,
  packNativeTemplateChunk,
  type NativeTemplateConfig,
  type NativeTemplateNode,
} from '../nativeTemplate';

interface PostItem {
  id: string;
  author: string;
  badge: string;
  body: string;
  accent: string;
  iconPath: string;
  gradientCsv: string;
  avatar: string;
  opacity: number;
  tint: string;
}

describe('NitroList v3.1 Cycle 6 — Schema v2 & Pillar 1 wire encoding control', () => {
  it('preserves 100% v3.0 wire compatibility (ml stays maxLines; mL/mR hold horizontal margins)', () => {
    const cfg: NativeTemplateConfig<PostItem> = {
      templates: {
        card: {
          type: 'column',
          padding: 12,
          children: [
            {
              type: 'text',
              textField: 'body',
              maxLines: 3,
              marginLeft: 8,
              marginRight: 6,
            },
          ],
        },
      },
      getTemplateKey: () => 'card',
      extractFields: (item) => ({body: item.body}),
    };

    const compiled = compileNativeTemplate(cfg);
    const parsed = JSON.parse(compiled.schemaJson);
    const root = parsed.tmpls[0].root;
    const textNode = root.ch[0];

    expect(textNode.t).toBe('text');
    expect(textNode.ml).toBe(3); // critical v3.0 key preserved!
    expect(textNode.mL).toBe(8);
    expect(textNode.mR).toBe(6);
    // Optional v3.1 keys are omitted when unset so v3.0 wire payload stays compact
    expect(textNode.jc).toBeUndefined();
    expect(textNode.abs).toBeUndefined();
    expect(textNode.sp).toBeUndefined();
  });

  it('encodes Pillar 1 layout, visual, rich text spans, gradient, path, and tintColor fields accurately', () => {
    const root: NativeTemplateNode = {
      type: 'column',
      width: 360,
      minHeight: 120,
      maxHeight: 400,
      justifyContent: 'space-between',
      overflow: 'hidden',
      opacity: 0.95,
      opacityField: 'opacity',
      borderTopLeftRadius: 16,
      borderTopRightRadius: 16,
      borderBottomRightRadius: 4,
      borderBottomLeftRadius: 4,
      borderCurve: 'continuous',
      borderTopWidth: 1,
      borderTopColor: '#e5e7eb',
      borderLeftWidth: 2,
      borderLeftColor: '#3b82f6',
      shadowColor: '#000000',
      shadowOpacity: 0.15,
      shadowRadius: 8,
      shadowOffsetX: 0,
      shadowOffsetY: 4,
      children: [
        {
          type: 'gradient',
          colors: ['#111827', '#1f2937'],
          colorsField: 'gradientCsv',
          locations: [0, 1],
          startX: 0,
          startY: 0,
          endX: 1,
          endY: 1,
          padding: 12,
          children: [
            {
              type: 'text',
              textAlign: 'center',
              fontFamily: 'Inter',
              fontStyle: 'italic',
              letterSpacing: 0.5,
              textDecorationLine: 'underline',
              spans: [
                {text: 'By '},
                {textField: 'author', fontWeight: '700', colorField: 'accent'},
                {text: ' · ', color: '#9ca3af'},
                {
                  textField: 'badge',
                  backgroundColor: '#1e3a8a',
                  textDecorationLine: 'line-through',
                },
              ],
            },
          ],
        },
        {
          type: 'row',
          justifyContent: 'space-evenly',
          alignItems: 'center',
          children: [
            {
              type: 'image',
              uriField: 'avatar',
              width: 24,
              height: 24,
              tintColor: '#ffffff',
              tintColorField: 'tint',
            },
            {
              type: 'path',
              width: 20,
              height: 20,
              d: 'M12 2L2 22h20L12 2z',
              dField: 'iconPath',
              viewBoxWidth: 24,
              viewBoxHeight: 24,
              fill: '#ef4444',
              fillField: 'accent',
              stroke: '#ffffff',
              strokeWidth: 1.5,
              fillRule: 'evenodd',
            },
          ],
        },
        {
          type: 'box',
          position: 'absolute',
          top: 8,
          right: 8,
          zIndex: 10,
          backgroundColor: '#ef4444',
          borderRadius: 999,
          paddingHorizontal: 6,
          paddingVertical: 2,
          children: [{type: 'text', text: 'LIVE', color: '#ffffff', fontSize: 10}],
        },
      ],
    };

    const cfg: NativeTemplateConfig<PostItem> = {
      templates: {rich: root},
      getTemplateKey: () => 'rich',
      extractFields: (item) => ({
        author: item.author,
        badge: item.badge,
        accent: item.accent,
        iconPath: item.iconPath,
        gradientCsv: item.gradientCsv,
        avatar: item.avatar,
        opacity: item.opacity,
        tint: item.tint,
      }),
    };

    const compiled = compileNativeTemplate(cfg);
    const parsed = JSON.parse(compiled.schemaJson);
    const wireRoot = parsed.tmpls[0].root;

    expect(wireRoot.jc).toBe(3); // space-between
    expect(wireRoot.ovf).toBe(1);
    expect(wireRoot.op).toBeCloseTo(0.95);
    expect(wireRoot.opF).toBeGreaterThanOrEqual(0);
    expect(wireRoot.minH).toBe(120);
    expect(wireRoot.maxH).toBe(400);
    expect(wireRoot.brTL).toBe(16);
    expect(wireRoot.brBR).toBe(4);
    expect(wireRoot.bcCurve).toBe(1);
    expect(wireRoot.btw).toBe(1);
    expect(wireRoot.blw).toBe(2);
    expect(wireRoot.shC).toBe('#000000');
    expect(wireRoot.shR).toBe(8);

    const gradNode = wireRoot.ch[0];
    expect(gradNode.t).toBe('gradient');
    expect(gradNode.gCols).toEqual(['#111827', '#1f2937']);
    expect(gradNode.gColsF).toBeGreaterThanOrEqual(0);
    expect(gradNode.gEX).toBe(1);
    expect(gradNode.gEY).toBe(1);

    const richText = gradNode.ch[0];
    expect(richText.ta).toBe(1); // center
    expect(richText.ff).toBe('Inter');
    expect(richText.it).toBe(1);
    expect(richText.ls).toBe(0.5);
    expect(richText.td).toBe(1);
    expect(richText.sp).toHaveLength(4);
    expect(richText.sp[0].txt).toBe('By ');
    expect(richText.sp[1].txtF).toBeGreaterThanOrEqual(0);
    expect(richText.sp[1].colF).toBeGreaterThanOrEqual(0);
    expect(richText.sp[1].fw).toBe(700);
    expect(richText.sp[3].bg).toBe('#1e3a8a');
    expect(richText.sp[3].td).toBe(2);

    const rowNode = wireRoot.ch[1];
    expect(rowNode.jc).toBe(5); // space-evenly
    expect(rowNode.ch[0].tint).toBe('#ffffff');
    expect(rowNode.ch[0].tintF).toBeGreaterThanOrEqual(0);
    expect(rowNode.ch[1].t).toBe('path');
    expect(rowNode.ch[1].d).toBe('M12 2L2 22h20L12 2z');
    expect(rowNode.ch[1].dF).toBeGreaterThanOrEqual(0);
    expect(rowNode.ch[1].fillF).toBeGreaterThanOrEqual(0);
    expect(rowNode.ch[1].fRule).toBe(1);

    const badgeOverlay = wireRoot.ch[2];
    expect(badgeOverlay.abs).toBe(1);
    expect(badgeOverlay.pT).toBe(8);
    expect(badgeOverlay.pR).toBe(8);
    expect(badgeOverlay.zi).toBe(10);

    // Pack a real chunk and ensure zero errors and valid numeric + string slots
    const sample: PostItem = {
      id: 'p1',
      author: 'Ada',
      badge: 'PRO',
      body: 'Hello',
      accent: '#22c55e',
      iconPath: 'M0 0h10v10H0z',
      gradientCsv: '#000000,#111111',
      avatar: 'https://example.com/a.png',
      opacity: 0.8,
      tint: '#fbbf24',
    };
    const chunk = packNativeTemplateChunk([sample], 0, 1, compiled, cfg);
    expect(chunk.byteLength).toBeGreaterThan(16);
    const dv = new DataView(chunk);
    expect(dv.getUint32(0, true)).toBe(1); // count
    expect(dv.getUint32(4, true)).toBe(compiled.stringFields.length);
    expect(dv.getUint32(8, true)).toBe(compiled.numberFields.length);
  });

  it('encodes press feedback, island, draw, and custom node wire payloads cleanly', () => {
    const cfg: NativeTemplateConfig<{id: string; drawOps: string; props: string}> = {
      templates: {
        ext: {
          type: 'column',
          pressAction: 'open',
          longPressAction: 'menu',
          pressOpacity: 0.7,
          pressScale: 0.98,
          androidRippleColor: '#22000000',
          children: [
            {
              type: 'draw',
              width: 120,
              height: 40,
              drawField: 'drawOps',
              cullOffscreen: false,
            },
            {
              type: 'island',
              islandId: 'video-player',
              width: 300,
              height: 200,
              hydrate: 'onSettle',
              dragAxes: 'horizontal',
              fallback: {
                type: 'box',
                backgroundColor: '#111111',
                width: 300,
                height: 200,
              },
            },
            {
              type: 'custom',
              customType: 'sparkline',
              propsField: 'props',
              width: 100,
              height: 32,
            },
          ],
        },
      },
      getTemplateKey: () => 'ext',
      extractFields: (item) => ({drawOps: item.drawOps, props: item.props}),
    };

    const compiled = compileNativeTemplate(cfg);
    const parsed = JSON.parse(compiled.schemaJson);
    const root = parsed.tmpls[0].root;

    expect(root.act).toBe('open');
    expect(root.lAct).toBe('menu');
    expect(root.pOp).toBeCloseTo(0.7);
    expect(root.pSc).toBeCloseTo(0.98);
    expect(root.rip).toBe('#22000000');

    expect(root.ch[0].t).toBe('draw');
    expect(root.ch[0].drawF).toBeGreaterThanOrEqual(0);
    expect(root.ch[0].cull).toBe(0);

    expect(root.ch[1].t).toBe('island');
    expect(root.ch[1].islId).toBe('video-player');
    expect(root.ch[1].hyd).toBe(1); // onSettle
    expect(root.ch[1].dAxes).toBe(1); // horizontal
    expect(root.ch[1].fb.bg).toBe('#111111');

    expect(root.ch[2].t).toBe('custom');
    expect(root.ch[2].cType).toBe('sparkline');
    expect(root.ch[2].cPF).toBeGreaterThanOrEqual(0);
  });
});
