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
  trackDim: string;
  trackMid: string;
  trackBright: string;
  curbRed: string;
  curbWhite: string;
  redPrimary: string;
  redBright: string;
  redGlow: string;
  whitePrimary: string;
  tireFill: string;
  suspension: string;
  cockpitFrame: string;
  helmet: string;
}

const DARK_PALETTE: ThemePalette = {
  trackDim: '#3f3f46',
  trackMid: '#52525b',
  trackBright: '#71717a',
  curbRed: '#e11d2e',
  curbWhite: '#d4d4d8',
  redPrimary: '#e11d2e',
  redBright: '#ff3b47',
  redGlow: '#ff2a3c',
  whitePrimary: '#f5f5f7',
  tireFill: '#d4d4d8',
  suspension: '#71717a',
  cockpitFrame: '#27272a',
  helmet: '#facc15',
};

const LIGHT_PALETTE: ThemePalette = {
  trackDim: '#a1a1aa',
  trackMid: '#71717a',
  trackBright: '#52525b',
  curbRed: '#c8102e',
  curbWhite: '#27272a',
  redPrimary: '#c8102e',
  redBright: '#e11d2e',
  redGlow: '#dc2626',
  whitePrimary: '#18181b',
  tireFill: '#18181b',
  suspension: '#52525b',
  cockpitFrame: '#3f3f46',
  helmet: '#ca8a04',
};

const SPRITE_ROWS = [
  '      ^      ',
  '[=====#=====]',
  ' #-/  |  \\-# ',
  ' #-\\  #  /-# ',
  '   /=###=\\   ',
  '   |#| |#|   ',
  '   |#|o|#|   ',
  '   \\=###=/   ',
  '[#-/  #  \\-#]',
  '[#-\\  *  /-#]',
  ' [=========] ',
] as const;

export const HERO_STATIC_ASCII = SPRITE_ROWS.join('\n');

const SPRITE_W = 13;
const SPRITE_H = 11;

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
  lateralNorm: number;
  curveBias: number;
} {
  // Seamless 9-second qualifying-lap telemetry cycle
  const cycle = 9.0;
  const phase = ((timeSec % cycle) + cycle) % cycle;
  const norm = phase / cycle;

  // High-speed straight -> sharp apex braking -> full-throttle exit
  let speedKmh: number;
  let isBraking = false;
  if (norm < 0.36) {
    // High-speed straight acceleration (312 -> 336 km/h)
    const p = norm / 0.36;
    speedKmh = 312 + 24 * Math.sin(p * Math.PI * 0.5);
  } else if (norm < 0.54) {
    // Heavy braking into chicane apex (336 -> 228 km/h)
    const p = (norm - 0.36) / 0.18;
    const ease = 0.5 - 0.5 * Math.cos(p * Math.PI);
    speedKmh = 336 - 108 * ease;
    isBraking = p > 0.12 && p < 0.88;
  } else if (norm < 0.68) {
    // Apex hold & throttle pickup (228 -> 264 km/h)
    const p = (norm - 0.54) / 0.14;
    speedKmh = 228 + 36 * p * p;
  } else {
    // Exit traction out of turn (264 -> 312 km/h)
    const p = (norm - 0.68) / 0.32;
    speedKmh = 264 + 48 * Math.sin(p * Math.PI * 0.5);
  }

  const sector: 'S1' | 'S2' | 'S3' = norm < 0.34 ? 'S1' : norm < 0.68 ? 'S2' : 'S3';

  // Smooth racing line oscillation
  const lateralNorm =
    0.58 * Math.sin((timeSec * Math.PI * 2) / 9.0) +
    0.22 * Math.sin((timeSec * Math.PI * 2) / 4.5 + 0.8);

  const curveBias = Math.cos((timeSec * Math.PI * 2) / 9.0);

  return {
    speedKmh: Math.round(speedKmh),
    sector,
    isBraking,
    lateralNorm: clamp(lateralNorm, -1, 1),
    curveBias,
  };
}

function colorizeSpriteCell(
  ch: string,
  sx: number,
  sy: number,
  rainLightPulse: number,
  p: ThemePalette
): TelemetryCell {
  // Nosecone tip & center white livery spine
  if (sy === 0 && ch === '^') {
    return { char: ch, color: p.whitePrimary, alpha: 0.98 };
  }
  if (sy === 1) {
    if (ch === '#') return { char: ch, color: p.whitePrimary, alpha: 0.95 };
    if (ch === '[' || ch === ']') return { char: ch, color: p.redBright, alpha: 0.96 };
    return { char: ch, color: p.redPrimary, alpha: 0.95 };
  }

  // Open tires & suspension arms (rows 2-3 front, rows 8-9 rear)
  if (sy === 2 || sy === 3 || sy === 8 || sy === 9) {
    if (sx <= 1 || sx >= SPRITE_W - 2) {
      if (ch === '[' || ch === ']') {
        return { char: ch, color: p.suspension, alpha: 0.85 };
      }
      return { char: ch, color: p.tireFill, alpha: 0.92 };
    }
    if (ch === '-' || ch === '/' || ch === '\\') {
      return { char: ch, color: p.suspension, alpha: 0.78 };
    }
    if (sy === 9 && sx === 6 && ch === '*') {
      // Pulsing rear rain light
      return { char: ch, color: p.redGlow, alpha: 0.55 + 0.45 * rainLightPulse };
    }
    if (ch === '|') {
      return { char: ch, color: p.whitePrimary, alpha: 0.95 };
    }
    return { char: ch, color: p.redPrimary, alpha: 0.95 };
  }

  // Sidepods, cockpit & driver helmet (rows 4-7)
  if (sy >= 4 && sy <= 7) {
    if (sy === 6 && sx === 6 && ch === 'o') {
      return { char: ch, color: p.helmet, alpha: 1 };
    }
    if (sx === 5 || sx === 7) {
      if (ch === '|') return { char: ch, color: p.cockpitFrame, alpha: 0.9 };
      return { char: ch, color: p.whitePrimary, alpha: 0.92 };
    }
    if (sx === 6 && ch === '#') {
      return { char: ch, color: p.whitePrimary, alpha: 0.94 };
    }
    return { char: ch, color: p.redPrimary, alpha: 0.95 };
  }

  // Rear wing (row 10)
  if (sy === 10) {
    if (ch === '[' || ch === ']') return { char: ch, color: p.redBright, alpha: 0.96 };
    return { char: ch, color: p.redPrimary, alpha: 0.95 };
  }

  return { char: ch, color: p.whitePrimary, alpha: 0.9 };
}

export function computeTelemetryFrame(
  colsInput: number,
  rowsInput: number,
  timeSec: number,
  pointerNorm = 0,
  theme: TelemetryTheme = 'dark'
): TelemetryFrame {
  const cols = Math.max(24, Math.floor(colsInput));
  const rows = Math.max(16, Math.floor(rowsInput));
  const p = theme === 'light' ? LIGHT_PALETTE : DARK_PALETTE;
  const safePointer = clamp(Number.isFinite(pointerNorm) ? pointerNorm : 0, -1, 1);

  const { speedKmh, sector, isBraking, lateralNorm, curveBias } = getTelemetryState(timeSec);

  // Car placement: higher vertically so trailing wet-track slipstream wake has rich runway
  const maxTravelCols = Math.max(2, Math.floor((cols - SPRITE_W) * 0.34));
  const combinedLateral = clamp(lateralNorm * 0.72 + safePointer * 0.55, -1, 1);
  const carCenterCol = Math.round((cols - 1) * 0.5 + combinedLateral * maxTravelCols);
  const carLeft = clamp(carCenterCol - Math.floor(SPRITE_W / 2), 2, Math.max(2, cols - SPRITE_W - 2));
  const carTop = clamp(Math.round(rows * 0.14), 1, Math.max(1, rows - SPRITE_H - 4));
  const carBottom = carTop + SPRITE_H - 1;

  // Scroll rate advances smoothly with telemetry speed
  const scrollRows = timeSec * (speedKmh / 11.5);
  const rainLightPulse = 0.5 + 0.5 * Math.sin(timeSec * 14.0);
  const leftTrackCol = 1;
  const rightTrackCol = cols - 2;

  const cells: TelemetryCell[] = new Array(cols * rows);

  for (let row = 0; row < rows; row++) {
    const worldRow = Math.floor(row - scrollRows);
    const curbSkew = Math.round(Math.sin((row - scrollRows * 0.5) * 0.18) * curveBias * 0.8);
    const leftEdge = clamp(leftTrackCol + Math.max(0, curbSkew), 0, cols - 1);
    const rightEdge = clamp(rightTrackCol + Math.min(0, curbSkew), 0, cols - 1);

    for (let col = 0; col < cols; col++) {
      const idx = row * cols + col;
      const dx = col - (carLeft + 6);
      const absDx = Math.abs(dx);

      // 1. Check F1 sprite bounds first
      if (row >= carTop && row <= carBottom && col >= carLeft && col < carLeft + SPRITE_W) {
        const sx = col - carLeft;
        const sy = row - carTop;
        const ch = SPRITE_ROWS[sy]![sx]!;
        if (ch !== ' ') {
          cells[idx] = colorizeSpriteCell(ch, sx, sy, rainLightPulse, p);
          continue;
        }
      }

      // 2. Track borders & apex curbs
      if (col === leftEdge || col === rightEdge) {
        const curbPhase = ((worldRow % 4) + 4) % 4;
        const isApex = Math.abs(curveBias) > 0.35;
        if (isApex && curbPhase < 2) {
          cells[idx] = {
            char: ':',
            color: curbPhase === 0 ? p.curbRed : p.curbWhite,
            alpha: 0.65,
          };
        } else {
          cells[idx] = {
            char: curbPhase % 2 === 0 ? '|' : '.',
            color: p.trackMid,
            alpha: 0.35,
          };
        }
        continue;
      }

      // 3. Rear aerodynamic slipstream & V-shaped wet-track rooster-tail wake
      if (row > carBottom) {
        const distY = row - carBottom;
        const wakeSpread = 3.2 + distY * 0.72;
        if (absDx <= wakeSpread) {
          const coreFactor = 1 - absDx / wakeSpread;
          const fadeY = clamp(1 - distY / (rows - carBottom + 1.5), 0.14, 1);
          const noise = hash2d(col, worldRow);
          const intensity = coreFactor * fadeY * (0.68 + 0.32 * noise);

          // Twin rear-tire spray trails + central rain-light plume
          const isCenterPlume = absDx <= 1.2 && distY <= 6;
          const tireTrailCenter = 4.6 + distY * 0.38;
          const isWheelVortex = Math.abs(absDx - tireTrailCenter) <= 1.35 && distY <= 7;

          let char = '.';
          if (intensity > 0.66) char = '#';
          else if (intensity > 0.5) char = '%';
          else if (intensity > 0.35) char = '*';
          else if (intensity > 0.23) char = '+';
          else if (intensity > 0.13) char = ':';
          else if (noise > 0.3) char = '·';

          if (isCenterPlume) {
            cells[idx] = {
              char,
              color: p.redGlow,
              alpha: clamp(0.32 + 0.52 * intensity * (0.6 + 0.4 * rainLightPulse), 0.16, 0.88),
            };
            continue;
          }

          if (isWheelVortex) {
            cells[idx] = {
              char: noise > 0.45 ? ':' : '·',
              color: p.trackBright,
              alpha: clamp(0.24 + 0.42 * fadeY, 0.14, 0.62),
            };
            continue;
          }

          if (intensity > 0.18) {
            cells[idx] = {
              char,
              color: intensity > 0.42 ? p.trackBright : p.trackMid,
              alpha: clamp(0.16 + 0.44 * intensity, 0.1, 0.66),
            };
            continue;
          }
        }
      }

      // 4. Subtle single-row aerodynamic bow-wave ahead of front wing
      if (row === carTop - 1 && absDx >= 1 && absDx <= 5) {
        const waveChar = absDx <= 2 ? (dx < 0 ? '/' : '\\') : '·';
        cells[idx] = {
          char: waveChar,
          color: absDx <= 2 ? p.redPrimary : p.trackBright,
          alpha: absDx <= 2 ? 0.38 : 0.24,
        };
        continue;
      }

      // 5. Braking energy glow around front wheels during apex deceleration
      if (isBraking && (row === carTop + 2 || row === carTop + 3) && absDx === 6) {
        cells[idx] = {
          char: ':',
          color: p.redBright,
          alpha: 0.78,
        };
        continue;
      }

      // 6. Quiet background OpenAI-style ASCII speed-stream field
      const fieldNoise = hash2d(col * 1.7, worldRow);
      const streakNoise = hash2d(col * 3.1, Math.floor(worldRow / 2));
      const speedDensity = clamp((speedKmh - 210) / 140, 0.15, 1);

      if (streakNoise > 0.91 - speedDensity * 0.06) {
        cells[idx] = {
          char: '|',
          color: p.trackMid,
          alpha: 0.28,
        };
      } else if (fieldNoise > 0.84 - speedDensity * 0.1) {
        cells[idx] = {
          char: fieldNoise > 0.89 ? ':' : '·',
          color: p.trackDim,
          alpha: 0.24,
        };
      } else if (col % 4 === 0 && ((worldRow % 3) + 3) % 3 === 0) {
        cells[idx] = {
          char: '.',
          color: p.trackDim,
          alpha: 0.16,
        };
      } else {
        cells[idx] = {
          char: ' ',
          color: p.trackDim,
          alpha: 0,
        };
      }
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
