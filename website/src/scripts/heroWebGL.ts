import {
  createCosmosParticles,
  extractCarParticles,
  type ParticleBufferSet,
  type TelemetryState,
} from './heroTelemetryCore';

export interface HeroWebGLRenderer {
  resize: (cssWidth: number, cssHeight: number, dpr: number) => void;
  render: (timeSec: number, pointerX: number, pointerY: number, state: TelemetryState) => void;
  destroy: () => void;
}

const FULLSCREEN_VERT = `
attribute vec2 a_pos;
varying vec2 v_ndc;
void main() {
  v_ndc = a_pos;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// Pass 1: NitroUI-style aerodynamic ridge streamlines + obsidian horizon bloom + ground-effect glow
const BACKDROP_FRAG = `
precision highp float;
varying vec2 v_ndc;

uniform float u_time;
uniform vec2 u_resolution;
uniform vec2 u_carCenter;
uniform vec2 u_carHalf;
uniform float u_speed;
uniform float u_brake;
uniform vec2 u_pointer;

void main() {
  float aspect = u_resolution.x / max(1.0, u_resolution.y);
  vec2 carRel = (v_ndc - u_carCenter) / max(vec2(0.05), u_carHalf);

  // Exact page background (#09090b -> vec3(0.0353, 0.0353, 0.0431)) for seamless blending
  const vec3 PAGE_BG = vec3(0.0353, 0.0353, 0.0431);
  vec3 col = PAGE_BG;

  // Astra-inspired curved radial horizon nebula centered behind the airbox crest
  vec2 horizonFocus = vec2(u_carCenter.x, u_carCenter.y + u_carHalf.y * 0.55);
  vec2 hd = (v_ndc - horizonFocus) * vec2(0.85, 1.85);
  float horizonGlow = exp(-dot(hd, hd) * 2.1);
  col += vec3(0.18, 0.025, 0.045) * horizonGlow * (0.85 + 0.3 * u_speed);

  // Faint silver-blue upper star canopy tint for high-contrast stars
  float skyArc = exp(-pow(v_ndc.y + 0.08 + 0.28 * v_ndc.x * v_ndc.x, 2.0) * 6.5);
  col += vec3(0.03, 0.035, 0.06) * skyArc;

  // Architectural vanishing hairlines (subtle geometric framing)
  float dLeft = abs((v_ndc.x + 0.34) - v_ndc.y * 0.42);
  float dRight = abs((v_ndc.x - 0.34) + v_ndc.y * 0.42);
  float hair = (1.0 - smoothstep(0.0, 0.0045 * aspect, dLeft)) +
               (1.0 - smoothstep(0.0, 0.0045 * aspect, dRight));
  col += vec3(0.18, 0.04, 0.06) * hair * 0.25 * smoothstep(-0.9, 0.6, v_ndc.y);

  // Flowing aerodynamic ridge contours curving around F1 nose, tires, and front wing
  float noseField = exp(-dot(carRel - vec2(0.0, 0.05), carRel - vec2(0.0, 0.05)) * 1.45);
  float tireL = exp(-dot(carRel - vec2(-0.75, 0.02), carRel - vec2(-0.75, 0.02)) * 2.4);
  float tireR = exp(-dot(carRel - vec2(0.75, 0.02), carRel - vec2(0.75, 0.02)) * 2.4);
  float wingEnvelope = clamp(noseField + 0.72 * (tireL + tireR), 0.0, 1.35);

  float flowWave = sin(v_ndc.x * 5.2 - sign(v_ndc.x + 0.0001) * u_time * 3.0 + u_pointer.x * 0.45);
  float radialWave = sin(length(carRel * vec2(0.9, 1.25)) * 7.5 - u_time * 5.4);
  float ridgeCoord = (v_ndc.y - u_carCenter.y) * 20.0 - wingEnvelope * 3.1 + flowWave * 0.42 + radialWave * 0.16;

  float ridgeDist = abs(fract(ridgeCoord) - 0.5) * 2.0;
  float ridgeLine = 1.0 - smoothstep(0.05, 0.22, ridgeDist);

  // Fade ridges cleanly above hero copy and outside stage borders
  float ridgeBandMask = smoothstep(-0.98, -0.78, v_ndc.y) * (1.0 - smoothstep(0.06, 0.64, v_ndc.y));
  float edgeMask = 1.0 - smoothstep(0.72, 1.02, abs(v_ndc.x));
  float shearHeat = clamp(wingEnvelope * 0.85 + 0.35 * max(0.0, radialWave), 0.0, 1.0);

  vec3 dimEmber = vec3(0.32, 0.04, 0.06);
  vec3 hotScarlet = vec3(0.98, 0.14, 0.20);
  vec3 coralWhite = vec3(1.0, 0.64, 0.52);
  vec3 ridgeColor = mix(dimEmber, hotScarlet, smoothstep(0.05, 0.65, shearHeat));
  ridgeColor = mix(ridgeColor, coralWhite, smoothstep(0.72, 1.1, shearHeat + 0.18 * u_speed));

  float ridgeAlpha = ridgeLine * ridgeBandMask * edgeMask * (0.28 + 0.62 * shearHeat);
  col += ridgeColor * ridgeAlpha;

  // Ground-effect crimson tarmac reflection beneath the front wing
  vec2 shadowDelta = (v_ndc - vec2(u_carCenter.x, u_carCenter.y - u_carHalf.y * 0.96)) /
                     vec2(u_carHalf.x * 1.15, max(0.06, u_carHalf.y * 0.32));
  float underglow = exp(-dot(shadowDelta, shadowDelta) * 1.45);
  col += vec3(0.62, 0.05, 0.10) * underglow * (0.45 + 0.35 * u_speed + 0.35 * u_brake);

  // Smooth perimeter feather back into exact page background (#09090b)
  float borderFade = smoothstep(1.0, 0.64, abs(v_ndc.x)) * smoothstep(1.0, 0.72, abs(v_ndc.y));
  col = mix(PAGE_BG, col, borderFade);

  gl_FragColor = vec4(col, 1.0);
}
`;

// Pass 2: Dark-core sculpted F1 relief with GPU Sobel rim lighting & braking heat glow
const CAR_VERT = `
attribute vec2 a_pos;
varying vec2 v_uv;

uniform vec2 u_carCenter;
uniform vec2 u_carHalf;
uniform vec2 u_pointer;
uniform float u_swayX;

void main() {
  float tiltShift = (a_pos.y * 0.012) * (u_pointer.x + u_swayX * 0.35);
  vec2 ndc = u_carCenter + a_pos * u_carHalf + vec2(tiltShift, -a_pos.y * u_pointer.y * 0.008);
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const CAR_FRAG = `
precision highp float;
varying vec2 v_uv;

uniform sampler2D u_carTex;
uniform vec2 u_texel;
uniform float u_time;
uniform float u_speed;
uniform float u_brake;

float sampleLuma(vec2 uv) {
  vec4 s = texture2D(u_carTex, uv);
  float l = dot(s.rgb, vec3(0.299, 0.587, 0.114));
  return (l * 0.78 + 0.22) * s.a;
}

void main() {
  vec4 tex = texture2D(u_carTex, v_uv);
  if (tex.a < 0.02) discard;

  // 3x3 GPU Sobel edge detection on silhouette + color contrast
  vec2 dx = vec2(u_texel.x * 1.8, 0.0);
  vec2 dy = vec2(0.0, u_texel.y * 1.8);

  float tl = sampleLuma(v_uv - dx - dy);
  float t  = sampleLuma(v_uv - dy);
  float tr = sampleLuma(v_uv + dx - dy);
  float l  = sampleLuma(v_uv - dx);
  float r  = sampleLuma(v_uv + dx);
  float bl = sampleLuma(v_uv - dx + dy);
  float b  = sampleLuma(v_uv + dy);
  float br = sampleLuma(v_uv + dx + dy);

  float gx = -tl - 2.0 * l - bl + tr + 2.0 * r + br;
  float gy = -tl - 2.0 * t - tr + bl + 2.0 * b + br;
  float sobel = clamp(length(vec2(gx, gy)) * 0.85, 0.0, 1.0);
  float rim = smoothstep(0.16, 0.68, sobel);

  float rawLuma = dot(tex.rgb, vec3(0.299, 0.587, 0.114));
  float isWhite = smoothstep(0.74, 0.94, rawLuma) * step(abs(v_uv.x - 0.5), 0.16);
  float isRed = smoothstep(0.14, 0.42, tex.r - max(tex.g, tex.b));

  // Stealth dark obsidian carbon core (NitroUI sculpted silhouette feel)
  vec3 darkCarbon = mix(vec3(0.022, 0.024, 0.032), vec3(0.08, 0.09, 0.12), rawLuma);
  vec3 crimsonCore = tex.rgb * vec3(0.56, 0.34, 0.38);
  vec3 col = mix(darkCarbon, crimsonCore, isRed * 0.85);

  // Preserve crisp white specular nose blade + sweeping airflow gleam
  float sweep = 0.5 + 0.5 * sin(v_uv.y * 10.0 - u_time * 6.0);
  vec3 whiteBlade = vec3(0.95, 0.96, 1.0) * (0.86 + 0.2 * sweep);
  col = mix(col, whiteBlade, isWhite);

  // Chrome-silver rim light on dark carbon tires/endplates + crimson rim on livery edges
  vec3 silverRim = vec3(0.68, 0.72, 0.82);
  vec3 redRim = vec3(1.0, 0.22, 0.26);
  vec3 rimColor = mix(silverRim, redRim, isRed);
  col += rimColor * rim * (0.65 + 0.25 * u_speed);

  // Inner front brake hub glow under heavy apex braking
  float dBrakeL = length((v_uv - vec2(0.245, 0.50)) * vec2(1.0, 0.65));
  float dBrakeR = length((v_uv - vec2(0.755, 0.50)) * vec2(1.0, 0.65));
  float brakeHeat = (exp(-dBrakeL * dBrakeL * 260.0) + exp(-dBrakeR * dBrakeR * 260.0)) * u_brake;
  col += vec3(1.0, 0.26, 0.14) * brakeHeat * 0.95;

  gl_FragColor = vec4(col, tex.a * 0.94);
}
`;

// Pass 3: Unified 3D point-cloud shader for both Astra cosmos (3a) and 3D car + vortex sparks (3b)
const PARTICLE_VERT = `
attribute vec4 a_posSize;
attribute vec4 a_colorAlpha;
attribute vec4 a_meta;

varying vec3 v_color;
varying float v_alpha;

uniform float u_time;
uniform float u_dpr;
uniform vec2 u_carCenter;
uniform vec2 u_carHalf;
uniform vec2 u_pointer;
uniform float u_speed;
uniform float u_swayX;

vec3 rotate3D(vec3 p, float yaw, float pitch) {
  float cy = cos(yaw);
  float sy = sin(yaw);
  float cp = cos(pitch);
  float sp = sin(pitch);
  vec3 pYaw = vec3(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);
  return vec3(pYaw.x, pYaw.y * cp - pYaw.z * sp, pYaw.y * sp + pYaw.z * cp);
}

void main() {
  float phase = a_meta.x;
  float pSpeed = a_meta.y;
  float kind = a_meta.z;

  vec3 pos = a_posSize.xyz;
  float size = a_posSize.w;
  float alpha = a_colorAlpha.a;
  v_color = a_colorAlpha.rgb;

  if (kind < 2.5) {
    // Car body (0), specular blade (1), and wingtip vortex sparks (2)
    float yaw = u_pointer.x * 0.14 + u_swayX * 0.045;
    float pitch = -u_pointer.y * 0.07;

    if (kind > 1.5) {
      // Kind 2: Detaching wingtip / tire shoulder vortex trails
      float life = fract(phase + u_time * (0.45 + 0.38 * pSpeed));
      float side = pos.x >= 0.0 ? 1.0 : -1.0;
      float swirl = life * 3.8 + phase * 6.283;
      pos.x += side * life * 0.28 + cos(swirl) * 0.025 * life;
      pos.y += life * 0.14 + sin(swirl) * 0.03 * life;
      pos.z -= life * 1.15;
      size *= (1.0 - life * 0.55) * 1.15;
      alpha *= sin(life * 3.14159);
    } else {
      // Micro airflow shimmer on F1 livery & specular ridge
      float flutter = sin(u_time * 4.5 + phase * 18.0);
      pos.z += flutter * (0.008 + 0.008 * u_speed);
      if (kind > 0.5) {
        alpha *= 0.8 + 0.2 * sin(u_time * 5.2 + phase * 12.0);
      }
    }

    vec3 rot = rotate3D(pos, yaw, pitch);
    float persp = 1.0 / max(0.55, 1.0 - rot.z * 0.26);
    vec2 ndc = u_carCenter + vec2(rot.x * u_carHalf.x, rot.y * u_carHalf.y) * persp;

    gl_Position = vec4(ndc, 0.0, 1.0);
    gl_PointSize = clamp(size * persp * u_dpr, 1.0, 26.0);
    v_alpha = clamp(alpha, 0.0, 1.0);
  } else if (kind < 3.5) {
    // Kind 3: Astra curved starlight canopy & galaxy dome
    float twinkle = 0.65 + 0.35 * sin(u_time * (1.2 + 2.2 * pSpeed) + phase * 31.4);
    vec2 parallax = vec2(u_pointer.x * 0.045, u_pointer.y * 0.03) * (0.55 + pos.z * 0.5);
    vec2 ndc = pos.xy - parallax;
    ndc.x += sin(u_time * 0.25 + phase * 12.0) * 0.008;

    gl_Position = vec4(ndc, 0.0, 1.0);
    gl_PointSize = clamp(size * (0.8 + 0.35 * twinkle) * u_dpr, 1.0, 20.0);
    v_alpha = clamp(alpha * twinkle, 0.0, 1.0);
  } else {
    // Kind 4: Perspective warp slipstream particles rushing from behind horizon
    float zTravel = fract(phase - u_time * 0.48 * pSpeed);
    float persp = 1.0 / (0.22 + zTravel * 2.15);
    vec2 offset = vec2(pos.x, pos.y + 0.32) * persp * 0.65;
    vec2 ndc = vec2(u_carCenter.x + offset.x, u_carCenter.y + 0.14 + offset.y) -
               u_pointer * (0.04 * (1.0 - zTravel));
    float fade = smoothstep(1.0, 0.72, zTravel) * smoothstep(0.0, 0.14, zTravel);

    gl_Position = vec4(ndc, 0.0, 1.0);
    gl_PointSize = clamp(size * (0.65 + 0.9 * (1.0 - zTravel)) * u_dpr, 1.0, 24.0);
    v_alpha = clamp(alpha * fade, 0.0, 1.0);
  }
}
`;

const PARTICLE_FRAG = `
precision mediump float;
varying vec3 v_color;
varying float v_alpha;

void main() {
  vec2 p = gl_PointCoord - 0.5;
  float r2 = dot(p, p) * 4.0;
  if (r2 > 1.0) discard;

  float halo = exp(-r2 * 4.2);
  float hotCore = exp(-r2 * 18.0) * 0.85;
  vec3 finalCol = mix(v_color, vec3(1.0), hotCore * 0.75);
  float alpha = v_alpha * (halo * 0.85 + hotCore * 0.45);

  gl_FragColor = vec4(finalCol, alpha);
}
`;

// Pass 4: Optical starburst & anamorphic lens flare at nose specular apex & airbox zenith
const FLARE_FRAG = `
precision highp float;
varying vec2 v_ndc;

uniform vec2 u_resolution;
uniform vec2 u_apexNdc;
uniform vec2 u_horizonNdc;
uniform float u_time;
uniform float u_speed;

vec3 drawStarburst(vec2 delta, float intensity, vec3 tint) {
  float r = length(delta);
  float core = exp(-r * 22.0) * 1.1;
  float corona = exp(-r * 5.2) * 0.45;
  float hStreak = exp(-abs(delta.y) * 95.0) * exp(-abs(delta.x) * 3.6) * 0.85;
  float vSpire = exp(-abs(delta.x) * 85.0) * exp(-abs(delta.y) * 9.0) * 0.55;

  // Subtle 45-degree diagonal diffraction rays
  float d1 = abs(delta.x * 0.7071 - delta.y * 0.7071);
  float d2 = abs(delta.x * 0.7071 + delta.y * 0.7071);
  float diag = (exp(-d1 * 75.0) + exp(-d2 * 75.0)) * exp(-r * 14.0) * 0.32;

  vec3 light = vec3(1.0) * (core + diag * 0.6) +
               tint * (corona + vSpire * 0.55) +
               mix(tint, vec3(1.0), 0.72) * hStreak;
  return light * intensity;
}

void main() {
  float aspect = u_resolution.x / max(1.0, u_resolution.y);
  float pulse = 0.88 + 0.12 * sin(u_time * 2.3) + 0.24 * u_speed;

  vec2 dApex = (v_ndc - u_apexNdc) * vec2(aspect, 1.0);
  vec2 dHorizon = (v_ndc - u_horizonNdc) * vec2(aspect, 1.0);

  vec3 col = drawStarburst(dApex * 1.15, 0.72 * pulse, vec3(1.0, 0.26, 0.32));
  col += drawStarburst(dHorizon * 1.45, 0.46 * (0.85 + 0.15 * u_speed), vec3(0.98, 0.36, 0.32));

  float edgeAtten = smoothstep(1.0, 0.64, abs(v_ndc.x)) * smoothstep(1.0, 0.72, abs(v_ndc.y));
  col *= edgeAtten;

  float lum = clamp(max(col.r, max(col.g, col.b)), 0.0, 1.0);
  gl_FragColor = vec4(col, lum);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(
  gl: WebGLRenderingContext,
  vertSource: string,
  fragSource: string
): WebGLProgram | null {
  const vert = compileShader(gl, gl.VERTEX_SHADER, vertSource);
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragSource);
  if (!vert || !frag) {
    if (vert) gl.deleteShader(vert);
    if (frag) gl.deleteShader(frag);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    return null;
  }
  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

function extractImageData(carImage: HTMLImageElement): ImageData | null {
  try {
    const aspect = carImage.naturalWidth / Math.max(1, carImage.naturalHeight);
    const sampleW = 220;
    const sampleH = Math.max(80, Math.round(sampleW / aspect));
    const offscreen = document.createElement('canvas');
    offscreen.width = sampleW;
    offscreen.height = sampleH;
    const ctx = offscreen.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(carImage, 0, 0, sampleW, sampleH);
    return ctx.getImageData(0, 0, sampleW, sampleH);
  } catch {
    return null;
  }
}

interface ParticleGPU {
  count: number;
  posSizeBuf: WebGLBuffer;
  colorAlphaBuf: WebGLBuffer;
  metaBuf: WebGLBuffer;
}

function uploadParticleSet(gl: WebGLRenderingContext, set: ParticleBufferSet): ParticleGPU | null {
  const posSizeBuf = gl.createBuffer();
  const colorAlphaBuf = gl.createBuffer();
  const metaBuf = gl.createBuffer();
  if (!posSizeBuf || !colorAlphaBuf || !metaBuf) {
    if (posSizeBuf) gl.deleteBuffer(posSizeBuf);
    if (colorAlphaBuf) gl.deleteBuffer(colorAlphaBuf);
    if (metaBuf) gl.deleteBuffer(metaBuf);
    return null;
  }

  gl.bindBuffer(gl.ARRAY_BUFFER, posSizeBuf);
  gl.bufferData(gl.ARRAY_BUFFER, set.posSize, gl.STATIC_DRAW);

  gl.bindBuffer(gl.ARRAY_BUFFER, colorAlphaBuf);
  gl.bufferData(gl.ARRAY_BUFFER, set.colorAlpha, gl.STATIC_DRAW);

  gl.bindBuffer(gl.ARRAY_BUFFER, metaBuf);
  gl.bufferData(gl.ARRAY_BUFFER, set.meta, gl.STATIC_DRAW);

  return { count: set.count, posSizeBuf, colorAlphaBuf, metaBuf };
}

function projectCarPoint3D(
  x: number,
  y: number,
  z: number,
  yaw: number,
  pitch: number,
  centerX: number,
  centerY: number,
  halfW: number,
  halfH: number
): [number, number] {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const px = x * cy + z * sy;
  const pz = -x * sy + z * cy;
  const py = y * cp - pz * sp;
  const fz = y * sp + pz * cp;

  const persp = 1.0 / Math.max(0.55, 1.0 - fz * 0.26);
  return [centerX + px * halfW * persp, centerY + py * halfH * persp];
}

export function createHeroWebGLRenderer(
  canvas: HTMLCanvasElement,
  carImage: HTMLImageElement
): HeroWebGLRenderer | null {
  const gl = canvas.getContext('webgl', {
    alpha: false,
    antialias: true,
    powerPreference: 'high-performance',
  });
  if (!gl) return null;

  const backdropProg = createProgram(gl, FULLSCREEN_VERT, BACKDROP_FRAG);
  const carProg = createProgram(gl, CAR_VERT, CAR_FRAG);
  const particleProg = createProgram(gl, PARTICLE_VERT, PARTICLE_FRAG);
  const flareProg = createProgram(gl, FULLSCREEN_VERT, FLARE_FRAG);

  if (!backdropProg || !carProg || !particleProg || !flareProg) {
    if (backdropProg) gl.deleteProgram(backdropProg);
    if (carProg) gl.deleteProgram(carProg);
    if (particleProg) gl.deleteProgram(particleProg);
    if (flareProg) gl.deleteProgram(flareProg);
    return null;
  }

  const quadBuf = gl.createBuffer();
  if (!quadBuf) {
    gl.deleteProgram(backdropProg);
    gl.deleteProgram(carProg);
    gl.deleteProgram(particleProg);
    gl.deleteProgram(flareProg);
    return null;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW
  );

  // Upload car PNG texture
  const carTex = gl.createTexture();
  if (!carTex) {
    gl.deleteBuffer(quadBuf);
    gl.deleteProgram(backdropProg);
    gl.deleteProgram(carProg);
    gl.deleteProgram(particleProg);
    gl.deleteProgram(flareProg);
    return null;
  }
  gl.bindTexture(gl.TEXTURE_2D, carTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, carImage);

  const carImageData = extractImageData(carImage);
  const cosmosSet = createCosmosParticles(4800);
  const cosmosGPU = uploadParticleSet(gl, cosmosSet);
  const carParticlesGPU = carImageData ? uploadParticleSet(gl, extractCarParticles(carImageData)) : null;

  if (!cosmosGPU) {
    gl.deleteTexture(carTex);
    gl.deleteBuffer(quadBuf);
    gl.deleteProgram(backdropProg);
    gl.deleteProgram(carProg);
    gl.deleteProgram(particleProg);
    gl.deleteProgram(flareProg);
    return null;
  }

  // Cache attribute and uniform locations once
  const bLoc = {
    a_pos: gl.getAttribLocation(backdropProg, 'a_pos'),
    u_time: gl.getUniformLocation(backdropProg, 'u_time'),
    u_resolution: gl.getUniformLocation(backdropProg, 'u_resolution'),
    u_carCenter: gl.getUniformLocation(backdropProg, 'u_carCenter'),
    u_carHalf: gl.getUniformLocation(backdropProg, 'u_carHalf'),
    u_speed: gl.getUniformLocation(backdropProg, 'u_speed'),
    u_brake: gl.getUniformLocation(backdropProg, 'u_brake'),
    u_pointer: gl.getUniformLocation(backdropProg, 'u_pointer'),
  };

  const cLoc = {
    a_pos: gl.getAttribLocation(carProg, 'a_pos'),
    u_carCenter: gl.getUniformLocation(carProg, 'u_carCenter'),
    u_carHalf: gl.getUniformLocation(carProg, 'u_carHalf'),
    u_pointer: gl.getUniformLocation(carProg, 'u_pointer'),
    u_swayX: gl.getUniformLocation(carProg, 'u_swayX'),
    u_carTex: gl.getUniformLocation(carProg, 'u_carTex'),
    u_texel: gl.getUniformLocation(carProg, 'u_texel'),
    u_time: gl.getUniformLocation(carProg, 'u_time'),
    u_speed: gl.getUniformLocation(carProg, 'u_speed'),
    u_brake: gl.getUniformLocation(carProg, 'u_brake'),
  };

  const pLoc = {
    a_posSize: gl.getAttribLocation(particleProg, 'a_posSize'),
    a_colorAlpha: gl.getAttribLocation(particleProg, 'a_colorAlpha'),
    a_meta: gl.getAttribLocation(particleProg, 'a_meta'),
    u_time: gl.getUniformLocation(particleProg, 'u_time'),
    u_dpr: gl.getUniformLocation(particleProg, 'u_dpr'),
    u_carCenter: gl.getUniformLocation(particleProg, 'u_carCenter'),
    u_carHalf: gl.getUniformLocation(particleProg, 'u_carHalf'),
    u_pointer: gl.getUniformLocation(particleProg, 'u_pointer'),
    u_speed: gl.getUniformLocation(particleProg, 'u_speed'),
    u_swayX: gl.getUniformLocation(particleProg, 'u_swayX'),
  };

  const fLoc = {
    a_pos: gl.getAttribLocation(flareProg, 'a_pos'),
    u_resolution: gl.getUniformLocation(flareProg, 'u_resolution'),
    u_apexNdc: gl.getUniformLocation(flareProg, 'u_apexNdc'),
    u_horizonNdc: gl.getUniformLocation(flareProg, 'u_horizonNdc'),
    u_time: gl.getUniformLocation(flareProg, 'u_time'),
    u_speed: gl.getUniformLocation(flareProg, 'u_speed'),
  };

  const carAspect = carImage.naturalWidth / Math.max(1, carImage.naturalHeight);
  const texelX = 1.0 / Math.max(1, carImage.naturalWidth);
  const texelY = 1.0 / Math.max(1, carImage.naturalHeight);

  let widthPx = 1;
  let heightPx = 1;
  let currentDpr = 1;
  let carHalfW = 0.54;
  let carHalfH = 0.42;
  let baseCenterY = -0.33;

  function drawParticleBatch(gpu: ParticleGPU, state: TelemetryState, timeSec: number, px: number, py: number, cx: number) {
    if (!gl || gpu.count <= 0) return;

    gl.useProgram(particleProg);

    if (pLoc.a_posSize >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.posSizeBuf);
      gl.enableVertexAttribArray(pLoc.a_posSize);
      gl.vertexAttribPointer(pLoc.a_posSize, 4, gl.FLOAT, false, 0, 0);
    }
    if (pLoc.a_colorAlpha >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.colorAlphaBuf);
      gl.enableVertexAttribArray(pLoc.a_colorAlpha);
      gl.vertexAttribPointer(pLoc.a_colorAlpha, 4, gl.FLOAT, false, 0, 0);
    }
    if (pLoc.a_meta >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.metaBuf);
      gl.enableVertexAttribArray(pLoc.a_meta);
      gl.vertexAttribPointer(pLoc.a_meta, 4, gl.FLOAT, false, 0, 0);
    }

    gl.uniform1f(pLoc.u_time, timeSec);
    gl.uniform1f(pLoc.u_dpr, currentDpr);
    gl.uniform2f(pLoc.u_carCenter, cx, baseCenterY);
    gl.uniform2f(pLoc.u_carHalf, carHalfW, carHalfH);
    gl.uniform2f(pLoc.u_pointer, px, py);
    gl.uniform1f(pLoc.u_speed, state.speedNorm);
    gl.uniform1f(pLoc.u_swayX, state.swayX);

    gl.drawArrays(gl.POINTS, 0, gpu.count);

    if (pLoc.a_posSize >= 0) gl.disableVertexAttribArray(pLoc.a_posSize);
    if (pLoc.a_colorAlpha >= 0) gl.disableVertexAttribArray(pLoc.a_colorAlpha);
    if (pLoc.a_meta >= 0) gl.disableVertexAttribArray(pLoc.a_meta);
  }

  return {
    resize: (cssWidth: number, cssHeight: number, dpr: number) => {
      currentDpr = dpr;
      widthPx = Math.max(1, Math.round(cssWidth * dpr));
      heightPx = Math.max(1, Math.round(cssHeight * dpr));
      canvas.width = widthPx;
      canvas.height = heightPx;
      gl.viewport(0, 0, widthPx, heightPx);

      const viewAspect = cssWidth / Math.max(1, cssHeight);
      const targetHalfW = viewAspect < 1.0 ? 0.86 : viewAspect < 1.4 ? 0.68 : 0.56;
      const computedHalfH = (targetHalfW * viewAspect) / carAspect;
      const maxHalfH = viewAspect < 1.0 ? 0.36 : 0.43;

      if (computedHalfH > maxHalfH) {
        carHalfH = maxHalfH;
        carHalfW = (maxHalfH * carAspect) / viewAspect;
      } else {
        carHalfW = targetHalfW;
        carHalfH = computedHalfH;
      }

      baseCenterY = viewAspect < 1.0 ? -0.35 : -0.33;
    },

    render: (timeSec: number, pointerX: number, pointerY: number, state: TelemetryState) => {
      const carCenterX = state.swayX * 0.032 + pointerX * 0.025;

      // Pass 1: NitroUI aerodynamic ridges + obsidian horizon dome + underglow
      gl.disable(gl.BLEND);
      gl.useProgram(backdropProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(bLoc.a_pos);
      gl.vertexAttribPointer(bLoc.a_pos, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1f(bLoc.u_time, timeSec);
      gl.uniform2f(bLoc.u_resolution, widthPx, heightPx);
      gl.uniform2f(bLoc.u_carCenter, carCenterX, baseCenterY);
      gl.uniform2f(bLoc.u_carHalf, carHalfW, carHalfH);
      gl.uniform1f(bLoc.u_speed, state.speedNorm);
      gl.uniform1f(bLoc.u_brake, state.brakeIntensity);
      gl.uniform2f(bLoc.u_pointer, pointerX, pointerY);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.disableVertexAttribArray(bLoc.a_pos);

      // Pass 3a: Astra background dome stars + slipstream behind the F1 silhouette
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      drawParticleBatch(cosmosGPU, state, timeSec, pointerX, pointerY, carCenterX);

      // Pass 2: Dark-core sculpted F1 car relief with GPU Sobel rim lighting & brake heat
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(carProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(cLoc.a_pos);
      gl.vertexAttribPointer(cLoc.a_pos, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, carTex);
      gl.uniform1i(cLoc.u_carTex, 0);
      gl.uniform2f(cLoc.u_carCenter, carCenterX, baseCenterY);
      gl.uniform2f(cLoc.u_carHalf, carHalfW, carHalfH);
      gl.uniform2f(cLoc.u_pointer, pointerX, pointerY);
      gl.uniform1f(cLoc.u_swayX, state.swayX);
      gl.uniform2f(cLoc.u_texel, texelX, texelY);
      gl.uniform1f(cLoc.u_time, timeSec);
      gl.uniform1f(cLoc.u_speed, state.speedNorm);
      gl.uniform1f(cLoc.u_brake, state.brakeIntensity);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.disableVertexAttribArray(cLoc.a_pos);

      // Pass 3b: Foreground 3D car particle cloud & wingtip vortex sparks
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      if (carParticlesGPU) {
        drawParticleBatch(carParticlesGPU, state, timeSec, pointerX, pointerY, carCenterX);
      }

      // Pass 4: Optical starburst & anamorphic lens flare anchored on projected nose crest
      const yaw = pointerX * 0.14 + state.swayX * 0.045;
      const pitch = -pointerY * 0.07;
      const [apexX, apexY] = projectCarPoint3D(
        0.07,
        0.24,
        0.34,
        yaw,
        pitch,
        carCenterX,
        baseCenterY,
        carHalfW,
        carHalfH
      );
      const [horizonX, horizonY] = [carCenterX, baseCenterY + carHalfH * 0.96];

      gl.useProgram(flareProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(fLoc.a_pos);
      gl.vertexAttribPointer(fLoc.a_pos, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(fLoc.u_resolution, widthPx, heightPx);
      gl.uniform2f(fLoc.u_apexNdc, apexX, apexY);
      gl.uniform2f(fLoc.u_horizonNdc, horizonX, horizonY);
      gl.uniform1f(fLoc.u_time, timeSec);
      gl.uniform1f(fLoc.u_speed, state.speedNorm);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.disableVertexAttribArray(fLoc.a_pos);
    },

    destroy: () => {
      gl.deleteTexture(carTex);
      gl.deleteBuffer(quadBuf);
      gl.deleteBuffer(cosmosGPU.posSizeBuf);
      gl.deleteBuffer(cosmosGPU.colorAlphaBuf);
      gl.deleteBuffer(cosmosGPU.metaBuf);
      if (carParticlesGPU) {
        gl.deleteBuffer(carParticlesGPU.posSizeBuf);
        gl.deleteBuffer(carParticlesGPU.colorAlphaBuf);
        gl.deleteBuffer(carParticlesGPU.metaBuf);
      }
      gl.deleteProgram(backdropProg);
      gl.deleteProgram(carProg);
      gl.deleteProgram(particleProg);
      gl.deleteProgram(flareProg);
    },
  };
}
