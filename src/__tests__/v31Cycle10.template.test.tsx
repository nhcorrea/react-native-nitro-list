import React from 'react';
import {describe, expect, it} from '@jest/globals';
import TestRenderer from 'react-test-renderer';
import {NitroList} from '../index';
import {
  DRAW_MODE_CLOSE,
  DRAW_MODE_FILL,
  DRAW_MODE_FILL_AND_STROKE,
  DRAW_MODE_STROKE,
  DRAW_OP_ARC,
  DRAW_OP_CIRCLE,
  DRAW_OP_CLIP_RRECT,
  DRAW_OP_FILL_COLOR,
  DRAW_OP_LINE,
  DRAW_OP_LINEAR_GRADIENT,
  DRAW_OP_OVAL,
  DRAW_OP_PATH,
  DRAW_OP_POLYLINE,
  DRAW_OP_RECT,
  DRAW_OP_RESTORE,
  DRAW_OP_RRECT,
  DRAW_OP_SAVE,
  DRAW_OP_STROKE_COLOR,
  DRAW_OP_TEXT,
  NITRO_LIST_DRAW_MAGIC,
  NitroListDrawWriter,
  NitroListTemplate,
  buildNitroListDrawOps,
  parseDrawColor,
} from '../template';
import {buildBailoutHint} from '../babel/explain';

function decodeBase64Bytes(b64: string): Uint8Array {
  const buf = Buffer.from(b64, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

describe('v3.1 Cycle 10: NitroList.* primitives, NitroListDrawWriter, and explain hints', () => {
  it('exposes NitroList.View..Island directly on NitroList and matches /template exports', () => {
    expect(NitroList.View).toBe(NitroListTemplate.View);
    expect(NitroList.Text).toBe(NitroListTemplate.Text);
    expect(NitroList.Image).toBe(NitroListTemplate.Image);
    expect(NitroList.Pressable).toBe(NitroListTemplate.Pressable);
    expect(NitroList.Gradient).toBe(NitroListTemplate.Gradient);
    expect(NitroList.Path).toBe(NitroListTemplate.Path);
    expect(NitroList.Draw).toBe(NitroListTemplate.Draw);
    expect(NitroList.Island).toBe(NitroListTemplate.Island);
  });

  it('renders every <NitroList.*> runtime fallback component cleanly without Babel', () => {
    let pressed = false;
    const ops = buildNitroListDrawOps((w) => {
      w.fill('#1D9BF0').rect(0, 0, 100, 32);
    });

    let tree!: TestRenderer.ReactTestRenderer;
    TestRenderer.act(() => {
      tree = TestRenderer.create(
        <NitroList.View style={{padding: 12, backgroundColor: '#FFFFFF'}}>
          <NitroList.Pressable
            pressOpacity={0.75}
            pressScale={0.96}
            androidRippleColor="rgba(0,0,0,0.1)"
            onPress={() => {
              pressed = true;
            }}>
            <NitroList.Gradient colors={['#111827', '#1D9BF0']} style={{height: 8}} />
            <NitroList.Text numericRoll numberOfLines={2} style={{fontSize: 16, fontWeight: '700'}}>
              42,100
            </NitroList.Text>
            <NitroList.Image
              source={{uri: 'https://example.com/a.jpg'}}
              resizeMode="cover"
              style={{width: 40, height: 40, borderRadius: 20}}
            />
            <NitroList.Path d="M0 0 L10 10" fill="#1D9BF0" style={{width: 16, height: 16}} />
            <NitroList.Draw ops={ops} style={{width: 100, height: 32}} />
            <NitroList.Island
              id="live-badge"
              hydrate="onSettle"
              fallback={<NitroList.Text>Fallback</NitroList.Text>}>
              <NitroList.Text>Live Child</NitroList.Text>
            </NitroList.Island>
            <NitroList.Island
              id="fallback-only"
              fallback={<NitroList.Text>Only Fallback</NitroList.Text>}
            />
          </NitroList.Pressable>
        </NitroList.View>,
      );
    });

    const json = JSON.stringify(tree.toJSON());
    expect(json).toContain('42,100');
    expect(json).toContain('Live Child');
    expect(json).toContain('Only Fallback');
    expect(pressed).toBe(false);
    TestRenderer.act(() => {
      tree.unmount();
    });
  });

  it('parses all color formats in parseDrawColor accurately', () => {
    expect(parseDrawColor('#FFF') >>> 0).toBe(0xffffffff);
    expect(parseDrawColor('#F008') >>> 0).toBe(0x88ff0000);
    expect(parseDrawColor('#1D9BF0') >>> 0).toBe(0xff1d9bf0);
    expect(parseDrawColor('#1D9BF080') >>> 0).toBe(0x801d9bf0);
    expect(parseDrawColor('rgb(16, 32, 48)') >>> 0).toBe(0xff102030);
    expect(parseDrawColor('rgba(16, 32, 48, 0.5)') >>> 0).toBe(0x80102030);
    expect(parseDrawColor('transparent') >>> 0).toBe(0x00000000);
    expect(parseDrawColor(0xffaabbcc) >>> 0).toBe(0xffaabbcc);
  });

  it('encodes all 15 NLD1 binary DisplayList opcodes with exact little-endian layout and supports zero-alloc reset()', () => {
    const writer = new NitroListDrawWriter(64); // tiny initial cap to also verify growth

    const b64 = writer
      .save()
      .clipRRect(0, 0, 120, 40, 8, 8)
      .linearGradient(0, 0, 120, 40, [
        {position: 0, color: '#0F172A'},
        {position: 1, color: '#1D9BF0'},
      ])
      .rect(0, 0, 120, 40, DRAW_MODE_FILL)
      .fill('#22C55E')
      .stroke('#FFFFFF', 2)
      .rrect(4, 4, 40, 20, 6, 6, DRAW_MODE_FILL_AND_STROKE)
      .circle(60, 20, 10, DRAW_MODE_FILL)
      .oval(75, 10, 20, 12, DRAW_MODE_STROKE)
      .line(0, 39, 120, 39)
      .polyline([0, 30, 30, 12, 60, 22, 120, 8], DRAW_MODE_STROKE | DRAW_MODE_CLOSE)
      .arc(95, 10, 18, 18, 0, 270, DRAW_MODE_STROKE)
      .text(8, 28, '$98.4k', 12, '#FFFFFF')
      .path('M0 0 L10 10 Z', DRAW_MODE_FILL)
      .restore()
      .finish();

    const bytes = decodeBase64Bytes(b64);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(dv.getUint32(0, true)).toBe(NITRO_LIST_DRAW_MAGIC);
    expect(dv.getUint32(4, true)).toBe(15);

    // Walk every opcode in the binary stream to verify exact framing!
    let pos = 8;
    const seenOps: number[] = [];
    while (pos < bytes.byteLength) {
      const op = bytes[pos++]!;
      seenOps.push(op);
      switch (op) {
        case DRAW_OP_FILL_COLOR:
          pos += 4;
          break;
        case DRAW_OP_STROKE_COLOR:
          pos += 8;
          break;
        case DRAW_OP_RECT:
        case DRAW_OP_OVAL:
          pos += 17;
          break;
        case DRAW_OP_RRECT:
          pos += 25;
          break;
        case DRAW_OP_CIRCLE:
          pos += 13;
          break;
        case DRAW_OP_LINE:
          pos += 16;
          break;
        case DRAW_OP_POLYLINE: {
          pos += 1; // mode
          const n = dv.getUint16(pos, true);
          pos += 2 + n * 8;
          break;
        }
        case DRAW_OP_ARC:
          pos += 25;
          break;
        case DRAW_OP_LINEAR_GRADIENT: {
          pos += 16; // x1,y1,x2,y2
          const stops = dv.getUint16(pos, true);
          pos += 2 + stops * 8;
          break;
        }
        case DRAW_OP_CLIP_RRECT:
          pos += 24;
          break;
        case DRAW_OP_SAVE:
        case DRAW_OP_RESTORE:
          break;
        case DRAW_OP_TEXT: {
          pos += 16; // x,y,fontSize,argb
          const len = dv.getUint16(pos, true);
          pos += 2 + len;
          break;
        }
        case DRAW_OP_PATH: {
          pos += 1; // mode
          const len = dv.getUint16(pos, true);
          pos += 2 + len;
          break;
        }
        default:
          throw new Error(`Unexpected opcode ${op}`);
      }
    }
    expect(pos).toBe(bytes.byteLength);
    expect(seenOps).toEqual([
      DRAW_OP_SAVE,
      DRAW_OP_CLIP_RRECT,
      DRAW_OP_LINEAR_GRADIENT,
      DRAW_OP_RECT,
      DRAW_OP_FILL_COLOR,
      DRAW_OP_STROKE_COLOR,
      DRAW_OP_RRECT,
      DRAW_OP_CIRCLE,
      DRAW_OP_OVAL,
      DRAW_OP_LINE,
      DRAW_OP_POLYLINE,
      DRAW_OP_ARC,
      DRAW_OP_TEXT,
      DRAW_OP_PATH,
      DRAW_OP_RESTORE,
    ]);

    // Reuse writer after finish() without reallocating
    const secondB64 = writer.fill('#FF0000').circle(10, 10, 5).finish();
    const second = decodeBase64Bytes(secondB64);
    expect(second.byteLength).toBe(8 + 5 + 14);
  });

  it('produces actionable developer hints for all bailout reasons', () => {
    expect(buildBailoutHint('hook-call:useTheme')).toMatch(/NitroList\.Island|pure/i);
    expect(buildBailoutHint('unsupported-component:Chart')).toMatch(/NitroList\.Island|autoIslands/i);
    expect(buildBailoutHint('unsupported-style:transform')).toMatch(/NitroList\.Island|transform/i);
    expect(buildBailoutHint('unsupported-dynamic-style:padding')).toMatch(/conditional|static/i);
    expect(buildBailoutHint('spread-prop')).toMatch(/explicit|spread/i);
    expect(buildBailoutHint('unsupported-on-press-item-capture')).toMatch(/data/i);
    expect(buildBailoutHint('opt-out-pragma')).toMatch(/pragma|no-compile/i);
  });
});
