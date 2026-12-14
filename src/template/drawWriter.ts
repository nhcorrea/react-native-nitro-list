/**
 * Zero-allocation compact binary DisplayList writer for `<NitroList.Draw>` (`type: 'draw'`).
 *
 * Encodes vector graphics commands (sparklines, charts, waveforms, gauges, custom shapes) into a
 * compact little-endian `'NLD1'` binary op stream (base64-wrapped for safe UTF-8 transport through
 * `nativeTemplate` string fields) executed directly on Android HWUI `Canvas` and iOS `CGContext`.
 */

export const NITRO_LIST_DRAW_MAGIC = 0x31444c4e; // 'NLD1'

export const DRAW_OP_FILL_COLOR = 1;
export const DRAW_OP_STROKE_COLOR = 2;
export const DRAW_OP_RECT = 3;
export const DRAW_OP_RRECT = 4;
export const DRAW_OP_CIRCLE = 5;
export const DRAW_OP_OVAL = 6;
export const DRAW_OP_LINE = 7;
export const DRAW_OP_POLYLINE = 8;
export const DRAW_OP_ARC = 9;
export const DRAW_OP_LINEAR_GRADIENT = 10;
export const DRAW_OP_CLIP_RRECT = 11;
export const DRAW_OP_SAVE = 12;
export const DRAW_OP_RESTORE = 13;
export const DRAW_OP_TEXT = 14;
export const DRAW_OP_PATH = 15;

export const DRAW_MODE_FILL = 1;
export const DRAW_MODE_STROKE = 2;
export const DRAW_MODE_FILL_AND_STROKE = 3;
export const DRAW_MODE_CLOSE = 4;

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBase64(bytes: Uint8Array, length: number): string {
  let out = '';
  let i = 0;
  for (; i + 2 < length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      B64_CHARS[(n >> 18) & 63]! +
      B64_CHARS[(n >> 12) & 63]! +
      B64_CHARS[(n >> 6) & 63]! +
      B64_CHARS[n & 63]!;
  }
  const rem = length - i;
  if (rem === 1) {
    const n = bytes[i]! << 16;
    out += B64_CHARS[(n >> 18) & 63]! + B64_CHARS[(n >> 12) & 63]! + '==';
  } else if (rem === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out +=
      B64_CHARS[(n >> 18) & 63]! +
      B64_CHARS[(n >> 12) & 63]! +
      B64_CHARS[(n >> 6) & 63]! +
      '=';
  }
  return out;
}

/** Parses `#RGB`, `#RRGGBB`, `#RRGGBBAA`, `transparent`, or packed `0xAARRGGBB` int into ARGB uint32. */
export function parseDrawColor(color: string | number): number {
  if (typeof color === 'number') return color >>> 0;
  const raw = color.trim();
  if (!raw || raw === 'transparent') return 0x00000000;
  if (raw.charCodeAt(0) === 35 /* '#' */) {
    const hex = raw.slice(1);
    const v = parseInt(hex, 16);
    if (!Number.isFinite(v)) return 0x00000000;
    if (hex.length === 3) {
      const r = ((v >> 8) & 0xf) * 17;
      const g = ((v >> 4) & 0xf) * 17;
      const b = (v & 0xf) * 17;
      return ((0xff << 24) | (r << 16) | (g << 8) | b) >>> 0;
    }
    if (hex.length === 4) {
      const r = ((v >> 12) & 0xf) * 17;
      const g = ((v >> 8) & 0xf) * 17;
      const b = ((v >> 4) & 0xf) * 17;
      const a = (v & 0xf) * 17;
      return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
    }
    if (hex.length === 6) {
      return ((0xff << 24) | (v & 0xffffff)) >>> 0;
    }
    if (hex.length === 8) {
      // CSS #RRGGBBAA -> Android/CoreGraphics 0xAARRGGBB
      const r = (v >>> 24) & 0xff;
      const g = (v >>> 16) & 0xff;
      const b = (v >>> 8) & 0xff;
      const a = v & 0xff;
      return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
    }
  }
  const rgbaMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(raw);
  if (rgbaMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[3]))));
    const a = rgbaMatch[4] != null ? Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[4]) * 255))) : 255;
    return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
  }
  return 0xff000000;
}

export interface NitroListDrawGradientStop {
  color: string | number;
  position: number;
}

export class NitroListDrawWriter {
  private buf: ArrayBuffer;
  private u8: Uint8Array;
  private dv: DataView;
  private pos = 8;
  private opCount = 0;

  constructor(initialBytes = 512) {
    const cap = Math.max(64, initialBytes);
    this.buf = new ArrayBuffer(cap);
    this.u8 = new Uint8Array(this.buf);
    this.dv = new DataView(this.buf);
  }

  private ensure(extra: number): void {
    const needed = this.pos + extra;
    if (needed <= this.u8.length) return;
    let nextCap = this.u8.length;
    while (nextCap < needed) nextCap *= 2;
    const nextBuf = new ArrayBuffer(nextCap);
    const nextU8 = new Uint8Array(nextBuf);
    nextU8.set(this.u8.subarray(0, this.pos));
    this.buf = nextBuf;
    this.u8 = nextU8;
    this.dv = new DataView(nextBuf);
  }

  private writeUtf8String(text: string): void {
    this.ensure(2 + text.length * 3);
    const lenPos = this.pos;
    this.pos += 2;
    const start = this.pos;
    for (let i = 0; i < text.length; i++) {
      let c = text.charCodeAt(i);
      if (c < 0x80) {
        this.u8[this.pos++] = c;
      } else if (c < 0x800) {
        this.u8[this.pos++] = 0xc0 | (c >> 6);
        this.u8[this.pos++] = 0x80 | (c & 0x3f);
      } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
        const next = text.charCodeAt(++i);
        c = 0x10000 + (((c - 0xd800) << 10) | (next - 0xdc00));
        this.u8[this.pos++] = 0xf0 | (c >> 18);
        this.u8[this.pos++] = 0x80 | ((c >> 12) & 0x3f);
        this.u8[this.pos++] = 0x80 | ((c >> 6) & 0x3f);
        this.u8[this.pos++] = 0x80 | (c & 0x3f);
      } else {
        this.u8[this.pos++] = 0xe0 | (c >> 12);
        this.u8[this.pos++] = 0x80 | ((c >> 6) & 0x3f);
        this.u8[this.pos++] = 0x80 | (c & 0x3f);
      }
    }
    this.dv.setUint16(lenPos, this.pos - start, true);
  }

  reset(): this {
    this.pos = 8;
    this.opCount = 0;
    return this;
  }

  fill(color: string | number): this {
    this.ensure(5);
    this.u8[this.pos++] = DRAW_OP_FILL_COLOR;
    this.dv.setUint32(this.pos, parseDrawColor(color), true);
    this.pos += 4;
    this.opCount++;
    return this;
  }

  stroke(color: string | number, width = 1): this {
    this.ensure(9);
    this.u8[this.pos++] = DRAW_OP_STROKE_COLOR;
    this.dv.setUint32(this.pos, parseDrawColor(color), true);
    this.dv.setFloat32(this.pos + 4, width, true);
    this.pos += 8;
    this.opCount++;
    return this;
  }

  linearGradient(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    stops: ReadonlyArray<NitroListDrawGradientStop>,
  ): this {
    const count = stops.length;
    if (count < 2) return this;
    this.ensure(1 + 16 + 2 + count * 8);
    this.u8[this.pos++] = DRAW_OP_LINEAR_GRADIENT;
    this.dv.setFloat32(this.pos, x1, true);
    this.dv.setFloat32(this.pos + 4, y1, true);
    this.dv.setFloat32(this.pos + 8, x2, true);
    this.dv.setFloat32(this.pos + 12, y2, true);
    this.dv.setUint16(this.pos + 16, count, true);
    this.pos += 18;
    for (let i = 0; i < count; i++) {
      const s = stops[i]!;
      this.dv.setUint32(this.pos, parseDrawColor(s.color), true);
      this.dv.setFloat32(this.pos + 4, s.position, true);
      this.pos += 8;
    }
    this.opCount++;
    return this;
  }

  rect(x: number, y: number, w: number, h: number, mode = DRAW_MODE_FILL): this {
    this.ensure(18);
    this.u8[this.pos++] = DRAW_OP_RECT;
    this.u8[this.pos++] = mode & 0xff;
    this.dv.setFloat32(this.pos, x, true);
    this.dv.setFloat32(this.pos + 4, y, true);
    this.dv.setFloat32(this.pos + 8, w, true);
    this.dv.setFloat32(this.pos + 12, h, true);
    this.pos += 16;
    this.opCount++;
    return this;
  }

  rrect(x: number, y: number, w: number, h: number, rx: number, ry = rx, mode = DRAW_MODE_FILL): this {
    this.ensure(26);
    this.u8[this.pos++] = DRAW_OP_RRECT;
    this.u8[this.pos++] = mode & 0xff;
    this.dv.setFloat32(this.pos, x, true);
    this.dv.setFloat32(this.pos + 4, y, true);
    this.dv.setFloat32(this.pos + 8, w, true);
    this.dv.setFloat32(this.pos + 12, h, true);
    this.dv.setFloat32(this.pos + 16, rx, true);
    this.dv.setFloat32(this.pos + 20, ry, true);
    this.pos += 24;
    this.opCount++;
    return this;
  }

  circle(cx: number, cy: number, radius: number, mode = DRAW_MODE_FILL): this {
    this.ensure(14);
    this.u8[this.pos++] = DRAW_OP_CIRCLE;
    this.u8[this.pos++] = mode & 0xff;
    this.dv.setFloat32(this.pos, cx, true);
    this.dv.setFloat32(this.pos + 4, cy, true);
    this.dv.setFloat32(this.pos + 8, radius, true);
    this.pos += 12;
    this.opCount++;
    return this;
  }

  oval(x: number, y: number, w: number, h: number, mode = DRAW_MODE_FILL): this {
    this.ensure(18);
    this.u8[this.pos++] = DRAW_OP_OVAL;
    this.u8[this.pos++] = mode & 0xff;
    this.dv.setFloat32(this.pos, x, true);
    this.dv.setFloat32(this.pos + 4, y, true);
    this.dv.setFloat32(this.pos + 8, w, true);
    this.dv.setFloat32(this.pos + 12, h, true);
    this.pos += 16;
    this.opCount++;
    return this;
  }

  line(x1: number, y1: number, x2: number, y2: number): this {
    this.ensure(17);
    this.u8[this.pos++] = DRAW_OP_LINE;
    this.dv.setFloat32(this.pos, x1, true);
    this.dv.setFloat32(this.pos + 4, y1, true);
    this.dv.setFloat32(this.pos + 8, x2, true);
    this.dv.setFloat32(this.pos + 12, y2, true);
    this.pos += 16;
    this.opCount++;
    return this;
  }

  /** Encodes flat `[x0, y0, x1, y1, ...]` vertices into a single native polyline/polygon draw op. */
  polyline(pointsXY: ReadonlyArray<number> | Float32Array, mode = DRAW_MODE_STROKE): this {
    const count = pointsXY.length >> 1;
    if (count < 2) return this;
    this.ensure(4 + count * 8);
    this.u8[this.pos++] = DRAW_OP_POLYLINE;
    this.u8[this.pos++] = mode & 0xff;
    this.dv.setUint16(this.pos, count, true);
    this.pos += 2;
    for (let i = 0; i < count; i++) {
      this.dv.setFloat32(this.pos, pointsXY[i * 2]!, true);
      this.dv.setFloat32(this.pos + 4, pointsXY[i * 2 + 1]!, true);
      this.pos += 8;
    }
    this.opCount++;
    return this;
  }

  arc(
    x: number,
    y: number,
    w: number,
    h: number,
    startAngleDeg: number,
    sweepAngleDeg: number,
    mode = DRAW_MODE_STROKE,
  ): this {
    this.ensure(26);
    this.u8[this.pos++] = DRAW_OP_ARC;
    this.u8[this.pos++] = mode & 0xff;
    this.dv.setFloat32(this.pos, x, true);
    this.dv.setFloat32(this.pos + 4, y, true);
    this.dv.setFloat32(this.pos + 8, w, true);
    this.dv.setFloat32(this.pos + 12, h, true);
    this.dv.setFloat32(this.pos + 16, startAngleDeg, true);
    this.dv.setFloat32(this.pos + 20, sweepAngleDeg, true);
    this.pos += 24;
    this.opCount++;
    return this;
  }

  path(d: string, mode = DRAW_MODE_FILL): this {
    if (!d) return this;
    this.ensure(2);
    this.u8[this.pos++] = DRAW_OP_PATH;
    this.u8[this.pos++] = mode & 0xff;
    this.writeUtf8String(d);
    this.opCount++;
    return this;
  }

  text(x: number, y: number, value: string, fontSize = 12, color: string | number = '#000000'): this {
    if (!value) return this;
    this.ensure(17);
    this.u8[this.pos++] = DRAW_OP_TEXT;
    this.dv.setFloat32(this.pos, x, true);
    this.dv.setFloat32(this.pos + 4, y, true);
    this.dv.setFloat32(this.pos + 8, fontSize, true);
    this.dv.setUint32(this.pos + 12, parseDrawColor(color), true);
    this.pos += 16;
    this.writeUtf8String(value);
    this.opCount++;
    return this;
  }

  clipRRect(x: number, y: number, w: number, h: number, rx: number, ry = rx): this {
    this.ensure(25);
    this.u8[this.pos++] = DRAW_OP_CLIP_RRECT;
    this.dv.setFloat32(this.pos, x, true);
    this.dv.setFloat32(this.pos + 4, y, true);
    this.dv.setFloat32(this.pos + 8, w, true);
    this.dv.setFloat32(this.pos + 12, h, true);
    this.dv.setFloat32(this.pos + 16, rx, true);
    this.dv.setFloat32(this.pos + 20, ry, true);
    this.pos += 24;
    this.opCount++;
    return this;
  }

  save(): this {
    this.ensure(1);
    this.u8[this.pos++] = DRAW_OP_SAVE;
    this.opCount++;
    return this;
  }

  restore(): this {
    this.ensure(1);
    this.u8[this.pos++] = DRAW_OP_RESTORE;
    this.opCount++;
    return this;
  }

  /** Finalizes the binary op stream into a compact base64 string and resets cursor for reuse. */
  finish(): string {
    this.dv.setUint32(0, NITRO_LIST_DRAW_MAGIC, true);
    this.dv.setUint32(4, this.opCount, true);
    const encoded = encodeBase64(this.u8, this.pos);
    this.pos = 8;
    this.opCount = 0;
    return encoded;
  }
}

const sharedWriter = new NitroListDrawWriter(1024);

/** Convenience helper that reuses a shared zero-alloc `NitroListDrawWriter` instance. */
export function buildNitroListDrawOps(draw: (w: NitroListDrawWriter) => void): string {
  sharedWriter.reset();
  draw(sharedWriter);
  return sharedWriter.finish();
}
