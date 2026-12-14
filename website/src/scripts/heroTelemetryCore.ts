export type TelemetryTheme = 'dark' | 'light';

export interface TelemetryCell {
  char: string;
  color: string;
  alpha: number;
}

export interface TelemetryFrame {
  cols: number;
  rows: number;
  cells: TelemetryCell[];
  speedKmh: number;
  sector: 'S1' | 'S2' | 'S3';
  isBraking: boolean;
}

interface ThemePalette {
  flowDim: string;
  flowMid: string;
  flowBright: string;
  redShadow: string;
  redPrimary: string;
  redBright: string;
  redCoral: string;
  whitePrimary: string;
  tireFill: string;
  tireRim: string;
  suspension: string;
  cockpitFrame: string;
  helmet: string;
}

const DARK_PALETTE: ThemePalette = {
  flowDim: '#3f3f46',
  flowMid: '#52525b',
  flowBright: '#71717a',
  redShadow: '#94191a',
  redPrimary: '#e11d2e',
  redBright: '#ff3b47',
  redCoral: '#f47a70',
  whitePrimary: '#ffffff',
  tireFill: '#a1a1aa',
  tireRim: '#71717a',
  suspension: '#71717a',
  cockpitFrame: '#52525b',
  helmet: '#facc15',
};

const LIGHT_PALETTE: ThemePalette = {
  flowDim: '#a1a1aa',
  flowMid: '#71717a',
  flowBright: '#52525b',
  redShadow: '#880a1e',
  redPrimary: '#c8102e',
  redBright: '#e11d2e',
  redCoral: '#e05a52',
  whitePrimary: '#18181b',
  tireFill: '#18181b',
  tireRim: '#3f3f46',
  suspension: '#52525b',
  cockpitFrame: '#27272a',
  helmet: '#ca8a04',
};

// 25x11 front-facing open-wheel monoposto echoing the brand mark geometry
const SPRITE_ROWS = [
  '       [===/^\\===]       ',
  '       |==/ o \\==|       ',
  '     /===/#####\\===\\     ',
  ' .--. /-|##%#%##|-\\ .--. ',
  ' |##|-/-|##%#%##|-\\-|##| ',
  ' |##|-\\=|\\#%#%#/|=/-|##| ',
  ' |##|    \\##%##/    |##| ',
  ' ./====\\  \\#%#/  /====\\. ',
  '|=+====\\   \\#/   /====+=|',
  '/========\\  V  /========\\',
  '\\_______/===+===\\_______/',
] as const;

export const HERO_STATIC_ASCII = SPRITE_ROWS.join('\n');

const SPRITE_W = 25;
const SPRITE_H = 11;
const CENTER_COL = 12;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function hash2d(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function getTelemetryState(timeSec: number): {
  speedKmh: number;
  sector: 'S1' | 'S2' | 'S3';
  isBraking: boolean;
  airflowPhase: number;
} {
  // Seamless 9-second qualifying-lap speed profile
  const cycle = 9.0;
  const phase = ((timeSec % cycle) + cycle) % cycle;
  const norm = phase / cycle;

  let speedKmh: number;
  let isBraking = false;
  if (norm < 0.36) {
    const p = norm / 0.36;
    speedKmh = 312 + 24 * Math.sin(p * Math.PI * 0.5);
  } else if (norm < 0.54) {
    const p = (norm - 0.36) / 0.18;
    const ease = 0.5 - 0.5 * Math.cos(p * Math.PI);
    speedKmh = 336 - 108 * ease;
    isBraking = p > 0.12 && p < 0.88;
  } else if (norm < 0.68) {
    const p = (norm - 0.54) / 0.14;
    speedKmh = 228 + 36 * p * p;
  } else {
    const p = (norm - 0.68) / 0.32;
    speedKmh = 264 + 48 * Math.sin(p * Math.PI * 0.5);
  }

  const sector: 'S1' | 'S2' | 'S3' = norm < 0.34 ? 'S1' : norm < 0.68 ? 'S2' : 'S3';
  // Smooth continuous phase integral proxy so tunnel flow expands monotonically
  const airflowPhase = timeSec * 7.2;

  return {
    speedKmh: Math.round(speedKmh),
    sector,
    isBraking,
    airflowPhase,
  };
}

function colorizeSpriteCell(
  ch: string,
  sx: number,
  sy: number,
  isBraking: boolean,
  brakePulse: number,
  p: ThemePalette
): TelemetryCell {
  // 1. Rear wing & cockpit arch (rows 0-1)
  if (sy <= 1) {
    if (sy === 1 && sx === CENTER_COL && ch === 'o') {
      return { char: ch, color: p.helmet, alpha: 1 };
    }
    if (ch === '[' || ch === ']' || ch === '|') {
      return { char: ch, color: p.cockpitFrame, alpha: 0.92 };
    }
    if (ch === '/' || ch === '\\' || ch === '^') {
      return { char: ch, color: p.redPrimary, alpha: 0.96 };
    }
    return { char: ch, color: p.redPrimary, alpha: 0.92 };
  }

  // 2. Front slick tires (rows 3-6, outer columns 1..4 & 20..23)
  if (sy >= 3 && sy <= 6 && (sx <= 4 || sx >= SPRITE_W - 5)) {
    if (ch === '.' || ch === '-' || ch === '|') {
      return { char: ch, color: p.tireRim, alpha: 0.9 };
    }
    return { char: ch, color: p.tireFill, alpha: 0.92 };
  }

  // 3. Suspension wishbones & brake-duct heat glow (rows 3-6, cols 5..8 & 16..19)
  if (sy >= 3 && sy <= 6 && ((sx >= 5 && sx <= 8) || (sx >= 16 && sx <= 19))) {
    // Inner brake disc heat highlight during heavy apex braking
    if (isBraking && (sy === 4 || sy === 5) && (sx === 5 || sx === 19)) {
      return {
        char: '*',
        color: p.redBright,
        alpha: 0.65 + 0.35 * brakePulse,
      };
    }
    if (ch === '=' && sy === 3) {
      return { char: ch, color: sx < CENTER_COL ? p.redShadow : p.redPrimary, alpha: 0.9 };
    }
    if (ch === '/' || ch === '\\' || ch === '-' || ch === '=') {
      return { char: ch, color: p.suspension, alpha: 0.84 };
    }
    if (ch === '|') {
      return { char: ch, color: p.cockpitFrame, alpha: 0.9 };
    }
  }

  // 4. Central faceted V-nose cone (left shadow, red ridge, single unbroken white specular blade, coral bevel)
  if (sy >= 2 && sy <= 9 && sx >= 9 && sx <= 15) {
    const isNoseCore =
      (sy === 2 && sx >= 9 && sx <= 15) ||
      (sy >= 3 && sy <= 5 && sx >= 9 && sx <= 15) ||
      (sy === 6 && sx >= 9 && sx <= 15) ||
      (sy === 7 && sx >= 10 && sx <= 14) ||
      (sy === 8 && sx >= 11 && sx <= 13) ||
      (sy === 9 && sx === 12);

    if (isNoseCore) {
      // Single bold white specular blade tapering toward nose tip (matches brand mark)
      const isWhiteBlade =
        (sy >= 2 && sy <= 4 && sx === 13) ||
        (sy >= 5 && sy <= 6 && (sx === 12 || sx === 13)) ||
        (sy >= 7 && sy <= 8 && sx === 12);
      if (isWhiteBlade) {
        return { char: ch, color: p.whitePrimary, alpha: 0.98 };
      }
      // Coral bevel facet immediately right of white blade
      const isCoralFacet =
        (sy >= 2 && sy <= 5 && sx === 14) ||
        (sy >= 6 && sy <= 7 && sx === 13);
      if (isCoralFacet) {
        return { char: ch, color: p.redCoral, alpha: 0.94 };
      }
      // Left dark shadow bevel
      if (sx <= 10 || (sx === 11 && sy >= 4 && sy <= 7)) {
        return { char: ch, color: p.redShadow, alpha: 0.96 };
      }
      // Nose tip V
      if (sy === 9 && sx === 12) {
        return { char: ch, color: p.redBright, alpha: 1 };
      }
      return { char: ch, color: p.redPrimary, alpha: 0.96 };
    }
  }

  // 5. Twin-element front wing & lower V-splitter (rows 7-10)
  if (sy >= 7 && sy <= 10) {
    if (sy === 10) {
      if (ch === '+') return { char: ch, color: p.redPrimary, alpha: 0.95 };
      if (ch === '=') return { char: ch, color: p.redShadow, alpha: 0.9 };
      return { char: ch, color: p.cockpitFrame, alpha: 0.9 };
    }
    if (ch === '|' || ch === '.') {
      return { char: ch, color: p.tireRim, alpha: 0.92 };
    }
    if (ch === '+') {
      return { char: ch, color: p.redBright, alpha: 0.98 };
    }
    return { char: ch, color: p.redPrimary, alpha: 0.95 };
  }

  // Shoulder curves on row 2
  if (sy === 2) {
    return {
      char: ch,
      color: sx < CENTER_COL ? p.redShadow : p.redPrimary,
      alpha: 0.94,
    };
  }

  return { char: ch, color: p.redPrimary, alpha: 0.9 };
}

export function computeTelemetryFrame(
  colsInput: number,
  rowsInput: number,
  timeSec: number,
  pointerNorm = 0,
  theme: TelemetryTheme = 'dark'
): TelemetryFrame {
  const cols = Math.max(32, Math.floor(colsInput));
  const rows = Math.max(16, Math.floor(rowsInput));
  const p = theme === 'light' ? LIGHT_PALETTE : DARK_PALETTE;
  const safePointer = clamp(Number.isFinite(pointerNorm) ? pointerNorm : 0, -1, 1);

  const { speedKmh, sector, isBraking, airflowPhase } = getTelemetryState(timeSec);
  const brakePulse = 0.5 + 0.5 * Math.sin(timeSec * 16.0);

  // Subtle horizontal camera lean from pointer + gentle track breathing
  const subtleTrackLean = 1.2 * Math.sin((timeSec * Math.PI * 2) / 9.0);
  const offsetX = clamp(Math.round(subtleTrackLean + safePointer * 2.5), -4, 4);

  const carLeft = clamp(
    Math.round((cols - SPRITE_W) * 0.5) + offsetX,
    2,
    Math.max(2, cols - SPRITE_W - 2)
  );
  const carTop = clamp(Math.round((rows - SPRITE_H) * 0.5), 1, Math.max(1, rows - SPRITE_H - 1));
  const carBottom = carTop + SPRITE_H - 1;

  // Radial wind-tunnel stagnation point anchored at the nosecone tip
  const originX = carLeft + CENTER_COL;
  const originY = carTop + 5.5;
  const speedNorm = clamp((speedKmh - 210) / 140, 0.2, 1);

  const cells: TelemetryCell[] = new Array(cols * rows);

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const idx = row * cols + col;

      // 1. Front-facing F1 monoposto sprite
      if (row >= carTop && row <= carBottom && col >= carLeft && col < carLeft + SPRITE_W) {
        const sx = col - carLeft;
        const sy = row - carTop;
        const ch = SPRITE_ROWS[sy]![sx]!;
        if (ch !== ' ') {
          cells[idx] = colorizeSpriteCell(ch, sx, sy, isBraking, brakePulse, p);
          continue;
        }
      }

      // 2. Radial CFD wind-tunnel streamlines flowing outward from nosecone
      const dx = (col - originX) * 0.62 - safePointer * 1.4;
      const dy = row - originY;
      const radialDist = Math.sqrt(dx * dx + dy * dy);
      const angle = Math.atan2(dy, dx);

      // Quantized angular ray lanes + radially outward traveling pulse
      const rayBand = Math.abs(Math.sin(angle * 7.0 + safePointer * 0.35));
      const wave = 0.5 + 0.5 * Math.sin(radialDist * 0.92 - airflowPhase * (0.75 + 0.45 * speedNorm));
      const jitter = hash2d(col, row + Math.floor(airflowPhase * 0.6));
      const energy = wave * (0.55 + 0.45 * rayBand) * speedNorm;

      // Ground-effect & aero pressure deflection around front wingtips (kept quiet so wing reads cleanly)
      const nearWing =
        row >= carTop + 6 &&
        row <= carBottom + 1 &&
        Math.abs(col - originX) >= 13 &&
        Math.abs(col - originX) <= 17;

      if (nearWing && wave > 0.58) {
        const sideChar = col < originX ? (row < originY + 3 ? '/' : '-') : row < originY + 3 ? '\\' : '-';
        const isTipAccent = Math.abs(col - originX) === 13 && wave > 0.86;
        cells[idx] = {
          char: wave > 0.78 ? sideChar : ':',
          color: isTipAccent ? p.redPrimary : p.flowBright,
          alpha: clamp(0.2 + 0.34 * wave, 0.16, 0.56),
        };
        continue;
      }

      // Outer radial speed streaks
      if (radialDist > 6.5 && rayBand > 0.86 && wave > 0.62) {
        let streamChar = '·';
        if (Math.abs(dx) > Math.abs(dy) * 1.3) {
          streamChar = wave > 0.82 ? '-' : ':';
        } else if (dx * dy > 0) {
          streamChar = '\\';
        } else if (dx * dy < 0) {
          streamChar = '/';
        } else {
          streamChar = '|';
        }

        const isRedStreak = isBraking ? radialDist < 12 && wave > 0.8 : wave > 0.88 && jitter > 0.55;
        cells[idx] = {
          char: streamChar,
          color: isRedStreak ? p.redPrimary : wave > 0.76 ? p.flowBright : p.flowMid,
          alpha: clamp(0.18 + 0.38 * energy, 0.14, isRedStreak ? 0.62 : 0.48),
        };
        continue;
      }

      if (energy > 0.46 && jitter > 0.32) {
        cells[idx] = {
          char: energy > 0.62 ? ':' : '·',
          color: p.flowDim,
          alpha: clamp(0.14 + 0.22 * energy, 0.1, 0.34),
        };
        continue;
      }

      if ((col + row) % 5 === 0 && jitter > 0.7) {
        cells[idx] = {
          char: '.',
          color: p.flowDim,
          alpha: 0.14,
        };
        continue;
      }

      cells[idx] = {
        char: ' ',
        color: p.flowDim,
        alpha: 0,
      };
    }
  }

  return {
    cols,
    rows,
    cells,
    speedKmh,
    sector,
    isBraking,
  };
}
