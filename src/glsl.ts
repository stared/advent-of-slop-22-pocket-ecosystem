import { PALETTE } from './strains';

const stops = PALETTE.map(([r, g, b]) => `vec3(${[r, g, b].map((v) => (v ** 2.2).toFixed(4)).join(',')})`).join(',');

/** How many times faster time runs in the bubble, and how fast around it. */
export const RUSH = 8;
export const STILL = 0.12;
export const flow = /* glsl */ `
/** Where time runs, and how fast, 0..1 of a step: in the bubble at full speed. Outside, the more steps there are, the smaller each is. */
uniform vec4 uBubble; // xz, radius, strength
float flowAt(vec2 p) {
  float outside = (1.0 - ${(1 - STILL).toFixed(3)} * uBubble.w) / (1.0 + ${(RUSH - 1).toFixed(1)} * uBubble.w);
  return mix(outside, 1.0, smoothstep(uBubble.z * 1.06, uBubble.z * 0.9, distance(p, uBubble.xy)));
}
`;

/** Shared by every shader: precision, noise and the colour of a strain. */
export const common = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
#define PI 3.14159265
#define TAU 6.2831853

const vec3 PAL[${PALETTE.length}] = vec3[](${stops});
/** Colour of a recognition tag, an angle. */
vec3 strainColor(float tag) {
  float x = fract(tag / TAU) * ${PALETTE.length}.0;
  int i = int(x) % ${PALETTE.length};
  return mix(PAL[i], PAL[(i + 1) % ${PALETTE.length}], smoothstep(0.2, 0.8, fract(x)));
}
/** The genus a tag belongs to: tags gather around eight places on the circle. */
int genusOf(float tag) { return int(floor(fract(tag / TAU + 1.0) * 8.0 + 0.5)) % 8; }
${flow}float hash21(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x),
             mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y);
}
float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float vnoise3(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash31(i), hash31(i + vec3(1, 0, 0)), f.x), mix(hash31(i + vec3(0, 1, 0)), hash31(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash31(i + vec3(0, 0, 1)), hash31(i + vec3(1, 0, 1)), f.x), mix(hash31(i + vec3(0, 1, 1)), hash31(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s;
}
`;

/** Light shared by everything on the ground. */
export const lighting = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSkyCol;
uniform vec3 uGroundCol;
uniform sampler2D tLight;
uniform vec4 uWarm;   // xz of the pointer, radius, strength
uniform vec3 uWarmPos;
uniform vec3 uCam;
uniform float uDamp;
uniform vec3 uFog, uTop;
/** The forest above, as a wet surface reflects it: bright gaps between dark leaves. */
vec3 surroundings(vec3 r) {
  vec2 q = r.xz / (0.35 + max(r.y, 0.0));
  float leaves = fbm(q * 2.6 + 3.0);
  float gap = smoothstep(0.47, 0.6, leaves) * smoothstep(0.02, 0.5, r.y);
  vec3 c = mix(uGroundCol * 0.5, mix(uFog, uTop, 0.5), smoothstep(-0.2, 0.3, r.y));
  c += uSkyCol * gap * 2.6;
  c += uSunCol * 0.7 * smoothstep(0.93, 0.998, dot(r, uSunDir)) * (0.06 + 0.94 * gap);
  return c;
}
vec3 ambient(vec3 n) { return mix(uGroundCol, uSkyCol, n.y * 0.5 + 0.5); }
vec3 warmth(vec3 p, vec3 n, float wrap) {
  vec3 l = uWarmPos + vec3(0.0, 0.14, 0.0) - p;
  float d2 = dot(l, l);
  float a = uWarm.w * 0.032 / (d2 + 0.012);
  return vec3(1.0, 0.58, 0.24) * a * clamp((dot(n, normalize(l)) + wrap) / (1.0 + wrap), 0.0, 1.0);
}
float ggx(vec3 n, vec3 v, vec3 l, float rough) {
  vec3 h = normalize(v + l);
  float a = rough * rough, nh = max(dot(n, h), 0.0);
  float d = nh * nh * (a * a - 1.0) + 1.0;
  float f = 0.04 + 0.96 * pow(1.0 - max(dot(v, h), 0.0), 5.0);
  return a * a / (PI * d * d) * f * max(dot(n, l), 0.0) * 0.5;
}
`;

export const quadVertex = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
