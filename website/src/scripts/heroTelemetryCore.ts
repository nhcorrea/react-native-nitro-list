export type TelemetryTheme = 'dark' | 'light';

export interface TelemetryState {
  speedKmh: number;
  sector: 'S1' | 'S2' | 'S3';
  isBraking: boolean;
  speedNorm: number;
  brakeIntensity: number;
  swayX: number;
}

export interface ParticleBufferSet {
  count: number;
  posSize: Float32Array;
  colorAlpha: Float32Array;
  meta: Float32Array;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function hash2d(x: number, y: number, seed = 0): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

/** Smooth 10-second qualifying-lap telemetry profile driving speed, braking glow, and apex sway. */
export function computeTelemetryState(timeSec: number): TelemetryState {
  const cycle = 10.0;
  const phase = ((timeSec % cycle) + cycle) % cycle;
  const norm = phase / cycle;

  let speedKmh: number;
  let isBraking = false;
  let brakeIntensity = 0;

  if (norm < 0.38) {
    const p = norm / 0.38;
    speedKmh = 310 + 28 * Math.sin(p * Math.PI * 0.5);
  } else if (norm < 0.56) {
    const p = (norm - 0.38) / 0.18;
    const ease = 0.5 - 0.5 * Math.cos(p * Math.PI);
    speedKmh = 338 - 112 * ease;
    isBraking = p > 0.08 && p < 0.92;
    brakeIntensity = isBraking ? Math.sin(((p - 0.08) / 0.84) * Math.PI) : 0;
  } else if (norm < 0.72) {
    const p = (norm - 0.56) / 0.16;
    speedKmh = 226 + 38 * p * p;
  } else {
    const p = (norm - 0.72) / 0.28;
    speedKmh = 264 + 46 * Math.sin(p * Math.PI * 0.5);
  }

  const sector: 'S1' | 'S2' | 'S3' = norm < 0.34 ? 'S1' : norm < 0.68 ? 'S2' : 'S3';
  const speedNorm = clamp((speedKmh - 220) / 120, 0.15, 1);
  const swayX = Math.sin(norm * Math.PI * 2) * 0.8 + Math.sin(norm * Math.PI * 4 + 0.7) * 0.2;

  return {
    speedKmh: Math.round(speedKmh),
    sector,
    isBraking,
    speedNorm,
    brakeIntensity: clamp(brakeIntensity, 0, 1),
    swayX,
  };
}

function estimateCarDepthZ(u: number, v: number, isWhiteBlade: boolean): number {
  const dxCenter = Math.abs(u - 0.5);

  // Rear wing and upper airbox arch sit furthest back
  if (v < 0.27 && dxCenter < 0.24) {
    return -0.34 + 0.14 * (v / 0.27);
  }

  // Central pointed V-nose cone projects strongly toward the camera
  if (dxCenter < 0.145 && v >= 0.23 && v <= 0.91) {
    const vProgress = clamp((v - 0.23) / (0.91 - 0.23), 0, 1);
    const wedge = 1.0 - clamp(dxCenter / 0.145, 0, 1);
    const baseNose = 0.06 + 0.4 * Math.sin(vProgress * Math.PI * 0.85) * (0.45 + 0.55 * wedge);
    return isWhiteBlade ? Math.max(baseNose, 0.18 + 0.26 * vProgress) : baseNose;
  }

  // Twin-element front wing sweeps forward near the center splitter
  if (v > 0.66) {
    const centerBias = 1.0 - clamp(dxCenter / 0.5, 0, 1);
    return 0.16 + 0.22 * centerBias;
  }

  // Front slick tires curve outward near the leading tread
  if ((u < 0.23 || u > 0.77) && v >= 0.29 && v <= 0.72) {
    const tireMidU = u < 0.5 ? 0.14 : 0.86;
    const crown = 1.0 - clamp(Math.abs(u - tireMidU) / 0.09, 0, 1);
    return 0.05 + 0.14 * crown;
  }

  // Sidepods, air intakes, and suspension arms
  return -0.06 + 0.12 * clamp(1.0 - dxCenter * 1.4, 0, 1);
}

/** Samples opaque silhouette pixels and Sobel contours from the F1 artwork into 3D particle buffers. */
export function extractCarParticles(imageData: ImageData): ParticleBufferSet {
  const { width, height, data } = imageData;
  const lum = new Float32Array(width * height);

  for (let i = 0; i < width * height; i++) {
    const off = i * 4;
    const alpha = data[off + 3]! / 255;
    const luma = (data[off]! * 0.299 + data[off + 1]! * 0.587 + data[off + 2]! * 0.114) / 255;
    lum[i] = luma * alpha + 0.18 * alpha;
  }

  // Pre-allocate upper bound then trim to exact emitted particle count
  const maxParticles = Math.min(11500, width * height);
  const posSize = new Float32Array(maxParticles * 4);
  const colorAlpha = new Float32Array(maxParticles * 4);
  const meta = new Float32Array(maxParticles * 4);

  let count = 0;

  for (let y = 1; y < height - 1 && count < maxParticles; y++) {
    for (let x = 1; x < width - 1 && count < maxParticles; x++) {
      const idx = y * width + x;
      const off = idx * 4;
      const a = data[off + 3]!;
      if (a < 50) continue;

      const r = data[off]! / 255;
      const g = data[off + 1]! / 255;
      const b = data[off + 2]! / 255;
      const rawLuma = r * 0.299 + g * 0.587 + b * 0.114;

      // 3x3 Sobel edge detection combining luminance and silhouette alpha
      const tl = lum[(y - 1) * width + (x - 1)]!;
      const t = lum[(y - 1) * width + x]!;
      const tr = lum[(y - 1) * width + (x + 1)]!;
      const l = lum[y * width + (x - 1)]!;
      const ri = lum[y * width + (x + 1)]!;
      const bl = lum[(y + 1) * width + (x - 1)]!;
      const bo = lum[(y + 1) * width + x]!;
      const br = lum[(y + 1) * width + (x + 1)]!;

      const gx = -tl - 2 * l - bl + tr + 2 * ri + br;
      const gy = -tl - 2 * t - tr + bl + 2 * bo + br;
      const edgeMag = clamp(Math.hypot(gx, gy) / 1.35, 0, 1);

      const u = (x + 0.5) / width;
      const v = (y + 0.5) / height;
      const nx = u * 2 - 1;
      const ny = 1 - v * 2;

      const isWhiteBlade = r > 0.78 && g > 0.78 && b > 0.78 && Math.abs(nx) < 0.22;
      const isRedBody = r - Math.max(g, b) > 0.14;
      const isDarkCarbon = rawLuma < 0.24 && !isRedBody;
      const isEdge = edgeMag > 0.24;

      const rand = hash2d(x, y, 1);
      const rand2 = hash2d(x, y, 2);

      // Keep crisp contours and white nose blade dense, thin interior carbon/red pixels
      let keepProb = 0.24;
      if (isWhiteBlade) keepProb = 0.85;
      else if (isEdge) keepProb = 0.92;
      else if (isRedBody) keepProb = 0.44;
      else if (isDarkCarbon) keepProb = 0.18;

      if (rand > keepProb) continue;

      const z = estimateCarDepthZ(u, v, isWhiteBlade);
      const jitterX = (rand - 0.5) * (2.0 / width);
      const jitterY = (rand2 - 0.5) * (2.0 / height);

      let kind = 0;
      let size = 1.9 + rand2 * 1.4;
      let cr = r;
      let cg = g;
      let cb = b;
      let calpha = 0.78;

      if (isWhiteBlade) {
        kind = 1;
        size = 2.2 + rand2 * 2.0;
        cr = 1.0;
        cg = 0.96;
        cb = 0.97;
        calpha = 0.92;
      } else if (isEdge && (Math.abs(nx) > 0.58 || ny < -0.32 || v < 0.26) && hash2d(x, y, 3) < 0.16) {
        // Detached wingtip & tire shoulder vortex trail sparks
        kind = 2;
        size = 2.0 + rand2 * 1.8;
        cr = isDarkCarbon ? 0.92 : 1.0;
        cg = isDarkCarbon ? 0.72 : 0.34;
        cb = isDarkCarbon ? 0.78 : 0.3;
        calpha = 0.88;
      } else if (isEdge && isDarkCarbon) {
        // Crisp chrome-silver silhouette outline along carbon tires and endplates
        size = 2.1 + rand2 * 1.5;
        cr = 0.84;
        cg = 0.87;
        cb = 0.95;
        calpha = 0.74;
      } else if (isEdge && isRedBody) {
        size = 2.2 + rand2 * 1.7;
        cr = 1.0;
        cg = 0.24;
        cb = 0.26;
        calpha = 0.9;
      } else if (isRedBody) {
        const coralMix = clamp(b * 0.3 + g * 0.7, 0, 0.55);
        cr = 0.94 + 0.06 * coralMix;
        cg = 0.09 + 0.34 * coralMix;
        cb = 0.16 + 0.2 * coralMix;
        calpha = 0.55 + 0.25 * rand;
      } else {
        // Dark carbon subtle gunmetal twinkle
        size = 1.5 + rand2 * 1.1;
        cr = 0.36;
        cg = 0.38;
        cb = 0.45;
        calpha = 0.38 + 0.18 * rand;
      }

      const p4 = count * 4;
      posSize[p4] = nx + jitterX;
      posSize[p4 + 1] = ny + jitterY;
      posSize[p4 + 2] = z;
      posSize[p4 + 3] = size;

      colorAlpha[p4] = cr;
      colorAlpha[p4 + 1] = cg;
      colorAlpha[p4 + 2] = cb;
      colorAlpha[p4 + 3] = calpha;

      meta[p4] = hash2d(x, y, 4);
      meta[p4 + 1] = 0.45 + 0.55 * hash2d(x, y, 5);
      meta[p4 + 2] = kind;
      meta[p4 + 3] = Math.atan2(ny, nx);

      count++;
    }
  }

  return {
    count,
    posSize: posSize.subarray(0, count * 4),
    colorAlpha: colorAlpha.subarray(0, count * 4),
    meta: meta.subarray(0, count * 4),
  };
}

/** Generates ~4,800 Astra-style curved-horizon starlight and perspective slipstream particles. */
export function createCosmosParticles(count = 4800): ParticleBufferSet {
  const safeCount = Math.max(500, Math.floor(count));
  const posSize = new Float32Array(safeCount * 4);
  const colorAlpha = new Float32Array(safeCount * 4);
  const meta = new Float32Array(safeCount * 4);

  for (let i = 0; i < safeCount; i++) {
    const r1 = hash2d(i, 11, 7);
    const r2 = hash2d(i, 23, 13);
    const r3 = hash2d(i, 37, 19);
    const r4 = hash2d(i, 53, 29);
    const r5 = hash2d(i, 71, 31);

    const isSlipstream = i >= Math.floor(safeCount * 0.72);
    let x: number;
    let y: number;
    let z: number;
    let size: number;
    let alpha: number;
    let kind: number;

    if (!isSlipstream) {
      // Kind 3: Astra curved galaxy horizon canopy + sparse high field stars
      kind = 3;
      x = (r1 * 2 - 1) * 1.18;
      const domeArc = -0.18 - 0.36 * x * x;
      const inDenseBelt = r2 < 0.74;
      if (inDenseBelt) {
        const gauss = ((r3 + r4) * 0.5 - 0.5) * 0.62;
        y = domeArc + gauss;
      } else {
        y = -0.85 + r3 * 1.82;
      }
      z = (r5 - 0.5) * 0.9;
      size = inDenseBelt ? 1.3 + r5 * 2.4 : 1.1 + r5 * 2.0;
      alpha = inDenseBelt ? 0.32 + 0.52 * r3 : 0.16 + 0.4 * r4;
    } else {
      // Kind 4: Forward perspective slipstream particles rushing from behind the car
      kind = 4;
      const angle = (r1 * 2 - 1) * Math.PI;
      const ringRadius = 0.24 + r2 * 0.95;
      x = Math.cos(angle) * ringRadius * 1.25;
      y = -0.32 + Math.sin(angle) * ringRadius * 0.55;
      z = r3;
      size = 1.4 + r4 * 2.2;
      alpha = 0.4 + 0.5 * r5;
    }

    // Palette split: ~55% starlight white/pale silver, ~30% crimson/scarlet, ~15% warm amber-coral
    let cr: number;
    let cg: number;
    let cb: number;
    if (r4 < 0.55) {
      cr = 0.95;
      cg = 0.97;
      cb = 1.0;
    } else if (r4 < 0.85) {
      cr = 1.0;
      cg = 0.2 + 0.14 * r5;
      cb = 0.26 + 0.12 * r3;
    } else {
      cr = 1.0;
      cg = 0.68 + 0.14 * r5;
      cb = 0.52 + 0.14 * r2;
    }

    const p4 = i * 4;
    posSize[p4] = x;
    posSize[p4 + 1] = y;
    posSize[p4 + 2] = z;
    posSize[p4 + 3] = size;

    colorAlpha[p4] = cr;
    colorAlpha[p4 + 1] = cg;
    colorAlpha[p4 + 2] = cb;
    colorAlpha[p4 + 3] = alpha;

    meta[p4] = r3;
    meta[p4 + 1] = 0.4 + 0.6 * r5;
    meta[p4 + 2] = kind;
    meta[p4 + 3] = Math.atan2(y + 0.32, x);
  }

  return {
    count: safeCount,
    posSize,
    colorAlpha,
    meta,
  };
}
