import {describe, expect, it} from '@jest/globals';
import {
  compileNativeTemplate,
  packNativeTemplateChunk,
  packNativeTemplatePatches,
  type NativeTemplateConfig,
} from '../nativeTemplate';
import {
  DRAW_MODE_CLOSE,
  DRAW_MODE_FILL,
  DRAW_MODE_STROKE,
  NITRO_LIST_DRAW_MAGIC,
  NitroListDrawWriter,
  buildNitroListDrawOps,
} from '../template';

interface TickerRow {
  symbol: string;
  sparklineOps: string;
  gaugeProps: string;
}

describe('v3.1 Cycle 11: native <NitroList.Draw> (NLD1) & Custom Node Registry compilation + live patching', () => {
  it('compiles draw and custom nodes into exact wire JSON keys and packs binary chunks cleanly', () => {
    const config: NativeTemplateConfig<TickerRow> = {
      templates: {
        default: {
          type: 'row',
          padding: 12,
          gap: 10,
          children: [
            {
              type: 'text',
              textField: 'symbol',
              fontSize: 15,
              fontWeight: '700',
              width: 64,
            },
            {
              type: 'draw',
              drawField: 'sparklineOps',
              width: 120,
              height: 36,
              cullOffscreen: true,
            },
            {
              type: 'custom',
              customType: 'radial-gauge',
              propsField: 'gaugeProps',
              staticProps: {ringWidth: 4},
              width: 40,
              height: 40,
            },
          ],
        },
      },
      extractFields: (item) => ({
        symbol: item.symbol,
        sparklineOps: item.sparklineOps,
        gaugeProps: item.gaugeProps,
      }),
    };

    const compiled = compileNativeTemplate(config);
    const schema = JSON.parse(compiled.schemaJson);
    const rootChildren = schema.tmpls[0].root.ch;

    expect(rootChildren[1].t).toBe('draw');
    expect(rootChildren[1].drawF).toBe(compiled.stringFieldMap.get('sparklineOps'));
    expect(rootChildren[1].cull).toBeUndefined(); // defaults true -> omitted

    expect(rootChildren[2].t).toBe('custom');
    expect(rootChildren[2].cType).toBe('radial-gauge');
    expect(rootChildren[2].cPF).toBe(compiled.stringFieldMap.get('gaugeProps'));
    expect(rootChildren[2].cSP).toEqual({ringWidth: 4});

    const rows: TickerRow[] = [
      {
        symbol: 'BTC',
        sparklineOps: buildNitroListDrawOps((w) => {
          w.linearGradient(0, 0, 0, 36, [
            {position: 0, color: '#22C55E55'},
            {position: 1, color: '#22C55E00'},
          ])
            .polyline([0, 30, 30, 18, 60, 24, 90, 8, 120, 12, 120, 36, 0, 36], DRAW_MODE_FILL | DRAW_MODE_CLOSE)
            .stroke('#22C55E', 2)
            .polyline([0, 30, 30, 18, 60, 24, 90, 8, 120, 12], DRAW_MODE_STROKE);
        }),
        gaugeProps: JSON.stringify({pct: 0.78, color: '#22C55E'}),
      },
    ];

    const chunk = packNativeTemplateChunk(rows, 0, 1, compiled, config);
    expect(chunk.byteLength).toBeGreaterThan(32);

    // Live <0.1ms field patch updating BOTH sparklineOps and gaugeProps!
    const nextOps = new NitroListDrawWriter()
      .stroke('#EF4444', 2)
      .polyline([0, 10, 40, 22, 80, 28, 120, 32], DRAW_MODE_STROKE)
      .finish();
    const rawBytes = Buffer.from(nextOps, 'base64');
    expect(rawBytes.readUInt32LE(0)).toBe(NITRO_LIST_DRAW_MAGIC);
    expect(rawBytes.readUInt32LE(4)).toBe(2);

    const packedPatch = packNativeTemplatePatches(
      [
        {
          index: 0,
          fields: {
            sparklineOps: nextOps,
            gaugeProps: JSON.stringify({pct: 0.34, color: '#EF4444'}),
          },
          layout: 'preserve',
        },
      ],
      compiled,
    );
    expect(packedPatch).not.toBeNull();
    expect(packedPatch!.patchCount).toBe(1);
    expect(packedPatch!.preserveLayout).toBe(true);
    const dv = new DataView(packedPatch!.buffer);
    expect(dv.getUint32(0, true)).toBe(0x54504c4e); // 'NLPT'
    expect(dv.getUint32(4, true)).toBe(1); // 1 patched row
  });

  it('encodes cullOffscreen=false explicitly on draw nodes when requested', () => {
    const compiled = compileNativeTemplate({
      templates: {
        default: {
          type: 'draw',
          drawField: 'ops',
          cullOffscreen: false,
          width: 60,
          height: 20,
        },
      },
      extractFields: () => ({ops: ''}),
    });
    const schema = JSON.parse(compiled.schemaJson);
    expect(schema.tmpls[0].root.cull).toBe(0);
  });
});
