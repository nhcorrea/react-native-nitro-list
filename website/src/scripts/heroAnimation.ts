import {
  computeTelemetryState,
  createCosmosParticles,
  type TelemetryState,
} from './heroTelemetryCore';
import { createHeroWebGLRenderer, type HeroWebGLRenderer } from './heroWebGL';

interface HeroInstanceCleanup {
  destroy: () => void;
}

const activeInstances = new WeakMap<HTMLElement, HeroInstanceCleanup>();

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function createCanvas2DFallback(
  canvas: HTMLCanvasElement,
  carImage: HTMLImageElement
): HeroWebGLRenderer | null {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return null;

  const stars = createCosmosParticles(1200);
  const carAspect = carImage.naturalWidth / Math.max(1, carImage.naturalHeight);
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
      ctx.fillStyle = '#050508';
      ctx.fillRect(0, 0, width, height);

      const cx = width * 0.5 + (state.swayX * 0.032 + pointerX * 0.025) * width * 0.5;
      const cy = height * 0.66;

      // Soft horizon crimson bloom
      const grad = ctx.createRadialGradient(cx, cy - height * 0.1, 8, cx, cy, width * 0.55);
      grad.addColorStop(0, 'rgba(225, 29, 46, 0.24)');
      grad.addColorStop(1, 'rgba(5, 5, 8, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      // Aerodynamic streamlines arching around the car center
      ctx.lineWidth = 1;
      for (let i = 0; i < 24; i++) {
        const normY = (i / 23) * 0.62 + 0.36;
        const baseY = height * normY;
        ctx.strokeStyle = `rgba(225, 29, 46, ${(0.12 + 0.18 * (1 - Math.abs(normY - 0.68))).toFixed(3)})`;
        ctx.beginPath();
        for (let x = 0; x <= width; x += 24) {
          const dx = (x - cx) / (width * 0.28);
          const bump = Math.exp(-dx * dx) * (normY < 0.72 ? -18 : 8);
          const wave = Math.sin(x * 0.014 - timeSec * (2.5 + 1.5 * state.speedNorm) + i * 0.3) * 4;
          const y = baseY + bump + wave;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // Starlight dots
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
      ctx.drawImage(carImage, cx - drawW * 0.5, cy - drawH * 0.5, drawW, drawH);
    },
    destroy: () => {
      // No GPU resources allocated in 2D fallback.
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
  const speedEl = stage.querySelector<HTMLElement>('[data-hero-speed]');
  const sectorEl = stage.querySelector<HTMLElement>('[data-hero-sector]');
  const toggleBtn = stage.querySelector<HTMLButtonElement>('[data-hero-toggle]');

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  let userPaused = motionQuery.matches;
  let inViewport = true;
  let tabVisible = document.visibilityState !== 'hidden';
  let destroyed = false;
  let rafId = 0;
  let lastTimestamp = 0;
  let simTimeSec = 1.65;
  let lastHudUpdateMs = 0;
  let lastSpeedText = '';
  let lastSectorText = '';

  let targetPointerX = 0;
  let targetPointerY = 0;
  let currentPointerX = 0;
  let currentPointerY = 0;

  let cssWidth = 0;
  let cssHeight = 0;
  let renderer: HeroWebGLRenderer | null = null;

  function updateToggleUi(): void {
    if (!toggleBtn) return;
    toggleBtn.textContent = userPaused ? 'Play' : 'Pause';
    toggleBtn.setAttribute('aria-pressed', userPaused ? 'true' : 'false');
    toggleBtn.setAttribute(
      'aria-label',
      userPaused ? 'Play telemetry animation' : 'Pause telemetry animation'
    );
  }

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

  function drawFrame(nowMs: number, forceHud = false): void {
    if (!renderer || cssWidth <= 0 || cssHeight <= 0) return;

    const state = computeTelemetryState(simTimeSec);
    renderer.render(simTimeSec, currentPointerX, currentPointerY, state);

    if (forceHud || nowMs - lastHudUpdateMs >= 120) {
      lastHudUpdateMs = nowMs;
      const nextSpeed = `${state.speedKmh} KM/H`;
      if (speedEl && nextSpeed !== lastSpeedText) {
        speedEl.textContent = nextSpeed;
        lastSpeedText = nextSpeed;
      }
      if (sectorEl && state.sector !== lastSectorText) {
        sectorEl.textContent = state.sector;
        lastSectorText = state.sector;
      }
    }
  }

  function shouldRun(): boolean {
    return !destroyed && renderer !== null && !userPaused && inViewport && tabVisible;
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

    drawFrame(timestampMs);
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

  function onToggleClick(): void {
    userPaused = !userPaused;
    updateToggleUi();
    syncLoop();
    if (userPaused) {
      drawFrame(performance.now(), true);
    }
  }

  function onVisibilityChange(): void {
    tabVisible = document.visibilityState !== 'hidden';
    syncLoop();
  }

  function onMotionChange(event: MediaQueryListEvent): void {
    userPaused = event.matches;
    updateToggleUi();
    syncLoop();
    drawFrame(performance.now(), true);
  }

  const resizeObserver = new ResizeObserver(() => {
    resizeRenderer();
    drawFrame(performance.now(), true);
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
  toggleBtn?.addEventListener('click', onToggleClick);
  document.addEventListener('visibilitychange', onVisibilityChange);
  motionQuery.addEventListener('change', onMotionChange);

  updateToggleUi();

  const carImage = new Image();
  carImage.decoding = 'async';
  const startWithImage = () => {
    if (destroyed || !canvas) return;
    renderer = createHeroWebGLRenderer(canvas, carImage) ?? createCanvas2DFallback(canvas, carImage);
    cssWidth = 0;
    cssHeight = 0;
    resizeRenderer();
    drawFrame(performance.now(), true);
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
      toggleBtn?.removeEventListener('click', onToggleClick);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      motionQuery.removeEventListener('change', onMotionChange);
      renderer?.destroy();
      renderer = null;
    },
  });
}
