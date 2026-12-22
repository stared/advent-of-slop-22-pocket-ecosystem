import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { common, lighting } from './glsl';
import { BURST, GONE, type Life, RIPE } from './life';
import type { Sim } from './sim';
import { TAU, strainRgb } from './strains';
import { type Terrain, WATER } from './terrain';

/** The slime as a surface: how thick it is, from the mass and the contraction wave. */
const slimeGlsl = /* glsl */ `
uniform sampler2D tTrail, tEnv, tOsc, tSurface, tHabitat;
float thick(vec2 uv) {
  float m = textureLod(tTrail, uv, 0.0).x;
  float body = 1.0 - exp(-1.1 * max(m - 0.1, 0.0));
  return body * (1.0 + 0.3 * textureLod(tOsc, uv, 0.0).x);
}
float relief(vec2 uv) { return textureLod(tSurface, uv, 0.0).x + 0.0165 * thick(uv); }
`;

const groundVertex = /* glsl */ `
${common}
${slimeGlsl}
in vec3 position;
uniform mat4 viewMatrix, projectionMatrix;
out vec3 vP;
void main() {
  vP = vec3(position.x, 0.0, position.z);
  vP.y = relief(position.xz * 0.5 + 0.5);
  gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
}
`;

const groundFragment = /* glsl */ `
${common}
${lighting}
${slimeGlsl}
in vec3 vP;
out vec4 o;
uniform float uTime, uNight;
void main() {
  vec2 uv = vP.xz * 0.5 + 0.5;
  vec2 e = vec2(1.0 / 900.0, 0.0);
  vec4 s = texture(tSurface, uv);
  vec4 hab = texture(tHabitat, uv);
  vec4 tr = texture(tTrail, uv), en = texture(tEnv, uv), os = texture(tOsc, uv);
  float T = thick(uv);
  float cover = smoothstep(0.06, 0.32, T);

  // Substrate
  float n1 = fbm(vP.xz * 26.0), n2 = fbm(vP.xz * 90.0 + 7.0), n3 = vnoise(vP.xz * 300.0);
  vec3 soil = mix(vec3(0.018, 0.012, 0.008), vec3(0.075, 0.047, 0.028), n1 * 0.7 + n2 * 0.5);
  soil = mix(soil, vec3(0.12, 0.085, 0.052), smoothstep(0.62, 0.72, vnoise(vP.xz * 190.0)) * 0.22 * n1);
  vec3 moss = mix(vec3(0.012, 0.028, 0.008), vec3(0.045, 0.08, 0.018), n1 * 0.6 + n2 * 0.5);
  vec3 stone = mix(vec3(0.06, 0.068, 0.068), vec3(0.2, 0.2, 0.19), n1 * 0.9 + n3 * 0.2);
  stone = mix(stone, vec3(0.26, 0.3, 0.22), smoothstep(0.56, 0.66, fbm(vP.xz * 13.0 + 30.0)) * 0.6);
  stone *= 0.75 + 0.5 * n2;
  vec2 along = normalize(vec2(1.14, 0.08));
  vec2 g = vec2(dot(vP.xz, along), dot(vP.xz, vec2(-along.y, along.x)));
  float grain = fbm(g * vec2(14.0, 110.0));
  vec3 wood = mix(vec3(0.045, 0.026, 0.016), vec3(0.24, 0.15, 0.09), grain * 1.15 - 0.1);
  vec3 alb = mix(soil, moss, s.y);
  alb = mix(alb, stone, s.z * (1.0 - s.y));
  alb = mix(alb, wood, s.w * (1.0 - 0.75 * s.y));
  float wet = hab.y;
  alb *= 1.0 - 0.5 * wet;
  // Bacteria: a thin milky film. Old slime: a darker glaze.
  float film = smoothstep(0.32, 0.95, en.x);
  float dots = smoothstep(0.5, 0.75, vnoise(vP.xz * 210.0) * 0.6 + en.x * 0.35);
  alb = mix(alb, vec3(0.56, 0.52, 0.38), film * (0.22 + 0.5 * dots) * (1.0 - cover));
  float glaze = smoothstep(0.1, 0.8, en.y) * (1.0 - cover);
  alb *= 1.0 - 0.3 * glaze;

  float micro = 0.0035 * (1.0 - cover);
  float hx = relief(uv + e.xy) - relief(uv - e.xy) + micro * (fbm((vP.xz + e.xy) * 90.0) - fbm((vP.xz - e.xy) * 90.0));
  float hy = relief(uv + e.yx) - relief(uv - e.yx) + micro * (fbm((vP.xz + e.yx) * 90.0) - fbm((vP.xz - e.yx) * 90.0));
  vec3 n = normalize(vec3(-hx, 4.0 * e.x, -hy));
  vec3 v = normalize(uCam - vP);
  vec4 li = texture(tLight, uv);
  float ao = hab.w * li.g;
  float ndl = max(dot(n, uSunDir), 0.0);
  vec3 sun = uSunCol * li.r;
  vec3 dry = alb * (sun * ndl + ambient(n) * ao + warmth(vP, n, 0.2));
  float rough = mix(0.75, 0.32, max(wet, glaze * 0.7));
  dry += (sun * ggx(n, v, uSunDir, rough) + 0.05 * pow(1.0 - max(dot(n, v), 0.0), 4.0) * uSkyCol * ao) * mix(0.25, 1.0, max(wet, glaze));

  // Slime: light goes in, scatters, and comes back deeper where the vein is thicker.
  vec3 hue = strainColor(atan(tr.z, tr.y));
  // Where strangers mix, both die back to a brown seam.
  float pure = smoothstep(0.35, 0.85, length(tr.yz) / max(tr.x, 1e-4));
  hue = mix(vec3(0.09, 0.045, 0.03), hue, pure);
  float energy = tr.x > 1e-3 ? clamp(en.z / tr.x, 0.0, 1.5) : 0.5;
  float aggr = tr.x > 1e-3 ? tr.w / tr.x : 0.0;
  hue = mix(mix(vec3(dot(hue, vec3(0.33))), hue, 0.62) * 0.8, hue, smoothstep(0.12, 0.6, energy));
  vec3 deep = pow(hue, vec3(1.35 + 0.6 * aggr)) * 0.85;
  vec3 body = mix(hue * 1.12 + 0.02, deep, smoothstep(0.35, 1.0, T));
  // Shuttle streaming: granules slide along the vein, forth and back with the contraction wave.
  vec2 w = vec2(1.0 / 300.0, 0.0);
  vec2 slope = vec2(texture(tTrail, uv + w.xy).x - texture(tTrail, uv - w.xy).x, texture(tTrail, uv + w.yx).x - texture(tTrail, uv - w.yx).x);
  vec2 run = vec2(-slope.y, slope.x) / (length(slope) + 0.4);
  vec2 seat = vP.xz + run * os.x * 0.016;
  float grains = smoothstep(0.5, 0.85, vnoise(seat * 230.0) * 0.65 + vnoise(seat * 520.0) * 0.45);
  float macro = smoothstep(2.6, 0.9, distance(uCam, vP));
  body *= 1.0 + macro * smoothstep(0.25, 0.7, T) * (grains * 0.5 - 0.16);
  float wrap = clamp((dot(n, uSunDir) + 0.55) / 1.55, 0.0, 1.0);
  float thin = 1.0 - smoothstep(0.1, 0.8, T);
  vec3 wetc = body * (sun * wrap * 0.95 + ambient(n) * mix(ao, 1.0, 0.35) * 1.15 + warmth(vP, n, 0.6) * 1.1);
  wetc += body * uSunCol * 0.12 * thin * li.r * pow(max(dot(-v, uSunDir), 0.0), 2.0);
  float fres = 0.03 + 0.5 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
  vec3 r = reflect(-v, n);
  float window = smoothstep(0.75, 0.95, dot(r, normalize(vec3(-0.35, 0.85, 0.35))));
  wetc += sun * ggx(n, v, uSunDir, 0.24) * 1.4 + uSkyCol * (fres * 0.8 + 0.09 * window) * ao;
  // A breath of its own light at night, moving with the contraction wave.
  wetc += hue * uNight * (0.035 + 0.05 * T * (0.5 + 0.5 * os.x));
  vec3 col = mix(dry, wetc, cover * 0.94);
  col += (hue * cover + vec3(0.5, 0.3, 0.12)) * os.z * 0.5;
  col *= smoothstep(1.0, 0.97, length(vP.xz)) * 0.35 + 0.65;
  o = vec4(col, 1.0);
}
`;

const bladeVertex = /* glsl */ `
${common}
${slimeGlsl}
in vec3 position;
in vec4 iA;  // x, z, height, angle
in vec2 iB;  // shade, lean
uniform mat4 viewMatrix, projectionMatrix;
uniform float uTime;
out vec3 vP, vN;
out vec4 vC;
flat out float vTag;
void main() {
  vec2 uv = iA.xy * 0.5 + 0.5;
  float T = thick(uv);
  vec4 tr = textureLod(tTrail, uv, 0.0);
  float h = iA.z * (1.0 - 0.72 * smoothstep(0.1, 0.8, T));
  float c = cos(iA.w), s = sin(iA.w);
  float y = position.y;
  float bend = iB.y * y * y + 0.05 * sin(uTime * 0.7 + iA.x * 9.0 + iA.y * 7.0) * y;
  vec2 side = vec2(position.x, position.z) * iA.z * 0.17 + vec2(bend * h, 0.0);
  vP = vec3(iA.x + c * side.x - s * side.y, textureLod(tSurface, uv, 0.0).x - 0.002 + h * y, iA.y + s * side.x + c * side.y);
  vec2 nn = normalize(vec2(position.x, position.z) + 1e-4);
  vN = normalize(vec3(c * nn.x - s * nn.y, 0.9, s * nn.x + c * nn.y));
  vC = vec4(iB.x, y, smoothstep(0.08, 0.55, T) * smoothstep(0.4, 0.85, length(tr.yz) / max(tr.x, 1e-4)), textureLod(tHabitat, uv, 0.0).w);
  vTag = atan(tr.z, tr.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
}
`;
const bladeFragment = /* glsl */ `
${common}
${lighting}
in vec3 vP, vN;
in vec4 vC;
flat in float vTag;
out vec4 o;
void main() {
  vec3 n = normalize(vN);
  vec3 moss = mix(vec3(0.018, 0.045, 0.012), vec3(0.1, 0.155, 0.032), vC.x);
  moss *= 0.3 + 0.95 * vC.y;
  vec3 alb = mix(moss, strainColor(vTag), vC.z * 0.9);
  vec4 li = texture(tLight, vP.xz * 0.5 + 0.5);
  vec3 v = normalize(uCam - vP);
  float back = pow(max(dot(-v, uSunDir), 0.0), 3.0) * 0.7 * vC.y;
  float wrap = clamp((dot(n, uSunDir) + 0.35) / 1.35, 0.0, 1.0);
  vec3 col = alb * (uSunCol * li.r * (wrap + back) + ambient(n) * vC.w * li.g + warmth(vP, n, 0.6));
  o = vec4(col, 1.0);
}
`;

const plainVertex = /* glsl */ `
precision highp float;
in vec3 position;
in vec3 normal;
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
out vec3 vP, vN;
void main() {
  vP = (modelMatrix * vec4(position, 1.0)).xyz;
  vN = mat3(modelMatrix) * normal;
  gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
}
`;

const bowlFragment = /* glsl */ `
${common}
${lighting}
in vec3 vP, vN;
out vec4 o;
void main() {
  vec3 n = normalize(vN), v = normalize(uCam - vP);
  float an = atan(vP.z, vP.x) * 6.0;
  float y = vP.y + 0.022 * (fbm(vec2(an, 1.0)) - 0.5) * 2.0;
  float grit = vnoise(vec2(an * 14.0, vP.y * 90.0)), fine = fbm(vec2(an * 9.0, vP.y * 60.0));
  vec3 soil = mix(vec3(0.04, 0.025, 0.016), vec3(0.13, 0.08, 0.045), fine + 0.3 * grit);
  vec2 cell = vec2(an * 5.0, vP.y * 32.0), id = floor(cell);
  float best = 9.0, second = 9.0, tone = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 q = id + vec2(i, j);
    float d = length(q + 0.2 + 0.6 * vec2(hash21(q), hash21(q + 9.0)) - cell);
    if (d < best) { second = best; best = d; tone = hash21(q + 3.0); } else second = min(second, d);
  }
  float edge = smoothstep(0.0, 0.25, second - best);
  vec3 coal = vec3(0.018) + 0.035 * tone * edge;
  vec3 pebble = mix(vec3(0.2, 0.18, 0.15), vec3(0.5, 0.45, 0.38), tone) * (0.25 + 0.75 * edge);
  vec3 sand = mix(vec3(0.3, 0.23, 0.14), vec3(0.42, 0.33, 0.21), grit);
  vec3 alb = mix(pebble, coal, smoothstep(-0.285, -0.275, y));
  alb = mix(alb, sand, smoothstep(-0.215, -0.208, y));
  alb = mix(alb, soil, smoothstep(-0.185, -0.17, y));
  float sun = max(dot(n, uSunDir), 0.0);
  vec3 col = alb * (uSunCol * sun * 0.8 + ambient(n) * 0.85);
  // The glass around it.
  float f = pow(1.0 - max(dot(n, v), 0.0), 3.0);
  vec3 r = reflect(-v, n);
  float win = smoothstep(0.02, 0.0, abs(r.x + 0.55) - 0.16) * smoothstep(0.02, 0.0, abs(r.y - 0.12) - 0.3) * step(0.012, abs(r.x + 0.55)) * step(0.0, r.z);
  col += uSkyCol * (0.55 * f + 0.05 + 0.16 * win) + uSunCol * ggx(n, v, uSunDir, 0.16) * 0.6;
  o = vec4(col, 1.0);
}
`;

const domeFragment = /* glsl */ `
${common}
${lighting}
in vec3 vP, vN;
out vec4 o;
uniform float uDome;
void main() {
  vec3 n = normalize(vN), v = normalize(uCam - vP);
  float nv = abs(dot(n, v));
  float f = pow(1.0 - nv, 3.5);
  vec3 r = reflect(-v, n);
  float win = smoothstep(0.03, 0.0, abs(r.x + 0.5) - 0.17) * smoothstep(0.03, 0.0, abs(r.y - 0.5) - 0.26) * step(0.014, abs(r.x + 0.5)) * step(0.014, abs(r.y - 0.52)) * step(0.0, r.z);
  // Breath on the glass, near the rim.
  float mist = smoothstep(0.3, 0.02, vP.y) * (0.35 + 0.65 * fbm(vec2(atan(vP.z, vP.x) * 5.0, vP.y * 9.0)));
  float drop = smoothstep(0.8, 0.95, vnoise(vec2(atan(vP.z, vP.x) * 60.0, vP.y * 60.0))) * mist;
  float a = 0.02 + 0.5 * f + 0.035 * win + 0.05 * mist * (1.0 - nv * 0.6) + 0.1 * drop;
  vec3 col = uSkyCol * (0.9 + 0.5 * win) + uSunCol * ggx(n, v, uSunDir, 0.12) * 0.8;
  a *= uDome;
  o = vec4(col * a, a * 0.55);
}
`;

const waterFragment = /* glsl */ `
${common}
${lighting}
uniform sampler2D tSurface;
uniform float uTime;
in vec3 vP, vN;
out vec4 o;
void main() {
  float depth = vP.y - texture(tSurface, vP.xz * 0.5 + 0.5).x;
  if (depth < 0.0) discard;
  vec2 q = vP.xz * 22.0;
  float t = uTime * 0.22;
  vec2 g = vec2(vnoise(q + t) - vnoise(q + vec2(0.3, 0.0) + t), vnoise(q - t * 0.8) - vnoise(q + vec2(0.0, 0.3) - t * 0.8));
  vec3 n = normalize(vec3(g.x * 0.12, 1.0, g.y * 0.12)), v = normalize(uCam - vP);
  float f = 0.03 + 0.97 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
  float li = texture(tLight, vP.xz * 0.5 + 0.5).r;
  vec3 deep = vec3(0.012, 0.03, 0.022) * (uSunCol * li + uSkyCol);
  float a = clamp(1.0 - exp(-depth * 34.0), 0.0, 0.92);
  vec3 col = deep * a + uSkyCol * f * 1.2 + uSunCol * li * ggx(n, v, uSunDir, 0.09);
  float edge = smoothstep(0.004, 0.0, depth);
  o = vec4(col + edge * 0.06 * uSkyCol, min(1.0, a + f));
}
`;

const bodyVertex = /* glsl */ `
${common}
in vec3 position;
in vec3 normal;
in float aHead;        // 0 stalk, 1 head
in vec4 iA;            // base, size
in vec4 iB;            // turn, lean, growth 0..1, age after bursting 0..1
in vec3 iC;
uniform mat4 viewMatrix, projectionMatrix;
uniform float uNeck, uTime;
out vec3 vP, vN, vC;
out vec4 vK;
void main() {
  float up = smoothstep(0.0, 0.6, iB.z), swell = smoothstep(0.25, 0.9, iB.z);
  float wither = iB.w;
  vec3 p = position;
  float neck = uNeck * up;
  if (aHead > 0.5) {
    p.y -= uNeck;
    p *= mix(0.22 * step(0.001, iB.z), 1.0, swell) * (1.0 - 0.45 * wither);
    p.xz *= 1.0 + 0.25 * sin(PI * min(wither * 3.0, 1.0));
    p.y += neck;
  } else p.y *= up;
  p *= iA.w * (1.0 - smoothstep(0.75, 1.0, wither));
  float bend = iB.y * p.y * p.y / max(iA.w, 1e-3) * 1.6 + wither * p.y * 0.35 + 0.02 * p.y * sin(uTime + iA.x * 30.0);
  float c = cos(iB.x), s = sin(iB.x);
  vP = iA.xyz + vec3(c * p.x - s * p.z + c * bend, p.y - bend * 0.25, s * p.x + c * p.z + s * bend);
  vN = vec3(c * normal.x - s * normal.z, normal.y, s * normal.x + c * normal.z);
  vC = iC;
  vK = vec4(aHead, swell, wither, position.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
}
`;
const bodyFragment = /* glsl */ `
${common}
${lighting}
in vec3 vP, vN, vC;
in vec4 vK;
out vec4 o;
uniform float uGloss, uFuzz, uIrid;
uniform vec3 uStalk;
uniform float uNight;
void main() {
  vec3 n = normalize(vN), v = normalize(uCam - vP);
  float nv = max(dot(n, v), 0.0);
  float ripe = smoothstep(0.55, 1.0, vK.y);
  vec3 ripeC = vC;
  // Diachea: thin-film colours over blue.
  ripeC = mix(ripeC, 0.5 + 0.5 * cos(TAU * (nv * 1.1 + vec3(0.62, 0.78, 0.98) + 0.25 * vnoise(vP.xy * 160.0))), uIrid * 0.6);
  vec3 alb = mix(mix(vC, vec3(0.85, 0.82, 0.72), 0.55), ripeC, ripe);
  alb = mix(alb, vC * 0.35 + vec3(0.12, 0.1, 0.08), vK.z);
  alb = mix(uStalk, alb, vK.x);
  float grain = vnoise(vP.xz * 700.0 + vP.y * 500.0);
  alb *= 1.0 - uFuzz * 0.45 * grain;
  vec4 li = texture(tLight, vP.xz * 0.5 + 0.5);
  float wrap = clamp((dot(n, uSunDir) + 0.4) / 1.4, 0.0, 1.0);
  float sun = mix(li.r, 1.0, 0.25);
  vec3 col = alb * (uSunCol * sun * wrap + ambient(n) * 0.95 + warmth(vP, n, 0.6));
  col += alb * uSunCol * sun * 0.4 * pow(1.0 - nv, 2.0) * max(dot(-v, uSunDir), 0.0);
  col += (uSunCol * sun * ggx(n, v, uSunDir, 0.22) + uSkyCol * (0.04 + 0.35 * pow(1.0 - nv, 4.0))) * uGloss * vK.x;
  col += alb * uFuzz * 0.35 * pow(1.0 - nv, 2.0) * uSkyCol;
  col += alb * uNight * 0.05;
  o = vec4(col, 1.0);
}
`;

const bugVertex = /* glsl */ `
precision highp float;
in vec3 position, normal;
in float aTone;
in vec4 iA; // position, heading
in vec2 iB; // walk phase, moving
uniform mat4 viewMatrix, projectionMatrix;
out vec3 vP, vN;
out float vT;
void main() {
  vec3 p = position;
  p.y += 0.0007 * sin(iB.x * 0.5 + position.x * 300.0) * iB.y;
  float c = cos(iA.w), s = sin(iA.w);
  vP = iA.xyz + vec3(c * p.x - s * p.z, p.y, s * p.x + c * p.z);
  vN = vec3(c * normal.x - s * normal.z, normal.y, s * normal.x + c * normal.z);
  vT = aTone;
  gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
}
`;
const bugFragment = /* glsl */ `
${common}
${lighting}
in vec3 vP, vN;
in float vT;
out vec4 o;
void main() {
  vec3 n = normalize(vN), v = normalize(uCam - vP);
  vec3 alb = mix(vec3(0.3, 0.33, 0.42), vec3(0.62, 0.58, 0.55), vT);
  float li = texture(tLight, vP.xz * 0.5 + 0.5).r;
  o = vec4(alb * (uSunCol * li * max(dot(n, uSunDir), 0.0) + ambient(n) + warmth(vP, n, 0.4)) + (uSunCol * li * ggx(n, v, uSunDir, 0.35) + 0.08 * uSkyCol), 1.0);
}
`;

const plantFragment = /* glsl */ `
${common}
${lighting}
in vec3 vP, vN;
out vec4 o;
uniform vec3 uTint, uTint2;
uniform float uLeaf;
void main() {
  vec3 v = normalize(uCam - vP), n = normalize(vN);
  if (dot(n, v) < 0.0) n = -n;
  vec3 alb = mix(uTint, uTint2, vnoise(vP.xz * 40.0));
  float li = mix(texture(tLight, vP.xz * 0.5 + 0.5).r, 1.0, 0.35);
  float through = pow(max(dot(-v, uSunDir), 0.0), 2.0) * uLeaf;
  float wrap = clamp((dot(n, uSunDir) + 0.3) / 1.3, 0.0, 1.0);
  o = vec4(alb * (uSunCol * li * (wrap + through) + ambient(n) * 0.8 + warmth(vP, n, 0.5)) + 0.05 * uSkyCol * pow(1.0 - max(dot(n, v), 0.0), 4.0), 1.0);
}
`;

const tableFragment = /* glsl */ `
${common}
uniform vec3 uFog, uFloor;
uniform vec3 uSunDir;
in vec3 vP, vN;
out vec4 o;
void main() {
  float r = length(vP.xz);
  float s = length(vP.xz + normalize(uSunDir.xz) * 0.28);
  float shade = 1.0 - 0.72 * smoothstep(1.25, 0.55, r) - 0.25 * smoothstep(1.5, 0.6, s);
  float grain = 0.94 + 0.12 * fbm(vP.xz * vec2(2.0, 26.0));
  o = vec4(mix(uFloor * grain * max(shade, 0.12), uFog, smoothstep(1.2, 5.5, r)), 1.0);
}
`;
const skyFragment = /* glsl */ `
${common}
uniform vec3 uFog, uTop;
uniform float uTime;
in vec3 vP, vN;
out vec4 o;
void main() {
  vec3 d = normalize(vP);
  vec3 c = mix(uFog, uTop, smoothstep(-0.02, 0.55, d.y));
  // A blurred garden behind.
  vec2 q = vec2(atan(d.z, d.x) * 4.0, d.y * 6.0);
  for (int k = 0; k < 2; k++) {
    vec2 g = q * (1.0 + float(k)) + float(k) * 7.3;
    vec2 id = floor(g), f = fract(g) - 0.5;
    vec2 off = 0.5 * (vec2(hash21(id), hash21(id + 5.0)) - 0.5);
    float rad = 0.12 + 0.13 * hash21(id + 8.0);
    float disc = smoothstep(rad, rad - 0.05, length(f - off));
    c += disc * uTop * (0.1 + 0.16 * hash21(id + 2.0)) * smoothstep(-0.02, 0.12, d.y);
  }
  o = vec4(c, 1.0);
}
`;

type Kind = { head: [number, number][] | 'lobed' | 'fingers'; neck: number; size: number; gloss: number; fuzz: number; irid: number; stalk: [number, number, number] };
const oval = (y0: number, y1: number, r: number, power = 1): [number, number][] =>
  Array.from({ length: 11 }, (_, k) => {
    const t = k / 10;
    return [Math.max(0.0001, r * Math.sin(Math.PI * t) ** (0.75 * power)), y0 + (y1 - y0) * (0.5 - 0.5 * Math.cos(Math.PI * t))];
  });
/** One shape for each genus, in the order of the palette. A unit is the full height. */
const KINDS: Kind[] = [
  { head: 'lobed', neck: 0.66, size: 0.064, gloss: 0.4, fuzz: 0.4, irid: 0, stalk: [0.32, 0.22, 0.06] },
  { head: oval(0.1, 1, 0.3), neck: 0.12, size: 0.034, gloss: 1.3, fuzz: 0, irid: 0, stalk: [0.3, 0.2, 0.08] },
  { head: oval(0.3, 1, 0.13, 0.7), neck: 0.3, size: 0.066, gloss: 0.1, fuzz: 1, irid: 0, stalk: [0.25, 0.05, 0.04] },
  { head: oval(-0.1, 0.85, 0.52), neck: 0, size: 0.03, gloss: 0.35, fuzz: 0.35, irid: 0, stalk: [0.3, 0.1, 0.1] },
  { head: oval(0.76, 1, 0.12), neck: 0.76, size: 0.075, gloss: 0.3, fuzz: 0.8, irid: 0, stalk: [0.08, 0.04, 0.07] },
  { head: oval(0.38, 1, 0.15, 0.75), neck: 0.38, size: 0.056, gloss: 1.2, fuzz: 0, irid: 1, stalk: [0.8, 0.78, 0.7] },
  { head: 'fingers', neck: 0.02, size: 0.05, gloss: 0.9, fuzz: 0, irid: 0, stalk: [0.8, 0.85, 0.82] },
  { head: oval(0.45, 1, 0.22, 1.15), neck: 0.45, size: 0.048, gloss: 1.3, fuzz: 0, irid: 0, stalk: [0.16, 0.08, 0.03] },
];
const PER_KIND = 260;

const tag = (geometry: THREE.BufferGeometry, name: string, value: number): THREE.BufferGeometry => {
  geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(geometry.attributes.position!.count).fill(value), 1));
  return geometry;
};
const bodyGeometry = (kind: Kind): THREE.BufferGeometry => {
  const heads: THREE.BufferGeometry[] = [];
  if (kind.head === 'lobed') {
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * TAU;
      const s = new THREE.SphereGeometry(0.115, 10, 7);
      s.scale(1, 0.85, 1).translate(Math.cos(a) * 0.115, 0.78 + 0.05 * Math.sin(k * 2.4), Math.sin(a) * 0.115);
      heads.push(s);
    }
    heads.push(new THREE.SphereGeometry(0.13, 10, 7).translate(0, 0.86, 0));
  } else if (kind.head === 'fingers') {
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * TAU + 0.4;
      const f = new THREE.CapsuleGeometry(0.045, 0.5 - 0.07 * k, 3, 7).translate(0, 0.3, 0);
      heads.push(f.rotateZ(-0.4 + 0.06 * k).rotateY(a));
    }
  } else {
    heads.push(new THREE.LatheGeometry(kind.head.map(([x, y]) => new THREE.Vector2(x, y)), 14));
  }
  const parts = heads.map((h) => tag(h, 'aHead', 1));
  if (kind.neck > 0.05) {
    const stalk = new THREE.CylinderGeometry(0.018, 0.034, kind.neck * 1.06, 6, 4, true).translate(0, kind.neck * 0.53, 0);
    parts.push(tag(stalk, 'aHead', 0));
  }
  return mergeGeometries(parts.map((p) => { p.deleteAttribute('uv'); return p; }))!;
};

const bugGeometry = (): THREE.BufferGeometry => {
  const parts: THREE.BufferGeometry[] = [];
  const ball = (x: number, y: number, r: number, sx: number, tone: number): void => {
    parts.push(tag(new THREE.SphereGeometry(r, 10, 7).scale(sx, 0.9, 1).translate(x, y, 0), 'aTone', tone));
  };
  ball(-0.0085, 0.0058, 0.0036, 1.3, 0);
  ball(-0.004, 0.0063, 0.0042, 1.1, 0.35);
  ball(0.001, 0.0062, 0.0041, 1.1, 0);
  ball(0.0055, 0.0058, 0.0035, 1.1, 0.35);
  ball(0.0102, 0.0055, 0.0032, 1.05, 0.1);
  const limb = (from: THREE.Vector3, to: THREE.Vector3, r: number): void => {
    const d = to.clone().sub(from);
    const g = new THREE.CylinderGeometry(r * 0.6, r, d.length(), 4, 1, true).translate(0, d.length() / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
    parts.push(tag(g.translate(from.x, from.y, from.z), 'aTone', 0.6));
  };
  for (const side of [-1, 1]) {
    limb(new THREE.Vector3(0.012, 0.007, side * 0.0015), new THREE.Vector3(0.022, 0.0125, side * 0.0065), 0.0007);
    for (const x of [-0.002, 0.002, 0.006]) limb(new THREE.Vector3(x, 0.005, side * 0.002), new THREE.Vector3(x * 1.4, 0, side * 0.0085), 0.0007);
  }
  limb(new THREE.Vector3(-0.012, 0.005, 0), new THREE.Vector3(-0.019, 0.002, 0), 0.0009);
  return mergeGeometries(parts.map((p) => { p.deleteAttribute('uv'); return p; }))!;
};

const frond = (length: number, lift: number, turn: number): THREE.BufferGeometry => {
  const v: number[] = [];
  const spine = (t: number): THREE.Vector3 =>
    new THREE.Vector3(Math.cos(turn) * length * t * 0.85, lift * (t * 1.7 - t * t * 1.15), Math.sin(turn) * length * t * 0.85);
  const across = new THREE.Vector3(-Math.sin(turn), 0, Math.cos(turn));
  const n = 24;
  for (let k = 1; k < n; k++) {
    const t = k / n;
    const a = spine(t);
    const b = spine(t + 0.55 / n);
    const w = length * 0.3 * Math.sin(Math.PI * Math.min(1, t * 0.86 + 0.13)) ** 0.9;
    const tip = spine(Math.min(1, t + 0.07));
    for (const side of [-1, 1]) {
      const end = tip.clone().addScaledVector(across, w * side).add(new THREE.Vector3(0, -w * 0.28, 0));
      const mid = a.clone().lerp(end, 0.5).add(new THREE.Vector3(0, 0.004, 0)).addScaledVector(b.clone().sub(a), 1.3);
      for (const p of [a, b, mid, a, mid, end]) v.push(p.x, p.y, p.z);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(v), 3));
  g.computeVertexNormals();
  return g;
};

type Uniforms = Record<string, THREE.IUniform>;

export class World {
  readonly scene = new THREE.Scene();
  readonly shared: Uniforms;
  private readonly bodies: { mesh: THREE.Mesh; a: THREE.InstancedBufferAttribute; b: THREE.InstancedBufferAttribute; c: THREE.InstancedBufferAttribute }[] = [];
  private readonly bugs: { mesh: THREE.Mesh; a: THREE.InstancedBufferAttribute; b: THREE.InstancedBufferAttribute };
  private readonly dust: THREE.Points;

  constructor(private readonly sim: Sim, private readonly terrain: Terrain, sunDir: THREE.Vector3, detail: number) {
    const u = (value: unknown): THREE.IUniform => ({ value });
    this.shared = {
      uSunDir: u(sunDir), uSunCol: u(new THREE.Color()), uSkyCol: u(new THREE.Color()), uDome: u(1), uGroundCol: u(new THREE.Color()),
      uFog: u(new THREE.Color()), uTop: u(new THREE.Color()), uFloor: u(new THREE.Color()), uNight: u(0),
      tLight: u(sim.lightMap), tTrail: u(null), tEnv: u(null), tOsc: u(null),
      tSurface: u(terrain.surfaceTexture), tHabitat: u(terrain.habitatTexture),
      uWarm: u(sim.warm), uWarmPos: u(new THREE.Vector3()), uCam: u(new THREE.Vector3()), uTime: u(0), uScale: u(1000),
    };
    const add = (geometry: THREE.BufferGeometry, vertexShader: string, fragmentShader: string, own: Uniforms = {}, more: Partial<THREE.ShaderMaterialParameters> = {}): THREE.Mesh => {
      const material = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader, fragmentShader, uniforms: { ...this.shared, ...own }, ...more });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      return mesh;
    };

    add(new THREE.SphereGeometry(30, 32, 20), plainVertex, skyFragment, {}, { side: THREE.BackSide, depthWrite: false }).renderOrder = -2;
    add(new THREE.CircleGeometry(30, 64).rotateX(-Math.PI / 2).translate(0, -0.432, 0), plainVertex, tableFragment).renderOrder = -1;
    add(this.discGeometry(Math.round(420 * detail)), groundVertex, groundFragment);
    add(this.bowlGeometry(), plainVertex, bowlFragment);
    this.moss(Math.round(90000 * detail), add);
    this.plants(add);
    KINDS.forEach((kind, k) => {
      const g = new THREE.InstancedBufferGeometry().copy(bodyGeometry(kind) as THREE.InstancedBufferGeometry);
      const at = (size: number, name: string): THREE.InstancedBufferAttribute => {
        const attribute = new THREE.InstancedBufferAttribute(new Float32Array(PER_KIND * size), size);
        attribute.setUsage(THREE.DynamicDrawUsage);
        g.setAttribute(name, attribute);
        return attribute;
      };
      const [a, b, c] = [at(4, 'iA'), at(4, 'iB'), at(3, 'iC')];
      g.instanceCount = 0;
      const mesh = add(g, bodyVertex, bodyFragment, {
        uNeck: u(kind.neck), uGloss: u(kind.gloss), uFuzz: u(kind.fuzz), uIrid: u(kind.irid),
        uStalk: u(new THREE.Vector3(...kind.stalk.map((v) => v ** 1.6))),
      }, { side: THREE.DoubleSide });
      mesh.userData.size = KINDS[k]!.size;
      this.bodies.push({ mesh, a, b, c });
    });
    {
      const g = new THREE.InstancedBufferGeometry().copy(bugGeometry() as THREE.InstancedBufferGeometry);
      const a = new THREE.InstancedBufferAttribute(new Float32Array(32 * 4), 4);
      const b = new THREE.InstancedBufferAttribute(new Float32Array(32 * 2), 2);
      g.setAttribute('iA', a);
      g.setAttribute('iB', b);
      g.instanceCount = 0;
      this.bugs = { mesh: add(g, bugVertex, bugFragment, {}, { side: THREE.DoubleSide }), a, b };
    }
    add(new THREE.CircleGeometry(0.36, 48).rotateX(-Math.PI / 2).translate(0.44, WATER, 0.4), plainVertex, waterFragment, {}, {
      transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });

    const dust = new THREE.BufferGeometry();
    dust.setAttribute('position', new THREE.BufferAttribute(new Float32Array(1100 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    dust.setAttribute('aC', new THREE.BufferAttribute(new Float32Array(1100 * 4), 4).setUsage(THREE.DynamicDrawUsage));
    this.dust = new THREE.Points(dust, new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, uniforms: this.shared, transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      vertexShader: 'precision highp float; in vec3 position; in vec4 aC; uniform mat4 viewMatrix, projectionMatrix; uniform float uScale; out vec4 vC; void main() { vec4 p = viewMatrix * vec4(position, 1.0); vC = aC; gl_Position = projectionMatrix * p; gl_PointSize = clamp(uScale * 0.0042 / -p.z, 1.5, 14.0); }',
      fragmentShader: 'precision highp float; in vec4 vC; out vec4 o; uniform vec3 uSunCol, uSkyCol; void main() { float a = smoothstep(1.0, 0.2, length(gl_PointCoord - 0.5) * 2.0) * vC.a; o = vec4(vC.rgb * (uSunCol * 0.5 + uSkyCol) * a, a * 0.8); }',
    }));
    this.dust.frustumCulled = false;
    this.dust.renderOrder = 5;
    this.scene.add(this.dust);

    const profile = Array.from({ length: 40 }, (_, k) => {
      const t = (k / 39) * (Math.PI / 2);
      return new THREE.Vector2(Math.max(1e-4, 1.012 * Math.cos(t) ** 0.8), 0.98 * Math.sin(t) - 0.02);
    });
    add(new THREE.LatheGeometry(profile, 96), plainVertex, domeFragment, {}, {
      transparent: true, depthWrite: false, side: THREE.FrontSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    }).renderOrder = 10;
  }

  /** A square grid pressed into a disc, so that triangles are even and the rim is exact. */
  private discGeometry(n: number): THREE.BufferGeometry {
    const g = new THREE.PlaneGeometry(2, 2, n, n);
    const p = g.attributes.position!;
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k);
      const z = -p.getY(k);
      p.setXYZ(k, x * Math.sqrt(1 - (z * z) / 2), 0, z * Math.sqrt(1 - (x * x) / 2));
    }
    return g;
  }

  private bowlGeometry(): THREE.BufferGeometry {
    const around = 220;
    const rows = 26;
    const position: number[] = [];
    const index: number[] = [];
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= around; i++) {
        const a = (i / around) * TAU;
        const top = this.terrain.height(Math.cos(a) * 0.995, Math.sin(a) * 0.995) + 0.004;
        const t = j / rows;
        const r = t < 0.02 ? 1 : 0.62 + 0.38 * Math.sqrt(Math.max(0, 1 - t ** 3.2));
        const y = top + (-0.43 - top) * t;
        position.push(Math.cos(a) * r, y, Math.sin(a) * r);
        if (i < around && j < rows) {
          const k = j * (around + 1) + i;
          index.push(k, k + 1, k + around + 1, k + 1, k + around + 2, k + around + 1);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(position), 3));
    g.setIndex(index);
    const joined = mergeVertices(g, 1e-5);
    joined.computeVertexNormals();
    return joined;
  }

  private moss(count: number, add: (g: THREE.BufferGeometry, v: string, f: string, own?: Uniforms, more?: Partial<THREE.ShaderMaterialParameters>) => THREE.Mesh): void {
    const g = new THREE.InstancedBufferGeometry();
    const ring = (y: number, r: number): number[][] => [0, 1, 2].map((k) => [Math.cos((k / 3) * TAU) * r, y, Math.sin((k / 3) * TAU) * r]);
    const [lo, mid] = [ring(0, 0.75), ring(0.5, 1)];
    const v: number[] = [];
    for (let k = 0; k < 3; k++) {
      const m = (k + 1) % 3;
      for (const p of [lo[k]!, mid[k]!, lo[m]!, lo[m]!, mid[k]!, mid[m]!, mid[k]!, [0, 1, 0], mid[m]!]) v.push(...p);
    }
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(v), 3));
    const a: number[] = [];
    const b: number[] = [];
    for (let k = 0; a.length < count * 4 && k < count * 8; k++) {
      const r = Math.sqrt(Math.random()) * 0.992;
      const t = Math.random() * TAU;
      const x = Math.cos(t) * r;
      const z = Math.sin(t) * r;
      const m = this.terrain.moss(x, z);
      if (Math.random() > m * m * 1.1) continue;
      const clump = 0.5 + 0.5 * Math.sin(x * 31 + Math.sin(z * 27) * 2) * Math.sin(z * 34 + 1);
      a.push(x, z, (0.009 + 0.017 * Math.random()) * (0.55 + 0.75 * clump) * (0.4 + 0.6 * m), Math.random() * TAU);
      b.push(Math.min(1, 0.55 * clump + 0.45 * Math.random()), 0.15 + 0.7 * Math.random());
    }
    g.setAttribute('iA', new THREE.InstancedBufferAttribute(new Float32Array(a), 4));
    g.setAttribute('iB', new THREE.InstancedBufferAttribute(new Float32Array(b), 2));
    g.instanceCount = a.length / 4;
    add(g, bladeVertex, bladeFragment, {}, { side: THREE.DoubleSide });
  }

  private plants(add: (g: THREE.BufferGeometry, v: string, f: string, own?: Uniforms, more?: Partial<THREE.ShaderMaterialParameters>) => THREE.Mesh): void {
    const at = (g: THREE.BufferGeometry, x: number, z: number, sink = 0.005): THREE.BufferGeometry => g.translate(x, this.terrain.height(x, z) - sink, z);
    const fronds: THREE.BufferGeometry[] = [];
    for (const [x, z, size, n] of [[-0.68, -0.36, 0.34, 9], [0.58, -0.6, 0.26, 7], [0.88, 0.22, 0.16, 6]] as const) {
      for (let k = 0; k < n; k++) {
        const s = size * (0.7 + 0.45 * Math.abs(Math.sin(k * 3.7)));
        fronds.push(at(frond(s, s * (0.85 + 0.4 * Math.sin(k * 5.1)), (k / n) * TAU + 0.35 * Math.sin(k * 7)), x, z));
      }
    }
    const color = (r: number, g: number, b: number): THREE.IUniform => ({ value: new THREE.Vector3(r, g, b) });
    add(mergeGeometries(fronds)!, plainVertex, plantFragment, { uTint: color(0.022, 0.07, 0.018), uTint2: color(0.06, 0.13, 0.03), uLeaf: { value: 1 } }, { side: THREE.DoubleSide });

    // Bonnet mushrooms on the branch.
    const caps: THREE.BufferGeometry[] = [];
    const stems: THREE.BufferGeometry[] = [];
    const cap = [[0.001, 1], [0.2, 0.985], [0.42, 0.92], [0.62, 0.8], [0.76, 0.62], [0.82, 0.44], [0.78, 0.43], [0.5, 0.6], [0.05, 0.75]].map(([x, y]) => new THREE.Vector2(x!, y!));
    for (const [x, z, s] of [[-0.25, -0.47, 0.05], [-0.2, -0.5, 0.036], [-0.29, -0.44, 0.03], [0.3, -0.42, 0.04], [0.34, -0.45, 0.026], [-0.8, 0.12, 0.034]] as const) {
      const y = this.terrain.height(x, z) - 0.006;
      caps.push(new THREE.LatheGeometry(cap, 18).scale(s * 0.62, s * 0.75, s * 0.62).translate(x, y + s * 1.05, z));
      stems.push(new THREE.CylinderGeometry(s * 0.055, s * 0.08, s * 1.7, 7, 1, true).translate(x, y + s * 0.85, z));
    }
    add(mergeGeometries(caps)!, plainVertex, plantFragment, { uTint: color(0.42, 0.27, 0.16), uTint2: color(0.6, 0.45, 0.31), uLeaf: { value: 0.8 } }, { side: THREE.DoubleSide });
    add(mergeGeometries(stems)!, plainVertex, plantFragment, { uTint: color(0.4, 0.33, 0.25), uTint2: color(0.55, 0.48, 0.38), uLeaf: { value: 0.5 } }, { side: THREE.DoubleSide });
  }

  update(life: Life, time: number): void {
    const s = this.shared;
    s.tTrail!.value = this.sim.trail;
    s.tEnv!.value = this.sim.env;
    s.tOsc!.value = this.sim.osc;
    s.uTime!.value = time;

    const count = KINDS.map(() => 0);
    const occ = this.sim.occluders.geometry.attributes.position as THREE.BufferAttribute;
    let shades = 0;
    for (const f of life.fruitings) {
      const body = this.bodies[f.genus]!;
      const [r, g, b] = strainRgb(f.genome.tag);
      const wither = Math.max(0, (f.age - BURST) / (GONE - BURST));
      for (const h of f.heads) {
        const k = count[f.genus]!;
        if (k >= PER_KIND) break;
        const grow = Math.min(1, Math.max(0, (f.age - 90 - h.delay) / (RIPE - 270)));
        const size = h.size * (body.mesh.userData.size as number);
        body.a.setXYZW(k, h.x, h.y - 0.002, h.z, size);
        body.b.setXYZW(k, h.turn, h.lean, grow, wither);
        body.c.setXYZ(k, r ** 2.2, g ** 2.2, b ** 2.2);
        count[f.genus] = k + 1;
        if (shades < 1024) occ.setXYZ(shades++, h.x, h.z, size * 0.5 * grow * (1 - wither));
      }
    }
    for (let k = shades; k < 1024; k++) occ.setXYZ(k, 9, 9, 0);
    occ.needsUpdate = true;
    this.bodies.forEach((body, k) => {
      (body.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = count[k]!;
      body.mesh.visible = count[k]! > 0;
      for (const attribute of [body.a, body.b, body.c]) attribute.needsUpdate = true;
    });

    life.springtails.forEach((t, k) => {
      this.bugs.a.setXYZW(k, t.x, t.y, t.z, t.heading);
      this.bugs.b.setXY(k, t.walk, t.meal > 0 ? 0 : 1);
    });
    (this.bugs.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = life.springtails.length;
    this.bugs.a.needsUpdate = this.bugs.b.needsUpdate = true;

    const p = this.dust.geometry.attributes.position as THREE.BufferAttribute;
    const c = this.dust.geometry.attributes.aC as THREE.BufferAttribute;
    let n = 0;
    for (const spore of life.spores) {
      if (spore.age < 0) continue;
      const [r, g, b] = strainRgb(spore.genome.tag);
      p.setXYZ(n, spore.x, spore.y, spore.z);
      c.setXYZW(n, r, g, b, (spore.fertile ? 1 : 0.7) * Math.min(1, spore.age / 20, (spore.life - spore.age) / 40 + 0.05));
      n++;
    }
    for (let k = 0; k < 70; k++) {
      // Motes that were always there.
      const a = k * 2.4 + time * 0.01 * (1 + (k % 3));
      const r = 0.9 * Math.sqrt(((k * 7) % 70) / 70);
      p.setXYZ(n, Math.cos(a) * r, 0.1 + 0.5 * (0.5 + 0.5 * Math.sin(time * 0.06 + k * 1.7)) * (1 - r * 0.5), Math.sin(a) * r);
      c.setXYZW(n, 0.9, 0.85, 0.7, 0.22);
      n++;
    }
    this.dust.geometry.setDrawRange(0, n);
    p.needsUpdate = c.needsUpdate = true;
  }
}
