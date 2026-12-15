import {
  computeTelemetryState,
  createCosmosParticles,
  extractCarParticles,
  type ParticleBufferSet,
  type TelemetryState,
} from './heroTelemetryCore';
import {
  createHeroWebGLRenderer,
  DEFAULT_HERO_BACKDROP,
  type HeroBackdropMode,
  type HeroWebGLRenderer,
} from './heroWebGL';

function resolveHeroBackdropMode(): HeroBackdropMode {
  try {
    const param = new URLSearchParams(window.location.search).get('hero');
    if (param === 'classic') return 'classic-ridges';
    if (param === 'lasers') return 'vortex-lasers';
  } catch {
  }
  return DEFAULT_HERO_BACKDROP;
}

const LASER_TIPS_2D = [
  { startX: 0.88, startY: -0.46, slopeY: -0.07, curveY: -0.025, pulseSpeed: 2.15, phase: 0.12 },
  { startX: 0.92, startY: -0.74, slopeY: -0.09, curveY: -0.015, pulseSpeed: 2.45, phase: 0.58 },
  { startX: 0.80, startY: 0.27, slopeY: -0.04, curveY: -0.02, pulseSpeed: 1.85, phase: 0.34 },
  { startX: 0.33, startY: 0.72, slopeY: 0.02, curveY: -0.035, pulseSpeed: 1.65, phase: 0.77 },
] as const;

interface HeroInstanceCleanup {
  destroy: () => void;
}

const activeInstances = new WeakMap<HTMLElement, HeroInstanceCleanup>();

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function sampleCarParticlesFor2D(
  carImage: HTMLImageElement,
  carAspect: number
): ParticleBufferSet | null {
  try {
    const sampleW = 160;
    const sampleH = Math.max(60, Math.round(sampleW / carAspect));
    const offscreen = document.createElement('canvas');
    offscreen.width = sampleW;
    offscreen.height = sampleH;
    const offCtx = offscreen.getContext('2d', { willReadFrequently: true });
    if (!offCtx) return null;
    offCtx.drawImage(carImage, 0, 0, sampleW, sampleH);
    return extractCarParticles(offCtx.getImageData(0, 0, sampleW, sampleH));
  } catch {
    return null;
  }
}

function createCanvas2DFallback(
  canvas: HTMLCanvasElement,
  carImage: HTMLImageElement,
  backdropMode: HeroBackdropMode
): HeroWebGLRenderer | null {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return null;

  const stars = createCosmosParticles(1200);
  const carAspect = carImage.naturalWidth / Math.max(1, carImage.naturalHeight);
  const carParticles = sampleCarParticlesFor2D(carImage, carAspect);
  let width = 1;
  let height = 1;

  return {
    resize: (cssWidth: number, cssHeight: number, dpr: number) => {
      width = Math.max(240, cssWidth);
      height = Math.max(220, cssHeight);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    },
    render: (timeSec: number, pointerX: number, pointerY: number, state: TelemetryState) => {
      ctx.fillStyle = '#09090b';
      ctx.fillRect(0, 0, width, height);

      const cx = width * 0.5 + (state.swayX * 0.032 + pointerX * 0.025) * width * 0.5;
      const cy = height * 0.66;

      const grad = ctx.createRadialGradient(cx, cy - height * 0.1, 8, cx, cy, width * 0.55);
      grad.addColorStop(0, 'rgba(225, 29, 46, 0.24)');
      grad.addColorStop(1, 'rgba(9, 9, 11, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      const streamlineScale = backdropMode === 'vortex-lasers' ? 0.55 : 1.0;
      ctx.lineWidth = 1;
      for (let i = 0; i < 24; i++) {
        const normY = (i / 23) * 0.62 + 0.36;
        const baseY = height * normY;
        const alpha = (0.12 + 0.18 * (1 - Math.abs(normY - 0.68))) * streamlineScale;
        ctx.strokeStyle = `rgba(225, 29, 46, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        for (let x = 0; x <= width; x += 24) {
          const dx = (x - cx) / (width * 0.28);
          const bump = Math.exp(-dx * dx) * (normY < 0.72 ? -18 : 8);
          const wave = Math.cos(Math.sqrt(dx * dx + 0.12) * 3.0 - timeSec * 3.2 + i * 0.15) * 4;
          const y = baseY + bump + wave;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      for (let i = 0; i < stars.count; i++) {
        const p4 = i * 4;
        const sx = (stars.posSize[p4]! * 0.5 + 0.5 - pointerX * 0.02) * width;
        const sy = (0.5 - stars.posSize[p4 + 1]! * 0.5 + pointerY * 0.02) * height;
        const twinkle = 0.5 + 0.5 * Math.sin(timeSec * 2 + stars.meta[p4]! * 20);
        ctx.fillStyle = `rgba(${Math.round(stars.colorAlpha[p4]! * 255)}, ${Math.round(stars.colorAlpha[p4 + 1]! * 255)}, ${Math.round(stars.colorAlpha[p4 + 2]! * 255)}, ${(stars.colorAlpha[p4 + 3]! * twinkle).toFixed(2)})`;
        ctx.fillRect(sx, sy, 1.5, 1.5);
      }

      const drawW = Math.min(width * (width < 640 ? 0.86 : 0.54), height * 0.44 * carAspect);
      const drawH = drawW / carAspect;

      if (backdropMode === 'vortex-lasers') {
        const halfW = drawW * 0.5;
        const halfH = drawH * 0.5;
        const maxS = 1.65;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const tip of LASER_TIPS_2D) {
          const pulsePos = ((timeSec * tip.pulseSpeed * 0.55 - tip.phase) % 1 + 1) % 1;
          for (const dir of [-1, 1] as const) {
            const x0 = cx + dir * tip.startX * halfW;
            const y0 = cy - tip.startY * halfH;
            const x1 = cx + dir * (tip.startX + maxS) * halfW;

            const grad = ctx.createLinearGradient(x0, y0, x1, y0);
            grad.addColorStop(0, 'rgba(255, 235, 238, 0.72)');
            grad.addColorStop(0.28, 'rgba(255, 76, 90, 0.52)');
            grad.addColorStop(1, 'rgba(225, 29, 46, 0)');

            ctx.beginPath();
            for (let step = 0; step <= 14; step++) {
              const s = (step / 14) * maxS;
              const py = tip.startY + tip.slopeY * s + tip.curveY * s * s;
              const px = cx + dir * (tip.startX + s) * halfW;
              const sy = cy - py * halfH;
              if (step === 0) ctx.moveTo(px, sy);
              else ctx.lineTo(px, sy);
            }
            ctx.strokeStyle = grad;
            ctx.lineWidth = 3.5;
            ctx.stroke();

            ctx.strokeStyle = 'rgba(255, 245, 247, 0.48)';
            ctx.lineWidth = 1.1;
            ctx.stroke();

            const ps = pulsePos * maxS;
            const hy = tip.startY + tip.slopeY * ps + tip.curveY * ps * ps;
            const hx = cx + dir * (tip.startX + ps) * halfW;
            const hsy = cy - hy * halfH;
            const pAlpha = Math.sin(pulsePos * Math.PI) * 0.85;
            ctx.fillStyle = `rgba(255, 248, 248, ${pAlpha.toFixed(2)})`;
            ctx.fillRect(hx - 2.5, hsy - 1.5, 5, 3);
          }
        }
        ctx.restore();
      }

      if (carParticles) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const { count, posSize, colorAlpha, meta } = carParticles;
        for (let i = 0; i < count; i++) {
          const p4 = i * 4;
          let nx = posSize[p4]!;
          let ny = posSize[p4 + 1]!;
          const size = posSize[p4 + 3]!;
          const phase = meta[p4]!;
          const pSpeed = meta[p4 + 1]!;
          const kind = meta[p4 + 2]!;
          const r = colorAlpha[p4]!;
          const g = colorAlpha[p4 + 1]!;
          const b = colorAlpha[p4 + 2]!;
          let alpha = colorAlpha[p4 + 3]!;

          if (kind > 1.5) {
            const life = (phase + timeSec * (0.45 + 0.38 * pSpeed)) % 1;
            const side = nx >= 0 ? 1 : -1;
            nx += side * life * 0.28;
            ny += life * 0.14;
            alpha *= Math.sin(life * Math.PI);
          }

          if (alpha <= 0.01) continue;

          const px = cx + nx * drawW * 0.5;
          const py = cy - ny * drawH * 0.5;
          const dot = Math.max(1.2, size * 0.72);
          ctx.fillStyle = `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${alpha.toFixed(2)})`;
          ctx.fillRect(px - dot * 0.5, py - dot * 0.5, dot, dot);
        }
        ctx.restore();
      }
    },
    destroy: () => {
    },
  };
}

export function initHeroAnimation(): void {
  const stage = document.getElementById('nitro-hero-stage');
  if (!(stage instanceof HTMLElement)) return;

  const existing = activeInstances.get(stage);
  if (existing) {
    existing.destroy();
    activeInstances.delete(stage);
  }

  const canvas = stage.querySelector<HTMLCanvasElement>('[data-hero-canvas]');
  if (!canvas) return;

  const carSrc = stage.dataset.carSrc;
  if (!carSrc) return;

  const pointerHost = stage.closest('.nl-hero-cinema') ?? stage;
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  let reducedMotion = motionQuery.matches;
  let inViewport = true;
  let tabVisible = document.visibilityState !== 'hidden';
  let destroyed = false;
  let rafId = 0;
  let lastTimestamp = 0;
  let simTimeSec = 1.65;

  let targetPointerX = 0;
  let targetPointerY = 0;
  let currentPointerX = 0;
  let currentPointerY = 0;

  let cssWidth = 0;
  let cssHeight = 0;
  let renderer: HeroWebGLRenderer | null = null;

  function resizeRenderer(): void {
    const host = canvas?.parentElement;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const nextWidth = Math.max(240, Math.floor(rect.width));
    const nextHeight = Math.max(220, Math.floor(rect.height));
    if (nextWidth === cssWidth && nextHeight === cssHeight && renderer) return;

    cssWidth = nextWidth;
    cssHeight = nextHeight;

    if (renderer) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.resize(cssWidth, cssHeight, dpr);
    }
  }

  function drawFrame(): void {
    if (!renderer || cssWidth <= 0 || cssHeight <= 0) return;
    const state = computeTelemetryState(simTimeSec);
    renderer.render(simTimeSec, currentPointerX, currentPointerY, state);
  }

  function shouldRun(): boolean {
    return !destroyed && renderer !== null && !reducedMotion && inViewport && tabVisible;
  }

  function syncLoop(): void {
    if (shouldRun()) {
      if (rafId === 0) {
        lastTimestamp = 0;
        rafId = window.requestAnimationFrame(tick);
      }
    } else if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function tick(timestampMs: number): void {
    rafId = 0;
    if (!shouldRun()) return;

    if (lastTimestamp > 0) {
      const dt = Math.min((timestampMs - lastTimestamp) / 1000, 0.05);
      simTimeSec += dt;
      const blend = Math.min(1, dt * 7);
      currentPointerX += (targetPointerX - currentPointerX) * blend;
      currentPointerY += (targetPointerY - currentPointerY) * blend;
    }
    lastTimestamp = timestampMs;

    drawFrame();
    if (shouldRun()) {
      rafId = window.requestAnimationFrame(tick);
    }
  }

  function onPointerMove(event: Event): void {
    if (!(event instanceof PointerEvent)) return;
    const rect = pointerHost.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    targetPointerX = clamp(((event.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
    targetPointerY = clamp(((event.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
  }

  function onPointerLeave(): void {
    targetPointerX = 0;
    targetPointerY = 0;
  }

  function onVisibilityChange(): void {
    tabVisible = document.visibilityState !== 'hidden';
    syncLoop();
  }

  function onMotionChange(event: MediaQueryListEvent): void {
    reducedMotion = event.matches;
    syncLoop();
    drawFrame();
  }

  const resizeObserver = new ResizeObserver(() => {
    resizeRenderer();
    drawFrame();
  });
  if (canvas.parentElement) {
    resizeObserver.observe(canvas.parentElement);
  }

  const intersectionObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (!entry) return;
      inViewport = entry.isIntersecting;
      syncLoop();
    },
    { threshold: 0.05 }
  );
  intersectionObserver.observe(stage);

  pointerHost.addEventListener('pointermove', onPointerMove, { passive: true });
  pointerHost.addEventListener('pointerleave', onPointerLeave, { passive: true });
  document.addEventListener('visibilitychange', onVisibilityChange);
  motionQuery.addEventListener('change', onMotionChange);

  const backdropMode = resolveHeroBackdropMode();
  const carImage = new Image();
  carImage.decoding = 'async';
  const startWithImage = () => {
    if (destroyed || !canvas) return;
    renderer =
      createHeroWebGLRenderer(canvas, carImage, backdropMode) ??
      createCanvas2DFallback(canvas, carImage, backdropMode);
    cssWidth = 0;
    cssHeight = 0;
    resizeRenderer();
    drawFrame();
    syncLoop();
  };

  carImage.addEventListener('load', startWithImage, { once: true });
  carImage.src = carSrc;
  if (carImage.complete && carImage.naturalWidth > 0) {
    carImage.removeEventListener('load', startWithImage);
    startWithImage();
  }

  activeInstances.set(stage, {
    destroy: () => {
      destroyed = true;
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      pointerHost.removeEventListener('pointermove', onPointerMove);
      pointerHost.removeEventListener('pointerleave', onPointerLeave);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      motionQuery.removeEventListener('change', onMotionChange);
      renderer?.destroy();
      renderer = null;
    },
  });
}
