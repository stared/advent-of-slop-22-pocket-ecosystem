import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { common, lighting } from './glsl';
import { BURST, GONE, type Life, RIPE } from './life';
import type { Sim } from './sim';
import { TAU, strainRgb } from './strains';
import { type Terrain, WATER } from './terrain';

/** The slime as a surface: how thick it is, from the mass and the contraction wave. */
const slimeGlsl = /* glsl */ `
uniform sampler2D tTrail, tTraits, tEnv, tOsc, tSurface, tHabitat;
uniform vec4 uMean, uSpread;
// The body of each genus: mass that does not show, gain, how flat, height.
const vec4 BODY[8] = vec4[8](
  vec4(0.05, 1.0, 0.70, 1.0), vec4(0.02, 1.3, 0.45, 0.62), vec4(0.10, 1.6, 0.85, 0.7), vec4(0.12, 0.9, 0.62, 2.3),
  vec4(0.10, 1.7, 0.95, 0.75), vec4(0.10, 1.2, 0.75, 1.25), vec4(0.08, 1.3, 0.8, 0.9), vec4(0.05, 1.0, 0.6, 1.35));
/** Of what lives here, how much is of one kind: strangers leave a furrow between them. */
float oneKind(vec4 t) {
  if (t.x < 1e-3) return 1.0;
  float c = float(genusOf(atan(t.z, t.y))) * TAU / 8.0;
  return smoothstep(0.84, 0.965, dot(t.yz, vec2(cos(c), sin(c))) / t.x);
}
/** Distance to the nearest wall between cells of a jittered grid. */
float foam(vec2 p) {
  vec2 id = floor(p), f = p - id;
  float d1 = 9.0, d2 = 9.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 q = vec2(i, j);
    float d = length(q + 0.1 + 0.8 * vec2(hash21(id + q), hash21(id + q + 57.0)) - f);
    if (d < d1) { d2 = d1; d1 = d; } else d2 = min(d2, d);
  }
  return d2 - d1;
}
/** Domes of many sizes, each grown to a share of its full size. */
float cushions(vec2 p, float grown) {
  vec2 id = floor(p), f = p - id;
  float h = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 q = vec2(i, j);
    float own = hash21(id + q + 13.0), r = (0.3 + 0.35 * own) * smoothstep(0.25 * own, 0.45 + 0.4 * own, grown);
    float d = length(q + 0.2 + 0.6 * vec2(hash21(id + q), hash21(id + q + 57.0)) - f) / max(r, 1e-3);
    if (d < 1.0) h = max(h, sqrt(1.0 - d * d) * (0.55 + 0.45 * own) * smoothstep(0.0, 0.2, r));
  }
  return h;
}
float thick(vec2 uv) {
  vec4 t = textureLod(tTrail, uv, 0.0);
  float m = t.x;
  if (m < 0.012) return 0.0;
  int kind = genusOf(atan(t.z, t.y));
  vec4 B = BODY[kind];
  vec2 p = uv * 2.0 - 1.0;
  float body;
  if (kind == 2) {
    // Lace: strands between holes, the walls of a foam.
    float d = foam(p * 38.0 + 0.5 * vnoise(p * 60.0));
    body = smoothstep(0.05, 0.45, m) * (0.9 * smoothstep(0.24, 0.05, d) + 0.05);
  } else if (kind == 3) {
    // Cushions: round and apart, as large as what feeds them.
    body = cushions(p * 23.0, smoothstep(0.02, 0.9, m));
  } else if (kind == 4) {
    // Threads: many, fine, side by side, and here and there they join.
    vec2 q = p * 17.0 + 1.3 * vec2(vnoise(p * 9.0), vnoise(p * 9.0 + 30.0));
    float a = abs(vnoise(q) - 0.5), c = abs(vnoise(q * 1.6 + 20.0) - 0.5), e = abs(vnoise(q * 2.3 + 50.0) - 0.5);
    body = smoothstep(0.03, 0.4, m) * max(max(smoothstep(0.045, 0.0, a), 0.85 * smoothstep(0.06, 0.0, c)), 0.6 * smoothstep(0.075, 0.0, e));
  } else {
    // No margin is even: it advances in lobes, and the body swells and thins along its way.
    float lobes = vnoise(p * 34.0 + 1.6 * vnoise(p * 13.0)), fringe = vnoise(p * 105.0 + 9.0);
    body = pow(1.0 - exp(-B.y * max(m - B.x - 0.3 * lobes * lobes - 0.16 * fringe, 0.0)), B.z) * (0.74 + 0.5 * vnoise(p * 21.0 + 40.0));
    // Ahead of the margin spreads a thin film, frayed like a wet edge.
    body = max(body, 0.13 * smoothstep(0.03, 0.3, m * (0.45 + 1.1 * lobes)));
  }
  vec4 wave = textureLod(tOsc, uv, 0.0);
  // Coils squeeze hard, so that beads run along them.
  return body * mix(0.45, 1.0, oneKind(t)) * (1.0 + (kind == 5 ? 0.42 : 0.2) * wave.x) * (1.0 + 0.5 * wave.z);
}
/** How a strain differs from the rest of the patch, 0..1 each: speed, aggression, appetite, reach. */
vec4 build(vec2 uv) {
  float m = textureLod(tTrail, uv, 0.0).x;
  if (m < 0.02) return vec4(0.5);
  return clamp(0.5 + 0.3 * (textureLod(tTraits, uv, 0.0) / m - uMean) / uSpread, 0.0, 1.0);
}
/** Papillae, soft and round, on a jittered grid: height at a point. */
float papillae(vec2 p) {
  vec2 id = floor(p), f = p - id;
  float h = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 q = vec2(i, j), r = vec2(hash21(id + q), hash21(id + q + 31.0));
    float d = length(q + 0.15 + 0.7 * r - f);
    h = max(h, (0.55 + 0.45 * r.x) * smoothstep(0.85, 0.0, d));
  }
  return h;
}
/** Each genus has a skin of its own; hunters of any genus also grow papillae. */
float bodyRelief(vec2 uv, vec4 b) {
  vec4 t = textureLod(tTrail, uv, 0.0);
  float T = thick(uv);
  if (T < 0.01) return 0.0;
  vec2 p = uv * 2.0 - 1.0;
  int kind = genusOf(atan(t.z, t.y));
  float h = 0.0165 * T * BODY[kind].w * (0.85 + 0.4 * b.z);
  float on = smoothstep(0.08, 0.6, T);
  if (kind < 2) {
    // Raised veins, dense and branching over the net, spread like the ribs of a leaf over the fan.
    float f = kind == 0 ? 46.0 : 30.0;
    vec2 q = p * f + 1.8 * vec2(vnoise(p * 24.0), vnoise(p * 24.0 + 17.0));
    float vein = 1.0 - abs(2.0 * vnoise(q) - 1.0), twig = 1.0 - abs(2.0 * vnoise(q * 2.3 + 8.0) - 1.0);
    h += (kind == 0 ? 0.0036 : 0.0062) * on * vein * vein * vein + 0.002 * on * twig * twig * twig;
  } else if (kind == 2) h += 0.0042 * on * papillae(p * 105.0);
  else if (kind == 5) {
    h += 0.0025 * on * papillae(p * 78.0);
  } else if (kind == 6) {
    // Little pillars stand all over it.
    float pillar = papillae(p * 84.0);
    h += 0.014 * on * pillar * pillar * pillar;
  } else if (kind == 7) {
    vec2 q = p * 40.0 + 1.4 * vec2(vnoise(p * 31.0), vnoise(p * 31.0 + 9.0));
    h += 0.011 * on * (sqrt(abs(2.0 * vnoise(q) - 1.0)) - 0.35);
  }
  float hunter = smoothstep(0.6, 0.9, b.y);
  if (hunter > 0.0 && kind != 6) h += 0.005 * hunter * on * papillae(p * 62.0);
  return h;
}
float relief(vec2 uv, vec4 b) { return textureLod(tSurface, uv, 0.0).x + bodyRelief(uv, b); }
`;

const groundVertex = /* glsl */ `
${common}
${slimeGlsl}
in vec3 position;
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uCam;
out vec3 vP;
void main() {
  vP = vec3(position.x, 0.0, position.z);
  vec2 uv = position.xz * 0.5 + 0.5;
  // Papillae and wrinkles are only modelled up close; further away the shading does it.
  vP.y = distance(uCam.xz, vP.xz) < 1.1 ? relief(uv, build(uv)) : textureLod(tSurface, uv, 0.0).x + 0.018 * thick(uv);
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
uniform sampler2D tContact;
uniform vec3 uLit;

/** The bare ground at a point: colour, and how wet it is. */
vec4 substrate(vec2 at, vec2 lay, float y, float fine) {
  vec2 uv = at * 0.5 + 0.5, p = at + lay;
  vec4 s = texture(tSurface, uv);
  float wet = max(texture(tHabitat, uv).y, uDamp * (0.55 + 0.45 * smoothstep(0.4, 0.6, vnoise(p * 9.0))));
  float n1 = fbm(p * 26.0), n2 = fbm(p * 90.0 + 7.0), n3 = vnoise(p * 300.0);
  vec3 soil = mix(vec3(0.018, 0.012, 0.008), vec3(0.075, 0.047, 0.028), n1 * 0.7 + n2 * 0.5);
  float crumb = fine < 0.01 ? 0.5 : mix(0.5, vnoise(p * 420.0) * 0.6 + vnoise(p * 900.0) * 0.4, fine);
  soil *= 0.45 + 1.1 * crumb;
  soil = mix(soil, vec3(0.12, 0.085, 0.052), smoothstep(0.62, 0.72, vnoise(p * 190.0)) * 0.3 * n1);
  vec3 moss = mix(vec3(0.012, 0.028, 0.008), vec3(0.045, 0.08, 0.018), n1 * 0.6 + n2 * 0.5);
  vec3 stone = vec3(0.1);
  if (s.z > 0.01) {
    vec3 q = vec3(at.x, y, at.y);
    float a = vnoise3(q * 17.0), b = vnoise3(q * 46.0), c = vnoise3(q * 130.0), d = fine < 0.01 ? 0.5 : mix(0.5, vnoise3(q * 340.0), fine);
    stone = mix(vec3(0.055, 0.06, 0.06), vec3(0.2, 0.195, 0.18), a * 0.5 + b * 0.35 + c * 0.25);
    stone *= 0.72 + 0.55 * d;
    // Lichen in round, pale crusts.
    float crust = smoothstep(0.6, 0.68, a * 0.55 + b * 0.4 + c * 0.12);
    stone = mix(stone, mix(vec3(0.27, 0.31, 0.22), vec3(0.36, 0.27, 0.08), step(0.62, vnoise3(q * 7.0 + 9.0))) * (0.6 + 0.6 * d), crust * 0.75);
  }
  vec2 along = normalize(vec2(1.14, 0.08));
  float grain = s.w < 0.01 ? 0.0 : fbm(vec2(dot(p, along), dot(p, vec2(-along.y, along.x))) * vec2(14.0, 110.0));
  vec3 wood = mix(vec3(0.045, 0.026, 0.016), vec3(0.24, 0.15, 0.09), grain * 1.15 - 0.1);
  vec3 alb = mix(mix(soil, moss, s.y), stone, s.z * (1.0 - s.y));
  return vec4(mix(alb, wood, s.w * (1.0 - 0.75 * s.y)) * (1.0 - 0.5 * wet), wet);
}
/** Granules and bubbles at one depth inside the slime. */
vec2 inside(vec2 p) {
  float grains = smoothstep(0.52, 0.9, vnoise(p * 260.0) * 0.6 + vnoise(p * 610.0) * 0.5);
  vec2 g = p * 95.0, id = floor(g), f = fract(g) - 0.5;
  float size = 0.06 + 0.16 * hash21(id + 4.0);
  float d = length(f - 0.5 * (vec2(hash21(id), hash21(id + 9.0)) - 0.5)) / size;
  float bubble = step(0.8, hash21(id + 2.0)) * (smoothstep(1.0, 0.8, d) * (0.25 + 0.75 * smoothstep(0.5, 0.95, d)));
  return vec2(grains, bubble);
}

void main() {
  vec2 uv = vP.xz * 0.5 + 0.5;
  vec3 v = normalize(uCam - vP);
  float away = distance(uCam, vP);
  vec4 hab = texture(tHabitat, uv), tr = texture(tTrail, uv), en = texture(tEnv, uv), os = texture(tOsc, uv);
  vec4 li = texture(tLight, uv);
  float ao = hab.w * li.g;
  vec3 sun = uSunCol * li.r;
  float T = thick(uv);
  float cover = smoothstep(0.02, 0.2, T);
  float shade = exp(-texture(tContact, uv).r * (1.0 - 0.6 * cover));
  ao *= shade;
  sun *= mix(shade, 1.0, 0.25);

  vec2 e = vec2(1.0 / 800.0, 0.0);
  vec4 b = build(uv);
  float hunter = smoothstep(0.52, 0.85, b.y) * cover, slow = smoothstep(0.45, 0.15, b.x) * cover, fast = smoothstep(0.6, 0.9, b.x) * cover, full = b.z;
  float gx = textureLod(tSurface, uv + e.xy * 4.0, 0.0).x - textureLod(tSurface, uv - e.xy * 4.0, 0.0).x;
  float gy = textureLod(tSurface, uv + e.yx * 4.0, 0.0).x - textureLod(tSurface, uv - e.yx * 4.0, 0.0).x;
  // Patterns are laid along the slope, or they would smear on the steep sides of stones.
  vec3 tilt = normalize(vec3(-gx, 16.0 * e.x, -gy));
  vec2 lay = -tilt.xz * vP.y * smoothstep(0.35, 0.8, length(tilt.xz)) * 1.6;
  // Hungry slime dries into a crust, a sclerotium: dull, pale and crazed.
  float crust = tr.x > 1e-3 ? smoothstep(0.3, 0.12, tr.w / tr.x) * cover : 0.0;
  float hx = relief(uv + e.xy, b) - relief(uv - e.xy, b), hy = relief(uv + e.yx, b) - relief(uv - e.yx, b);
  vec3 n = normalize(vec3(-hx, 4.0 * e.x, -hy));

  // Looking into the slime bends the view: the ground shows through where it is thin, shifted.
  vec3 into = refract(-v, n, 1.0 / 1.38);
  float depth = 0.021 * T;
  vec2 shift = into.xz / max(-into.y, 0.35);
  vec2 below = vP.xz + shift * depth * cover;
  vec4 base = substrate(below, lay, vP.y, smoothstep(2.3, 1.2, away));
  vec3 alb = base.rgb;
  float wet = base.a;
  float film = smoothstep(0.32, 0.95, en.x);
  float dots = smoothstep(0.5, 0.75, vnoise(vP.xz * 210.0) * 0.6 + en.x * 0.35);
  alb = mix(alb, vec3(0.42, 0.39, 0.28), film * (0.16 + 0.42 * dots) * (1.0 - cover));
  float glaze = smoothstep(0.1, 0.8, en.y) * (1.0 - cover);
  alb *= 1.0 - 0.3 * glaze;

  vec3 hue;
  float pure = 0.35 + 0.65 * oneKind(tr);
  hue = mix(vec3(0.09, 0.045, 0.03), strainColor(float(genusOf(atan(tr.z, tr.y))) * TAU / 8.0), pure);
  // Never one flat colour: pigment gathers in some places and thins out in others.
  float pigment = vnoise(vP.xz * 17.0 + 3.0) * 0.6 + vnoise(vP.xz * 52.0) * 0.4;
  hue = mix(hue * vec3(0.66, 0.56, 0.5), mix(hue, vec3(0.8, 0.72, 0.55), 0.16), smoothstep(0.2, 0.75, pigment));
  float energy = tr.x > 1e-3 ? clamp(tr.w / tr.x, 0.0, 1.5) : 0.5;
  hue = mix(mix(vec3(dot(hue, vec3(0.33))), hue, 0.62) * 0.8, hue, smoothstep(0.12, 0.6, energy));

  // Ground, with the coloured shade that a neighbouring vein lets through.
  float micro = 0.0035 * (1.0 - cover) * smoothstep(2.0, 0.8, away) * (1.0 - 0.75 * wet);
  vec3 q0 = vP * 150.0;
  vec2 rise = vec2(hx, hy) / (4.0 * e.x) * 0.3;
  #define ROUGH(p) (vnoise3(p) * 0.65 + vnoise3((p) * 2.7) * 0.35)
  vec3 gn = n;
  if (micro > 1e-4) {
    float b0 = ROUGH(q0);
    gn = normalize(n + vec3(b0 - ROUGH(q0 + vec3(0.3, rise.x, 0.0)), 0.0, b0 - ROUGH(q0 + vec3(0.0, rise.y, 0.3))) * micro * 500.0);
  }
  float tinted = thick(uv + uSunDir.xz / max(uSunDir.y, 0.25) * 0.006) * (1.0 - cover);
  vec3 lit = sun * mix(vec3(1.0), 0.25 + 0.6 * hue, tinted * 0.8);
  float close = smoothstep(2.4, 0.7, away);
  vec3 dry = alb * (lit * max(dot(gn, uSunDir), 0.0) + ambient(gn) * ao + warmth(vP, gn, 0.2));
  float rough = mix(0.75, 0.36, max(wet, glaze * 0.7));
  float sheen = max(wet, glaze * 0.8);
  dry += sun * ggx(gn, v, uSunDir, rough) * mix(0.25, 1.0, sheen);
  if (sheen > 0.02) dry += surroundings(reflect(-v, gn)) * (0.03 + 0.6 * pow(1.0 - max(dot(gn, v), 0.0), 5.0)) * sheen * ao;

  vec3 col = dry;
  if (cover > 0.001) {
    // Light that passes is stained by what it passes; light that scatters comes back in the colour of the strain.
    float path = T * (1.0 + 0.7 * length(shift));
    vec3 through = exp(-(1.0 - min(hue, vec3(0.97))) * 2.5 * path);
    float milk = mix(mix(0.72, 0.97, full), 1.0, crust) * (1.0 - exp(-mix(0.75, 2.1, full) * path * path * path));
    vec2 w = vec2(1.0 / 300.0, 0.0);
    vec2 slope = vec2(texture(tTrail, uv + w.xy).x - texture(tTrail, uv - w.xy).x, texture(tTrail, uv + w.yx).x - texture(tTrail, uv - w.yx).x);
    vec2 run = vec2(-slope.y, slope.x) / (length(slope) + 0.4) * os.x * 0.016;
    vec2 at = vP.xz + lay;
    vec2 i1 = close < 0.05 ? vec2(0.0) : inside(at + run + shift * depth * 0.25), i2 = close < 0.05 ? vec2(0.0) : inside(at * 0.83 + 5.0 + run * 0.6 + shift * depth * 0.75);
    vec3 deep = pow(hue, vec3(1.45));
    vec3 body = mix(hue, deep, 0.35 + 0.4 * T);
    // Hunters darken towards the papillae; the fast show the threads they run along.
    float tip = hunter > 0.0 ? papillae(vP.xz * 62.0) : 0.0;
    if (crust > 0.01) {
      vec2 cp = at * 85.0, ci = floor(cp);
      float d1 = 9.0, d2 = 9.0;
      for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
        vec2 c = ci + vec2(i, j);
        float d = length(c + 0.15 + 0.7 * vec2(hash21(c), hash21(c + 17.0)) - cp);
        if (d < d1) { d2 = d1; d1 = d; } else d2 = min(d2, d);
      }
      float crack = smoothstep(0.14, 0.02, d2 - d1);
      body = mix(body, mix(hue * 0.55 + 0.07, hue * 0.12, crack), crust * 0.85);
    }
    body = mix(body, deep * deep * 0.5 + 0.01, hunter * (0.25 + 0.6 * smoothstep(0.25, 0.7, tip)));
    vec2 flow = normalize(vec2(-slope.y, slope.x) + 1e-5);
    float thread = vnoise(vec2(dot(at, vec2(-flow.y, flow.x)) * 420.0, dot(at, flow) * 16.0));
    body *= 1.0 + fast * close * (thread - 0.5) * 1.1 * smoothstep(0.02, 0.3, length(slope));
    body = mix(body, hue * 1.35 + 0.05, close * (0.55 * i1.x + 0.3 * i2.x) * T);
    float wrap = clamp((dot(n, uSunDir) + 0.6) / 1.6, 0.0, 1.0);
    // On the far side of a vein the light that went in comes out.
    float exits = pow(clamp(0.5 - 0.5 * dot(normalize(n.xz + 1e-5), normalize(uSunDir.xz)), 0.0, 1.0), 2.0) * (1.0 - n.y) * 2.2;
    vec3 scatter = body * (sun * (wrap * 0.8 + exits) + ambient(n) * mix(ao, 1.0, 0.4) * 1.2 + warmth(vP, n, 0.7) * 0.7);
    scatter += hue * uNight * (0.04 + 0.07 * T * (0.5 + 0.5 * os.x));
    // The floor under it is lit by the glow inside.
    vec3 floorLit = alb * (sun * 0.9 + ambient(n) * ao + scatter * 0.6) * 2.2 + scatter * 0.16;
    vec3 gel = floorLit * through + scatter * milk;
    gel += (hue * 0.5 + 0.3) * (i1.y + 0.5 * i2.y) * close * T * (sun * 0.22 + uSkyCol * 0.3);
    float f = 0.055 + 0.945 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
    gel = mix(gel, surroundings(reflect(-v, n)), f * mix(ao, 1.0, 0.3) * (1.0 - 0.6 * slow) * (1.0 - 0.8 * crust));
    gel += (1.0 - 0.65 * slow) * (1.0 - 0.85 * crust) * sun * (0.6 * ggx(n, v, uSunDir, 0.17) + 0.5 * ggx(n, v, uSunDir, 0.36));
    col = mix(dry, gel, cover);
  }
  col += hue * cover * os.z * 0.06;
  // The kinds that are being talked about glow at their rims.
  int mine = genusOf(atan(tr.z, tr.y));
  if (uLit.z > 0.0 && (mine == int(uLit.x) || mine == int(uLit.y))) col += (hue + 0.06) * cover * uLit.z * (0.12 + 0.9 * pow(1.0 - max(dot(n, v), 0.0), 2.0));
  // Where strangers meet both sides die back, and the front froths: bubbles swell, crowd and burst.
  float clash = smoothstep(0.02, 0.12, T) * (1.0 - oneKind(tr)) * smoothstep(1.9, 0.9, away) * smoothstep(0.35, 0.65, tilt.y);
  if (clash > 0.01) {
    for (int layer = 0; layer < 2; layer++) {
      vec2 cp = vP.xz * (layer == 0 ? 95.0 : 190.0) + float(layer) * 7.3, ci = floor(cp);
      for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
        vec2 c = ci + vec2(i, j);
        float own = hash21(c + 5.0), beat = uTime * (0.05 + 0.08 * own) + own * 9.0, age = fract(beat);
        // Each burst, the next bubble comes up somewhere else.
        vec2 seat = 0.2 + 0.6 * vec2(hash21(c + floor(beat)), hash21(c + 41.0 + floor(beat)));
        float size = (0.16 + 0.42 * own) * sqrt(age) * clash * smoothstep(1.0, 0.96, age);
        vec2 d = (cp - c - seat) / max(size, 1e-3);
        float r = dot(d, d);
        if (r > 1.0 || size < 0.05) continue;
        vec3 bn = normalize(vec3(d.x, sqrt(1.0 - r) + 0.15, d.y));
        float skin = pow(r, 2.5);
        vec3 foam = mix(col * 1.15, (hue * 0.35 + vec3(0.62, 0.56, 0.42)) * (sun * 0.75 + ambient(bn) * ao), 0.18 + 0.6 * skin);
        foam += sun * ggx(bn, v, uSunDir, 0.16) * 1.4 + surroundings(reflect(-v, bn)) * (0.05 + 0.4 * skin);
        col = mix(col, foam, smoothstep(1.0, 0.85, r));
      }
    }
  }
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
uniform vec4 uTile; // mirror and offset
out vec3 vP, vN;
out vec4 vC;
flat out float vTag;
void main() {
  vec2 uv = iA.xy * 0.5 + 0.5;
  float T = thick(uv);
  vec4 tr = textureLod(tTrail, uv, 0.0);
  float h = iA.z * (1.0 - 1.25 * smoothstep(0.02, 0.5, T));
  float c = cos(iA.w), s = sin(iA.w);
  float y = position.y;
  float bend = iB.y * y * y + (0.05 * sin(uTime * 0.7 + iA.x * 9.0 + iA.y * 7.0) + 0.5 * textureLod(tOsc, uv, 0.0).z) * y;
  vec2 side = vec2(position.x, position.z) * iA.z * 0.095 + vec2(bend * h, 0.0);
  vP = vec3(iA.x + c * side.x - s * side.y, textureLod(tSurface, uv, 0.0).x - 0.002 + h * y, iA.y + s * side.x + c * side.y);
  if (h < 0.001) vP.y -= 0.03;
  vP.xz = vP.xz * uTile.xy + uTile.zw;
  vec2 nn = vec2(position.x * 0.5, 0.45);
  vN = normalize(vec3(c * nn.x - s * nn.y, 0.9, s * nn.x + c * nn.y) * vec3(uTile.x, 1.0, uTile.y));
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
  vec3 moss = mix(vec3(0.02, 0.045, 0.012), vec3(0.105, 0.14, 0.026), vC.x);
  moss = mix(moss, vec3(0.2, 0.19, 0.05), smoothstep(0.6, 1.0, vC.y) * 0.4 * vC.x);
  moss *= 0.16 + 1.15 * vC.y;
  vec3 alb = mix(moss, strainColor(vTag), vC.z * 0.9);
  vec4 li = texture(tLight, vP.xz * 0.5 + 0.5);
  vec3 v = normalize(uCam - vP);
  float back = pow(max(dot(-v, uSunDir), 0.0), 3.0) * 0.7 * vC.y;
  float wrap = clamp((dot(n, uSunDir) + 0.35) / 1.35, 0.0, 1.0);
  vec3 col = alb * (uSunCol * li.r * (wrap + back) + ambient(n) * vC.w * li.g + warmth(vP, n, 0.6));
  o = vec4(col, 1.0);
}
`;

/** Loose things on the ground. They ride up when slime flows under them. */
const looseVertex = /* glsl */ `
${common}
${slimeGlsl}
in vec3 position, normal;
in vec4 iA; // x, z, size, turn
in vec4 iB; // tilt, sink, tone, squash
uniform mat4 viewMatrix, projectionMatrix;
uniform int uKind;
out vec3 vP, vN, vL;
out float vTone;
void main() {
  vec2 uv = iA.xy * 0.5 + 0.5;
  float c = cos(iA.w), s = sin(iA.w), ct = cos(iB.x), st = sin(iB.x);
  vec3 p = position * vec3(1.0, iB.w, 1.0), n = normal / vec3(1.0, iB.w, 1.0);
  p = vec3(ct * p.x - st * p.y, st * p.x + ct * p.y, p.z);
  n = vec3(ct * n.x - st * n.y, st * n.x + ct * n.y, n.z);
  // Lie along the slope.
  float e = 0.006;
  vec2 g = vec2(textureLod(tSurface, uv + vec2(e, 0.0), 0.0).x - textureLod(tSurface, uv - vec2(e, 0.0), 0.0).x,
                textureLod(tSurface, uv + vec2(0.0, e), 0.0).x - textureLod(tSurface, uv - vec2(0.0, e), 0.0).x) / (4.0 * e);
  vec3 w = vec3(c * p.x - s * p.z, p.y, s * p.x + c * p.z) * iA.z;
  w.y += dot(clamp(g, -1.2, 1.2), w.xz);
  // Slime swallows what is small.
  float drowned = uKind == 0 || uKind == 3 ? 0.0 : smoothstep(0.02, 0.2, thick(uv)) * smoothstep(0.012, 0.007, iA.z);
  w *= 1.0 - drowned;
  w.y -= 0.03 * drowned;
  vP = vec3(iA.x, textureLod(tSurface, uv, 0.0).x + 0.019 * thick(uv) - iB.y, iA.y) + w;
  vN = normalize(vec3(c * n.x - s * n.z, n.y, s * n.x + c * n.z) + vec3(-g.x, 0.0, -g.y) * n.y);
  vL = position;
  vTone = iB.z;
  gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
}
`;
const looseFragment = /* glsl */ `
${common}
${lighting}
in vec3 vP, vN, vL;
in float vTone;
out vec4 o;
uniform int uKind; // 0 leaf, 1 pebble, 2 dew, 3 twig, 4 moss capsule
void main() {
  vec3 v = normalize(uCam - vP), n = normalize(vN);
  vec4 li = texture(tLight, vP.xz * 0.5 + 0.5);
  if (uKind == 2) {
    // A drop is a lens: the world upside down, a bright spot, and the light it gathers opposite.
    if (dot(n, v) < 0.0) discard;
    float nv = dot(n, v);
    vec3 r = refract(-v, n, 0.75);
    vec3 c = surroundings(vec3(-r.x, abs(r.y) * 0.6 + 0.1, -r.z)) * 0.32 + vec3(0.02, 0.035, 0.012);
    c = mix(c, surroundings(reflect(-v, n)), 0.05 + 0.9 * pow(1.0 - nv, 4.0));
    c += uSunCol * li.r * (ggx(n, v, uSunDir, 0.08) * 1.5 + 0.35 * pow(max(dot(-n, uSunDir), 0.0), 3.0));
    o = vec4(c * (0.35 + 0.65 * smoothstep(0.2, 1.2, uSunCol.g)), 1.0);
    return;
  }
  if (dot(n, v) < 0.0) n = -n;
  float gloss = 0.35;
  vec3 alb;
  float through = 0.0;
  if (uKind == 0) {
    float rib = smoothstep(0.035, 0.0, abs(vL.z)) + 0.6 * smoothstep(0.12, 0.0, abs(fract((vL.x - abs(vL.z) * 0.8) * 5.0) - 0.5) - 0.38);
    alb = mix(vec3(0.11, 0.035, 0.014), vec3(0.3, 0.13, 0.035), vTone);
    alb = mix(alb, vec3(0.1, 0.05, 0.025), smoothstep(0.45, 0.7, fbm(vL.xz * 5.0 + vTone * 40.0)) * 0.8);
    alb *= 1.0 - 0.35 * clamp(rib, 0.0, 1.0);
    through = 0.7 * pow(max(dot(-v, uSunDir), 0.0), 2.0) + 0.15;
  } else if (uKind == 1) {
    alb = mix(vec3(0.07, 0.065, 0.06), vec3(0.3, 0.27, 0.22), vTone) * (0.7 + 0.6 * vnoise(vL.xz * 5.0 + vTone * 90.0));
  } else if (uKind == 4) {
    alb = mix(vec3(0.22, 0.05, 0.02), mix(vec3(0.2, 0.22, 0.05), vec3(0.3, 0.13, 0.04), vTone), smoothstep(0.7, 0.8, vL.y));
    through = 0.5;
  } else {
    alb = mix(vec3(0.05, 0.03, 0.02), vec3(0.16, 0.1, 0.06), vnoise(vec2(vL.x * 3.0, atan(vL.y, vL.z) * 3.0) + vTone * 50.0));
    gloss = 0.15;
  }
  float wrap = clamp((dot(n, uSunDir) + 0.15) / 1.15, 0.0, 1.0);
  vec3 col = alb * (uSunCol * li.r * (wrap + through) + ambient(n) * 0.9 * li.g + warmth(vP, n, 0.3));
  col += (uSunCol * li.r * ggx(n, v, uSunDir, 0.4) + surroundings(reflect(-v, n)) * (0.025 + 0.25 * pow(1.0 - max(dot(n, v), 0.0), 4.0))) * gloss;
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

/** Rings of raindrops: slope of the surface at a point. */
const ringGlsl = /* glsl */ `
vec2 rings(vec2 p, float time, float amount) {
  vec2 sum = vec2(0.0);
  for (int k = 0; k < 3; k++) {
    vec2 g = p * (13.0 + 5.0 * float(k)) + float(k) * 3.7, id = floor(g);
    float t = time * 1.1 + hash21(id + float(k) * 11.0) * 7.0, turn = floor(t);
    t -= turn;
    if (hash21(id + turn * 1.7) > amount) continue;
    vec2 d = g - id - 0.3 - 0.4 * vec2(hash21(id + turn), hash21(id - turn));
    float l = length(d), x = (l - t * 0.5) * 26.0;
    sum += d / max(l, 1e-3) * sin(x * 1.1) * exp(-x * x * 0.35) * (1.0 - t) * smoothstep(0.5, 0.3, l);
  }
  return sum;
}
`;

const waterFragment = /* glsl */ `
${common}
${lighting}
${ringGlsl}
uniform sampler2D tSurface;
uniform float uTime, uRain;
in vec3 vP, vN;
out vec4 o;
void main() {
  float depth = vP.y - texture(tSurface, vP.xz * 0.5 + 0.5).x;
  if (depth < 0.0) discard;
  vec2 q = vP.xz * 22.0;
  float t = uTime * 0.22;
  vec2 g = vec2(vnoise(q + t) - vnoise(q + vec2(0.3, 0.0) + t), vnoise(q - t * 0.8) - vnoise(q + vec2(0.0, 0.3) - t * 0.8));
  g = g * 0.1 + rings(vP.xz, uTime, uRain) * 0.13;
  vec3 n = normalize(vec3(g.x, 1.0, g.y)), v = normalize(uCam - vP);
  float f = 0.03 + 0.97 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
  float li = texture(tLight, vP.xz * 0.5 + 0.5).r;
  vec3 deep = mix(vec3(0.05, 0.036, 0.014), vec3(0.008, 0.018, 0.012), clamp(depth * 16.0, 0.0, 1.0)) * (uSunCol * li + uSkyCol * 1.4);
  float a = clamp(1.0 - exp(-depth * 26.0), 0.0, 0.93);
  // Stems and fern leaves around the bank stand dark in the mirror.
  vec3 r = reflect(-v, n);
  float az = atan(r.z, r.x);
  float stems = smoothstep(0.52, 0.6, vnoise(vec2(az * 9.0, r.y * 1.3)) * 0.7 + vnoise(vec2(az * 31.0 + r.y * 4.0, r.y * 5.0)) * 0.4);
  vec3 mirror = surroundings(r) * mix(1.0, 0.25, stems * smoothstep(0.95, 0.45, r.y));
  mirror *= 0.22 + 0.78 * smoothstep(0.46, 0.62, fbm(r.xz / (0.35 + max(r.y, 0.0)) * 8.0 + 11.0));
  vec3 col = deep * a + mirror * (f * 1.1 + 0.05) + uSunCol * li * ggx(n, v, uSunDir, 0.09);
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
  col += (uSunCol * sun * ggx(n, v, uSunDir, 0.22) + surroundings(reflect(-v, n)) * (0.05 + 0.5 * pow(1.0 - nv, 4.0))) * uGloss * vK.x;
  col += alb * uFuzz * 0.35 * pow(1.0 - nv, 2.0) * uSkyCol;
  col += alb * uNight * 0.05;
  o = vec4(col, 1.0);
}
`;

const plantFragment = /* glsl */ `
${common}
${lighting}
in vec3 vP, vN;
out vec4 o;
uniform vec3 uTint, uTint2;
uniform float uLeaf, uGlow, uNight;
void main() {
  // A leaf right before the lens would hide everything.
  if (uLeaf > 0.9 && hash21(gl_FragCoord.xy) > smoothstep(0.3, 0.55, distance(uCam, vP))) discard;
  vec3 v = normalize(uCam - vP), n = normalize(vN);
  if (dot(n, v) < 0.0) n = -n;
  vec3 alb = mix(uTint, uTint2, vnoise(vP.xz * 40.0));
  float gill = 1.0;
  if (uGlow > 0.9) {
    // A bonnet: dark in the middle, with the gills showing through as lines towards the rim.
    float rim = smoothstep(0.93, 0.45, n.y), ray = 0.5 + 0.5 * cos(atan(n.z, n.x) * 26.0);
    gill = 1.0 - 0.42 * ray * rim * smoothstep(0.75, 0.25, distance(uCam, vP));
    alb = mix(alb * vec3(0.5, 0.38, 0.3), alb * 1.12, smoothstep(0.995, 0.8, n.y)) * mix(vec3(1.0), vec3(gill, gill * gill, gill * gill), 0.9);
  }
  float li = mix(texture(tLight, vP.xz * 0.5 + 0.5).r, 1.0, 0.35);
  float through = (0.22 + 0.9 * pow(max(dot(-v, uSunDir), 0.0), 2.0)) * uLeaf;
  float wrap = clamp((dot(n, uSunDir) + 0.3) / 1.3, 0.0, 1.0);
  o = vec4(alb * (uSunCol * li * (wrap + through) + ambient(n) * 0.8 + warmth(vP, n, 0.5)) + 0.05 * uSkyCol * pow(1.0 - max(dot(n, v), 0.0), 4.0) + uGlow * uNight * gill * gill * vec3(0.1, 0.42, 0.2) * (0.5 + 0.5 * pow(max(dot(n, v), 0.0), 2.0)), 1.0);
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
export const FERNS = [[-0.68, -0.36, 0.34, 9], [0.58, -0.6, 0.26, 7], [0.88, 0.22, 0.16, 6], [-0.92, 0.62, 0.2, 7]] as const;
const MUSHROOMS = [[-0.25, -0.47, 0.05], [-0.2, -0.5, 0.036], [-0.29, -0.44, 0.03], [0.3, -0.42, 0.04], [0.34, -0.45, 0.026], [-0.8, 0.12, 0.034], [0.14, 0.17, 0.022], [0.165, 0.185, 0.015], [-0.05, 0.62, 0.028]] as const;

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

/** A fern leaf: an arching stem, leaflets on both sides, and lobes on every leaflet. */
const frond = (length: number, lift: number, turn: number, seed: number): THREE.BufferGeometry => {
  const v: number[] = [];
  const nrm: number[] = [];
  const forward = new THREE.Vector3(Math.cos(turn), 0, Math.sin(turn));
  const across = new THREE.Vector3(-Math.sin(turn), 0, Math.cos(turn));
  const spine = (t: number): THREE.Vector3 =>
    forward.clone().multiplyScalar(length * (0.92 * t - 0.12 * t * t)).addScaledVector(across, length * 0.07 * Math.sin(t * 2.2 + seed) * t).setY(lift * (t * 2.3 - t * t * 1.6));
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, n: THREE.Vector3): void => {
    for (const p of [a, b, c]) {
      v.push(p.x, p.y, p.z);
      nrm.push(n.x, n.y, n.z);
    }
  };
  const up = (t: number): THREE.Vector3 => spine(t + 0.01).sub(spine(t - 0.01)).cross(across).multiplyScalar(-1).normalize();
  // Stem
  for (let k = 0; k < 16; k++) {
    const [a, b] = [spine(k / 16), spine((k + 1) / 16)];
    const w = length * 0.011 * (1 - k / 18);
    const n = up(k / 16 + 0.02);
    const [l, r] = [across.clone().multiplyScalar(w), across.clone().multiplyScalar(-w)];
    tri(a.clone().add(l), a.clone().add(r), b.clone().add(r), n);
    tri(a.clone().add(l), b.clone().add(r), b.clone().add(l), n);
  }
  const pinnae = 25;
  for (let k = 3; k < pinnae; k++) {
    const t = k / pinnae;
    const root = spine(t);
    const n = up(t);
    const along = spine(t + 0.02).sub(root).normalize();
    const long = length * 0.34 * Math.sin(Math.PI * Math.min(1, t * 0.88 + 0.1)) ** 0.85 * (0.93 + 0.14 * Math.sin(k * 7.3 + seed));
    for (const side of [-1, 1]) {
      const out = across.clone().multiplyScalar(side).addScaledVector(along, 0.42 + 0.35 * t).normalize();
      const at = (u: number): THREE.Vector3 => root.clone().addScaledVector(out, long * u).add(new THREE.Vector3(0, -long * (0.14 + 0.1 * Math.sin(seed + k)) * u * u, 0));
      const lobes = 8;
      for (let m = 0; m < lobes; m++) {
        const u = m / lobes;
        const wide = (length / pinnae) * 0.72 * (1 - u * 0.92) ** 0.7;
        const [a, b] = [at(u), at(u + 1.05 / lobes)];
        for (const edge of [-1, 1]) {
          const tip = at(u + 0.95 / lobes).addScaledVector(along, edge * wide).addScaledVector(n, -wide * 0.22);
          const tilt = n.clone().addScaledVector(along, edge * 0.45).addScaledVector(out, 0.15).normalize();
          const heel = at(u + 0.3 / lobes).addScaledVector(along, edge * wide * 0.86).addScaledVector(n, -wide * 0.16);
          tri(a, b, tip, tilt);
          tri(a, tip, heel, tilt);
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(v), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nrm), 3));
  return g;
};

type Uniforms = Record<string, THREE.IUniform>;

export class World {
  readonly scene = new THREE.Scene();
  readonly shared: Uniforms;
  private readonly bodies: { mesh: THREE.Mesh; a: THREE.InstancedBufferAttribute; b: THREE.InstancedBufferAttribute; c: THREE.InstancedBufferAttribute }[] = [];
  private readonly dust: THREE.Points;
  private readonly rain: THREE.Mesh;
  private readonly shafts: THREE.Mesh;

  constructor(private readonly sim: Sim, private readonly terrain: Terrain, sunDir: THREE.Vector3, detail: number) {
    const u = (value: unknown): THREE.IUniform => ({ value });
    this.shared = {
      uSunDir: u(sunDir), uSunCol: u(new THREE.Color()), uSkyCol: u(new THREE.Color()), uGroundCol: u(new THREE.Color()),
      uFog: u(new THREE.Color()), uTop: u(new THREE.Color()), uNight: u(0),
      tLight: u(sim.lightMap), tContact: u(null), tTrail: u(null), tTraits: u(null), uMean: u(new THREE.Vector4()), uSpread: u(new THREE.Vector4(1, 1, 1, 1)), tEnv: u(null), tOsc: u(null),
      tSurface: u(terrain.surfaceTexture), tHabitat: u(terrain.habitatTexture),
      uWarm: u(sim.warm), uWarmPos: u(new THREE.Vector3()), uCam: u(new THREE.Vector3()), uBubble: u(sim.bubble), uLit: u(new THREE.Vector3(-1, -1, 0)), uTime: u(0), uScale: u(1000), uDamp: u(0), uRain: u(0),
    };
    const add = (geometry: THREE.BufferGeometry, vertexShader: string, fragmentShader: string, own: Uniforms = {}, more: Partial<THREE.ShaderMaterialParameters> = {}): THREE.Mesh => {
      const material = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader, fragmentShader, uniforms: { ...this.shared, ...own }, ...more });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      return mesh;
    };

    add(new THREE.SphereGeometry(30, 32, 20), plainVertex, skyFragment, {}, { side: THREE.BackSide, depthWrite: false }).renderOrder = -2;
    const fine = Math.round(420 * detail);
    add(new THREE.PlaneGeometry(2, 2, fine, fine).rotateX(-Math.PI / 2), groundVertex, groundFragment);
    // Around it, its mirror images, coarser.
    const coarse = Math.round(110 * detail);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      if (i !== 0 || j !== 0) add(new THREE.PlaneGeometry(2, 2, coarse, coarse).rotateX(-Math.PI / 2).translate(2 * i, 0, 2 * j), groundVertex, groundFragment).frustumCulled = true;
    }
    this.moss(Math.round(230000 * detail), add);
    this.plants(add);
    this.litter(add, detail);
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
    add(new THREE.PlaneGeometry(6, 6).rotateX(-Math.PI / 2).translate(0, WATER, 0), plainVertex, waterFragment, {}, {
      transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });

    {
      const g = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1, 1) as unknown as THREE.InstancedBufferGeometry);
      g.setAttribute('iA', new THREE.InstancedBufferAttribute(Float32Array.from({ length: 700 * 4 }, () => Math.random()), 4));
      g.instanceCount = 700;
      this.rain = add(g, /* glsl */ `
        precision highp float;
        in vec3 position;
        in vec4 iA;
        uniform mat4 viewMatrix, projectionMatrix;
        uniform vec3 uCam;
        uniform float uTime, uRain;
        out vec2 vQ;
        out float vA;
        void main() {
          float fall = fract(iA.z - uTime * (1.5 + 0.5 * iA.w));
          vec3 base = vec3((iA.x * 2.0 - 1.0) * 1.5, fall * 1.3 - 0.1, (iA.y * 2.0 - 1.0) * 1.5);
          vec3 side = normalize(cross(vec3(0.04, 1.0, 0.0), uCam - base));
          vQ = position.xy;
          vA = step(iA.w, uRain) * smoothstep(0.35, 0.7, distance(uCam, base));
          gl_Position = projectionMatrix * viewMatrix * vec4(base + side * position.x * 0.0022 + vec3(0.04, 1.0, 0.0) * position.y * 0.075, 1.0);
        }`, 'precision highp float; in vec2 vQ; in float vA; out vec4 o; uniform vec3 uSkyCol; void main() { float a = vA * smoothstep(0.5, 0.0, abs(vQ.x)) * smoothstep(0.5, 0.2, abs(vQ.y)) * 0.3; o = vec4(uSkyCol * a * 1.6, a * 0.3); }', {}, {
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      });
      this.rain.renderOrder = 4;
    }
    {
      // Shafts of light through the leaves, as soft sheets that lean with the sun.
      const g = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1, 1, 1, 8) as unknown as THREE.InstancedBufferGeometry);
      const at: number[] = [];
      for (let k = 0; k < 16; k++) at.push(-1.5 + 3 * ((k * 0.618) % 1), -1.5 + 3 * ((k * 0.755) % 1), 0.08 + 0.2 * ((k * 0.37) % 1), k * 1.7);
      g.setAttribute('iA', new THREE.InstancedBufferAttribute(new Float32Array(at), 4));
      g.instanceCount = 16;
      this.shafts = add(g, /* glsl */ `
        ${common}
        in vec3 position;
        in vec4 iA;
        uniform mat4 viewMatrix, projectionMatrix;
        uniform vec3 uCam, uSunDir;
        uniform float uTime;
        out vec2 vQ;
        out float vA;
        void main() {
          vec3 foot = vec3(iA.x + 0.05 * sin(uTime * 0.05 + iA.w), -0.05, iA.y);
          vec3 lean = normalize(uSunDir + vec3(0.0, 0.25, 0.0));
          vec3 p = foot + lean * (position.y + 0.5) * 1.9;
          vec3 side = normalize(cross(lean, uCam - p));
          vQ = vec2(position.x * 2.0, position.y + 0.5);
          vA = (0.55 + 0.45 * sin(uTime * 0.13 + iA.w * 3.0)) * smoothstep(1.2, 2.4, distance(uCam, p));
          gl_Position = projectionMatrix * viewMatrix * vec4(p + side * position.x * iA.z * (1.0 + 0.6 * vQ.y), 1.0);
        }`, `${common}
        in vec2 vQ; in float vA; out vec4 o; uniform vec3 uSunCol; uniform float uNight, uRain, uTime;
        void main() {
          float a = vA * exp(-vQ.x * vQ.x * 3.5) * smoothstep(1.0, 0.75, abs(vQ.x)) * smoothstep(0.0, 0.25, vQ.y) * smoothstep(1.0, 0.45, vQ.y);
          a *= 0.7 + 0.3 * vnoise(vec2(vQ.x * 3.0, vQ.y * 2.0 - uTime * 0.03));
          o = vec4(uSunCol * a * 0.035 * (1.0 - 0.8 * uNight) * (1.0 - uRain), 0.0);
        }`, {}, { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor });
      this.shafts.renderOrder = 6;
    }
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

  }

  private moss(count: number, add: (g: THREE.BufferGeometry, v: string, f: string, own?: Uniforms, more?: Partial<THREE.ShaderMaterialParameters>) => THREE.Mesh): void {
    const g = new THREE.InstancedBufferGeometry();
    // Three triangles a blade, folded along the middle by its normals.
    const v = [-1.5, 0, 0, 1.5, 0, 0, 1.25, 0.5, 0, -1.25, 0.5, 0, 0, 1, 0];
    g.setIndex([0, 1, 2, 0, 2, 3, 3, 2, 4]);
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(v), 3));
    const a: number[] = [];
    const b: number[] = [];
    for (let k = 0; a.length < count * 4 && k < count * 8; k++) {
      const x = Math.random() * 2 - 1;
      const z = Math.random() * 2 - 1;
      const m = this.terrain.moss(x, z);
      if (Math.random() > m * m * 1.1) continue;
      const clump = 0.5 + 0.5 * Math.sin(x * 31 + Math.sin(z * 27) * 2) * Math.sin(z * 34 + 1);
      a.push(x, z, (0.011 + 0.021 * Math.random()) * (0.55 + 0.75 * clump) * (0.4 + 0.6 * m), Math.random() * TAU);
      b.push(Math.min(1, 0.55 * clump + 0.45 * Math.random()), 0.2 + 1.0 * Math.random());
    }
    // In squares, so that what is out of view costs nothing.
    const cells = 5;
    const chunks = Array.from({ length: cells * cells }, () => ({ a: [] as number[], b: [] as number[] }));
    const cell = (t: number): number => Math.min(cells - 1, Math.floor(((t + 1) / 2) * cells));
    for (let k = 0; k < a.length / 4; k++) {
      const chunk = chunks[cell(a[k * 4 + 1]!) * cells + cell(a[k * 4]!)]!;
      chunk.a.push(...a.slice(k * 4, k * 4 + 4));
      chunk.b.push(...b.slice(k * 2, k * 2 + 2));
    }
    chunks.forEach((chunk, c) => {
      if (chunk.a.length === 0) return;
      const x = ((c % cells) + 0.5) * (2 / cells) - 1;
      const z = (Math.floor(c / cells) + 0.5) * (2 / cells) - 1;
      const full = new THREE.InstancedBufferGeometry().copy(g);
      full.setAttribute('iA', new THREE.InstancedBufferAttribute(new Float32Array(chunk.a), 4));
      full.setAttribute('iB', new THREE.InstancedBufferAttribute(new Float32Array(chunk.b), 2));
      full.instanceCount = chunk.a.length / 4;
      full.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.05, 0), 1.6 / cells + 0.06);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        const here = i === 0 && j === 0;
        const [mx, mz] = [i === 0 ? x : 2 * i - x, j === 0 ? z : 2 * j - z];
        if (Math.max(Math.abs(mx), Math.abs(mz)) > 2.2) continue;
        const tile = here ? full : full.clone();
        tile.boundingSphere = full.boundingSphere;
        if (!here) tile.instanceCount = Math.round(full.instanceCount * 0.22);
        const mesh = add(tile, bladeVertex, bladeFragment, { uTile: { value: new THREE.Vector4(i === 0 ? 1 : -1, j === 0 ? 1 : -1, 2 * i, 2 * j) } }, { side: THREE.DoubleSide });
        mesh.position.set(mx, 0, mz);
        mesh.frustumCulled = true;
        // Before the ground, whose costly shader then skips what moss hides.
        mesh.renderOrder = -1;
      }
    });
  }

  private litter(add: (g: THREE.BufferGeometry, v: string, f: string, own?: Uniforms, more?: Partial<THREE.ShaderMaterialParameters>) => THREE.Mesh, detail: number): void {
    const scatter = (shape: THREE.BufferGeometry, kind: number, count: number, place: (x: number, z: number) => [size: number, tilt: number, sink: number, squash: number] | null): void => {
      const a: number[] = [];
      const b: number[] = [];
      for (let k = 0; a.length < count * 4 && k < count * 60; k++) {
        const x = Math.random() * 1.98 - 0.99;
        const z = Math.random() * 1.98 - 0.99;
        const p = place(x, z);
        if (p === null) continue;
        a.push(x, z, p[0], Math.random() * TAU);
        b.push(p[1], p[2], Math.random(), p[3]);
        // Pebbles sit in their shade, leaves and twigs hover a little over theirs.
        if (kind === 1) blots.push(x, z, p[0] * 1.75, 1.3);
        if (kind === 0) blots.push(x, z, p[0] * 1.9, 0.9);
        if (kind === 3) for (const s of [-0.7, -0.25, 0.25, 0.7]) blots.push(x + Math.cos(a.at(-1)!) * s * p[0], z + Math.sin(a.at(-1)!) * s * p[0], 0.012, 0.7);
      }
      const g = new THREE.InstancedBufferGeometry().copy(shape as THREE.InstancedBufferGeometry);
      g.setAttribute('iA', new THREE.InstancedBufferAttribute(new Float32Array(a), 4));
      g.setAttribute('iB', new THREE.InstancedBufferAttribute(new Float32Array(b), 4));
      g.instanceCount = a.length / 4;
      add(g, looseVertex, looseFragment, { uKind: { value: kind } }, { side: THREE.DoubleSide });
    };
    const blots: number[] = [];
    const t = this.terrain;
    const steep = (x: number, z: number): number => 1 - t.normal(x, z).y;

    // A leaf: pointed at both ends, curled along the rib.
    const leaf = new THREE.PlaneGeometry(2, 1, 14, 6);
    const p = leaf.attributes.position!;
    for (let k = 0; k < p.count; k++) {
      const u = p.getX(k);
      const w = p.getY(k) * 2;
      const wide = 0.52 * Math.cos((u * Math.PI) / 2) ** 0.75 * (1 - 0.22 * u) * (1 + 0.06 * Math.sin(u * 40));
      p.setXYZ(k, u, 0.12 + 0.24 * u * u + 0.32 * (w * wide) ** 2 + 0.05 * Math.sin(u * 5 + w * 2), w * wide);
    }
    leaf.computeVertexNormals();
    scatter(leaf, 0, 46, (x, z) => (t.isWater(x, z) || steep(x, z) > 0.12 ? null : [0.026 + 0.03 * Math.random(), (Math.random() - 0.5) * 0.5, -0.003, 0.6 + 0.9 * Math.random()]));

    const pebble = new THREE.IcosahedronGeometry(1, 2);
    const q = pebble.attributes.position!;
    for (let k = 0; k < q.count; k++) {
      const s = 1 + 0.16 * Math.sin(q.getX(k) * 3.1 + 1) * Math.cos(q.getZ(k) * 2.7) + 0.08 * Math.sin(q.getY(k) * 5);
      q.setXYZ(k, q.getX(k) * s, q.getY(k) * s, q.getZ(k) * s * 0.8);
    }
    scatter(pebble, 1, Math.round(900 * detail), (x, z) => {
      if (t.moss(x, z) > 0.25 || t.wood(x, z) > 0.1 || steep(x, z) > 0.2) return null;
      const near = t.height(x, z) < WATER + 0.03 ? 1.5 : 1;
      return [(0.002 + 0.011 * Math.random() ** 4) * near, 0, 0.0005, 0.6];
    });
    const twig = new THREE.CylinderGeometry(0.02, 0.032, 2, 6, 7).rotateZ(Math.PI / 2);
    const r = twig.attributes.position!;
    for (let k = 0; k < r.count; k++) r.setY(k, r.getY(k) + 0.06 * Math.sin(r.getX(k) * 3.4) + 0.03);
    twig.computeVertexNormals();
    scatter(twig, 3, 40, (x, z) => (t.isWater(x, z) || steep(x, z) > 0.08 ? null : [0.03 + 0.05 * Math.random(), (Math.random() - 0.5) * 0.25, 0, 1]));

    // Moss fruits too: a capsule on a red thread.
    const thread = new THREE.CylinderGeometry(0.012, 0.018, 0.82, 4, 5, true).translate(0, 0.41, 0);
    const capsule = new THREE.SphereGeometry(0.055, 7, 6).scale(1, 2, 1).translate(0, 0.88, 0);
    const spore = mergeGeometries([thread, capsule])!;
    const h = spore.attributes.position!;
    for (let k = 0; k < h.count; k++) h.setX(k, h.getX(k) + 0.22 * h.getY(k) ** 2.5);
    scatter(spore, 4, Math.round(700 * detail), (x, z) => {
      const m = t.moss(x, z);
      const patch = Math.sin(x * 9 + 2) * Math.sin(z * 8 + x * 4);
      return m < 0.6 || patch < 0.45 ? null : [0.028 + 0.024 * Math.random(), (Math.random() - 0.5) * 0.4, 0, 1];
    });

    scatter(new THREE.SphereGeometry(1, 10, 8), 2, Math.round(1500 * detail), (x, z) => {
      const m = t.moss(x, z);
      const wet = m > 0.5 || (m < 0.2 && t.height(x, z) > 0.05);
      return !wet || t.isWater(x, z) ? null : [0.0012 + 0.0022 * Math.random() ** 2, 0, m > 0.5 ? -0.013 - 0.006 * Math.random() : -0.0005, m > 0.5 ? 1 : 0.6];
    });
    for (const [x, z, h] of MUSHROOMS) blots.push(x, z, h * 0.5, 0.8);
    this.shared.tContact!.value = this.sim.contact(blots);
  }

  private plants(add: (g: THREE.BufferGeometry, v: string, f: string, own?: Uniforms, more?: Partial<THREE.ShaderMaterialParameters>) => THREE.Mesh): void {
    const at = (g: THREE.BufferGeometry, x: number, z: number, sink = 0.005): THREE.BufferGeometry => g.translate(x, this.terrain.height(x, z) - sink, z);
    const fronds: THREE.BufferGeometry[] = [];
    for (const [x, z, size, n] of FERNS) {
      for (let k = 0; k < n; k++) {
        const s = size * (0.7 + 0.45 * Math.abs(Math.sin(k * 3.7)));
        fronds.push(at(frond(s, s * (0.85 + 0.4 * Math.sin(k * 5.1)), (k / n) * TAU + 0.35 * Math.sin(k * 7), k * 1.9), x, z));
      }
    }
    const color = (r: number, g: number, b: number): THREE.IUniform => ({ value: new THREE.Vector3(r, g, b) });
    add(mergeGeometries(fronds)!, plainVertex, plantFragment, { uTint: color(0.035, 0.1, 0.02), uTint2: color(0.09, 0.18, 0.035), uGlow: { value: 0 }, uLeaf: { value: 1 } }, { side: THREE.DoubleSide });

    // Bonnet mushrooms on the branch.
    const caps: THREE.BufferGeometry[] = [];
    const stems: THREE.BufferGeometry[] = [];
    const cap = [[0.001, 1], [0.2, 0.985], [0.42, 0.92], [0.62, 0.8], [0.76, 0.62], [0.82, 0.44], [0.78, 0.43], [0.5, 0.6], [0.05, 0.75]].map(([x, y]) => new THREE.Vector2(x!, y!));
    // Smooth curves through those points, except at the rim.
    const dome = [...new THREE.SplineCurve(cap.slice(0, 6)).getPoints(18), ...cap.slice(6)];
    for (const [x, z, s] of MUSHROOMS) {
      const y = this.terrain.height(x, z) - 0.006;
      caps.push(new THREE.LatheGeometry(dome, 32).scale(s * 0.62, s * 0.75, s * 0.62).translate(x, y + s * 1.05, z));
      stems.push(new THREE.CylinderGeometry(s * 0.055, s * 0.08, s * 1.7, 7, 1, true).translate(x, y + s * 0.85, z));
    }
    add(mergeGeometries(caps)!, plainVertex, plantFragment, { uTint: color(0.42, 0.27, 0.16), uTint2: color(0.6, 0.45, 0.31), uGlow: { value: 1 }, uLeaf: { value: 0.8 } }, { side: THREE.DoubleSide });
    add(mergeGeometries(stems)!, plainVertex, plantFragment, { uTint: color(0.4, 0.33, 0.25), uTint2: color(0.55, 0.48, 0.38), uGlow: { value: 0.45 }, uLeaf: { value: 0.5 } }, { side: THREE.DoubleSide });
  }

  /** Mushrooms and ferns shade the ground too. Returns how many blots they take. */
  private shade(occ: THREE.BufferAttribute): number {
    let n = 0;
    for (const [x, z, s] of MUSHROOMS) occ.setXYZ(n++, x, z, s * 1.1);
    for (const [x, z, size] of FERNS) {
      for (let k = 0; k < 22; k++) {
        const r = size * 0.85 * Math.sqrt((k + 0.5) / 22);
        occ.setXYZ(n++, x + Math.cos(k * 2.4) * r, z + Math.sin(k * 2.4) * r, size * 0.2);
      }
    }
    return n;
  }

  update(life: Life, time: number): void {
    const s = this.shared;
    s.tTrail!.value = this.sim.skin;
    s.tTraits!.value = this.sim.traits;
    s.uMean!.value.set(...life.mean);
    s.uSpread!.value.set(...life.spread);
    s.tEnv!.value = this.sim.env;
    s.tOsc!.value = this.sim.osc;
    s.uTime!.value = time;
    this.rain.visible = (s.uRain!.value as number) > 0.01;

    const count = KINDS.map(() => 0);
    const occ = this.sim.occluders.geometry.attributes.position as THREE.BufferAttribute;
    let shades = this.shade(occ);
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
        if (shades < 1400) occ.setXYZ(shades++, h.x, h.z, size * 0.5 * grow * (1 - wither));
      }
    }
    for (let k = shades; k < 1400; k++) occ.setXYZ(k, 9, 9, 0);
    occ.needsUpdate = true;
    this.bodies.forEach((body, k) => {
      (body.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = count[k]!;
      body.mesh.visible = count[k]! > 0;
      for (const attribute of [body.a, body.b, body.c]) attribute.needsUpdate = true;
    });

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
      const r = 1.3 * Math.sqrt(((k * 7) % 70) / 70);
      p.setXYZ(n, Math.cos(a) * r, 0.1 + 0.5 * (0.5 + 0.5 * Math.sin(time * 0.06 + k * 1.7)) * 0.8, Math.sin(a) * r);
      c.setXYZW(n, 0.9, 0.85, 0.7, 0.22);
      n++;
    }
    this.dust.geometry.setDrawRange(0, n);
    p.needsUpdate = c.needsUpdate = true;
  }
}
