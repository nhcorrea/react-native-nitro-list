import { computeTelemetryFrame, type TelemetryTheme } from './heroTelemetryCore';

interface HeroInstanceCleanup {
  destroy: () => void;
}

const activeInstances = new WeakMap<HTMLElement, HeroInstanceCleanup>();

function getActiveTheme(): TelemetryTheme {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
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

  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return;

  const speedEl = stage.querySelector<HTMLElement>('[data-hero-speed]');
  const sectorEl = stage.querySelector<HTMLElement>('[data-hero-sector]');
  const toggleBtn = stage.querySelector<HTMLButtonElement>('[data-hero-toggle]');

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  let userPaused = motionQuery.matches;
  let inViewport = true;
  let tabVisible = document.visibilityState !== 'hidden';
  let rafId = 0;
  let lastTimestamp = 0;
  let simTimeSec = 1.4;
  let lastHudUpdateMs = 0;
  let lastSpeedText = '';
  let lastSectorText = '';

  let targetPointer = 0;
  let currentPointer = 0;

  let cssWidth = 0;
  let cssHeight = 0;
  let cols = 44;
  let rows = 19;
  let fontSpec = '500 13px "JetBrains Mono", ui-monospace, monospace';

  function updateToggleUi(): void {
    if (!toggleBtn) return;
    toggleBtn.textContent = userPaused ? 'Play' : 'Pause';
    toggleBtn.setAttribute('aria-pressed', userPaused ? 'true' : 'false');
    toggleBtn.setAttribute(
      'aria-label',
      userPaused ? 'Play telemetry animation' : 'Pause telemetry animation'
    );
  }

  function resizeCanvas(): void {
    if (!canvas || !ctx) return;
    const host = canvas.parentElement;
    if (!host) return;

    const rect = host.getBoundingClientRect();
    const width = Math.max(240, Math.floor(rect.width));
    const height = Math.max(220, Math.floor(rect.height));
    if (width === cssWidth && height === cssHeight) return;

    cssWidth = width;
    cssHeight = height;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    cols = clamp(Math.floor(width / 10.2), 34, 58);
    rows = clamp(Math.floor(height / 14.5), 17, 22);

    const cellW = width / cols;
    const cellH = height / rows;
    const fontSize = Math.max(10, Math.min(cellW * 1.48, cellH * 0.82));
    fontSpec = `500 ${fontSize.toFixed(1)}px "JetBrains Mono", ui-monospace, monospace`;
  }

  function drawFrame(nowMs: number, forceHud = false): void {
    if (!ctx || cssWidth <= 0 || cssHeight <= 0) return;

    const theme = getActiveTheme();
    const frame = computeTelemetryFrame(cols, rows, simTimeSec, currentPointer, theme);

    ctx.clearRect(0, 0, cssWidth, cssHeight);
    ctx.font = fontSpec;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const cellW = cssWidth / frame.cols;
    const cellH = cssHeight / frame.rows;
    let lastColor = '';
    let lastAlpha = -1;

    for (let r = 0; r < frame.rows; r++) {
      const y = (r + 0.5) * cellH;
      const rowOffset = r * frame.cols;
      for (let c = 0; c < frame.cols; c++) {
        const cell = frame.cells[rowOffset + c]!;
        if (cell.alpha <= 0 || cell.char === ' ') continue;

        if (cell.color !== lastColor) {
          ctx.fillStyle = cell.color;
          lastColor = cell.color;
        }
        if (Math.abs(cell.alpha - lastAlpha) > 0.015) {
          ctx.globalAlpha = cell.alpha;
          lastAlpha = cell.alpha;
        }
        ctx.fillText(cell.char, (c + 0.5) * cellW, y);
      }
    }
    ctx.globalAlpha = 1;

    if (forceHud || nowMs - lastHudUpdateMs >= 120) {
      lastHudUpdateMs = nowMs;
      const nextSpeed = `${frame.speedKmh} KM/H`;
      if (speedEl && nextSpeed !== lastSpeedText) {
        speedEl.textContent = nextSpeed;
        lastSpeedText = nextSpeed;
      }
      if (sectorEl && frame.sector !== lastSectorText) {
        sectorEl.textContent = frame.sector;
        lastSectorText = frame.sector;
      }
    }
  }

  function shouldRun(): boolean {
    return !userPaused && inViewport && tabVisible;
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
      currentPointer += (targetPointer - currentPointer) * Math.min(1, dt * 7);
    }
    lastTimestamp = timestampMs;

    drawFrame(timestampMs);
    if (shouldRun()) {
      rafId = window.requestAnimationFrame(tick);
    }
  }

  function onPointerMove(event: PointerEvent): void {
    const rect = stage!.getBoundingClientRect();
    if (rect.width <= 0) return;
    targetPointer = clamp(((event.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
  }

  function onPointerLeave(): void {
    targetPointer = 0;
  }

  function onToggleClick(): void {
    userPaused = !userPaused;
    updateToggleUi();
    if (userPaused) {
      syncLoop();
      drawFrame(performance.now(), true);
    } else {
      syncLoop();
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
    resizeCanvas();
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

  const themeObserver = new MutationObserver(() => {
    drawFrame(performance.now(), true);
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  stage.addEventListener('pointermove', onPointerMove, { passive: true });
  stage.addEventListener('pointerleave', onPointerLeave, { passive: true });
  toggleBtn?.addEventListener('click', onToggleClick);
  document.addEventListener('visibilitychange', onVisibilityChange);
  motionQuery.addEventListener('change', onMotionChange);

  updateToggleUi();
  resizeCanvas();
  drawFrame(performance.now(), true);
  syncLoop();

  activeInstances.set(stage, {
    destroy: () => {
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      themeObserver.disconnect();
      stage.removeEventListener('pointermove', onPointerMove);
      stage.removeEventListener('pointerleave', onPointerLeave);
      toggleBtn?.removeEventListener('click', onToggleClick);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      motionQuery.removeEventListener('change', onMotionChange);
    },
  });
}
