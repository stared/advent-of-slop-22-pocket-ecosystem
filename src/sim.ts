import * as THREE from 'three';
import { RUSH, STILL, common, flow, quadVertex } from './glsl';
import { type Genome, genus } from './strains';
import type { Terrain } from './terrain';

export const GATHER = 12;
export const SPAWN = 8;
export const DROP = 6;
export const BINS = 16;
/** Side of the square of agents that is read back to the CPU: a fair sample, since slots say nothing of place. */
export const SAMPLE = 64;

export type Agent = Genome & { x: number; z: number; energy: number; generation: number; hunger: number };
export type Spawn = { x: number; z: number; r: number; chance: number; genome: Genome };

const agentShader = /* glsl */ `
${common}
layout(location = 0) out vec4 oS;
layout(location = 1) out vec4 oA;
layout(location = 2) out vec4 oB;
layout(location = 3) out vec4 oC;
uniform sampler2D tS, tA, tB, tC, tTrail, tEnv, tSurface, tHabitat, tLight;
uniform ivec2 uXor;
uniform uint uSeed;
uniform float uTexel;
uniform vec4 uWarm;
uniform vec4 uPulse;                 // xz, radius of the ring, strength
uniform float uDay, uClock;
uniform vec4 uGather[${GATHER}];     // xz, tag, radius
uniform vec4 uSpawn[${SPAWN}];       // xz, radius, chance
uniform vec4 uSpawnA[${SPAWN}];
uniform vec4 uSpawnB[${SPAWN}];
uniform float uBlight[${BINS}];

// How each genus moves, which is what gives it its form: angle of the sensors, turn, their reach, stride.
const vec4 MOVE[8] = vec4[8](
  vec4(0.50, 0.55, 19.0, 1.1),  // Physarum: a net
  vec4(0.90, 0.60, 11.0, 1.0),   // Leocarpus: a fan, a sheet with a broad front
  vec4(0.80, 0.80, 10.0, 0.9),   // Arcyria: lace, a fine mesh
  vec4(1.50, 1.40, 13.0, 0.55),  // Lycogala: round cushions
  vec4(0.35, 0.40, 18.0, 1.7),  // Cribraria: long straight threads
  vec4(0.45, 0.45, 13.0, 1.2),  // Diachea: coils
  vec4(0.38, 0.75, 14.0, 1.0),  // Ceratiomyxa: branching coral
  vec4(1.00, 0.85, 25.0, 0.8)); // Trichia: a maze of broad folds
// Curl, unrest, how soon a place feels crowded, dislike of old slime.
const vec4 WAYS[8] = vec4[8](
  vec4(0.0, 0.26, 0.22, 0.5), vec4(0.0, 0.5, 0.2, 0.9), vec4(0.0, 0.4, 0.2, 0.3), vec4(0.22, 0.5, 0.05, 0.05),
  vec4(0.0, 0.08, 0.15, 0.7), vec4(0.075, 0.12, 0.25, 0.1), vec4(0.0, 0.4, 0.6, 2.2), vec4(0.0, 0.3, 0.3, 0.3));

// Those that spread as sheets avoid each other's thickest parts: how much.
const float SPREAD[8] = float[8](0.0, 0.55, 0.75, 0.10, 0.8, 0.0, 0.0, 0.12);

// Upkeep of each form: thin and flat ones have less to carry.
const float UPKEEP[8] = float[8](0.72, 0.60, 0.72, 0.53, 0.57, 0.68, 0.71, 0.65);

// Dividing costs the same for the small as for the large, which favours waiting.
#define DIVIDE 0.075
uvec4 rs;
vec4 rand4() {
  rs = rs * 1664525u + 1013904223u;
  rs.x += rs.y * rs.w; rs.y += rs.z * rs.x; rs.z += rs.x * rs.y; rs.w += rs.y * rs.z;
  rs ^= rs >> 16u;
  rs.x += rs.y * rs.w; rs.y += rs.z * rs.x; rs.z += rs.x * rs.y; rs.w += rs.y * rs.z;
  return vec4(rs) * (1.0 / 4294967296.0);
}
vec4 gauss4() {
  vec4 u = max(rand4(), 1e-6);
  vec2 r = sqrt(-2.0 * log(u.xz));
  return vec4(r.x * cos(TAU * u.y), r.x * sin(TAU * u.y), r.y * cos(TAU * u.w), r.y * sin(TAU * u.w));
}
/** Not a number, or without end. Tested by its bits, as compilers may assume that there is no such thing. */
bool broken(vec4 v) { return any(equal(floatBitsToUint(v) & 0x7f800000u, uvec4(0x7f800000u))); }
float threshold(vec4 b) { return 0.7 + 0.6 * b.w; }
float warmAt(vec2 p) {
  float w = uWarm.w * exp(-dot(p - uWarm.xy, p - uWarm.xy) / (uWarm.z * uWarm.z));
  float d = (distance(p, uPulse.xy) - uPulse.z) / 0.05;
  return w + uPulse.w * exp(-d * d);
}
float kin(vec4 t, vec2 dir) { return t.x > 1e-4 ? clamp(dot(t.yz, dir) / t.x, -1.0, 1.0) : 1.0; }

/** What it costs to be built unlike one's genus. Keep in step with build() in life.ts. */
float unlike(vec4 a, vec4 b) {
  float h = b.x;
  vec4 d = vec4(a.w, b.z, a.z, b.y) - vec4(0.5 + 0.35 * cos(h * 3.0), 0.65 + 0.15 * sin(h * 2.0), 0.5 + 0.35 * sin(h * 3.0 + 1.0), 0.27 + 0.17 * cos(h - 3.0));
  return 0.0032 * dot(d * d, vec4(1.0, 1.0, 1.0, 0.7));
}

/** How much an agent likes a place: kin and food attract, strangers, old slime, light and water repel. */
float taste(vec2 p, vec2 dir, float aggression, float energy, vec4 ways, float spread) {
  vec2 uv = p * 0.5 + 0.5;
  vec4 t = texture(tTrail, uv);
  vec4 e = texture(tEnv, uv);
  float k = kin(t, dir);
  float crowd = t.x / (1.0 + ways.z * t.x) - spread * t.x * t.x;
  float self = smoothstep(0.72, 0.95, k);
  float v = crowd * mix(mix(-1.9, 0.5, aggression), 1.0, self);
  v += e.x * mix(1.9, 0.6, clamp(energy, 0.0, 1.0));
  v -= ways.w * e.y * exp(-2.0 * t.x);
  v -= 0.55 * uDay * texture(tLight, uv).r;
  v -= 9.0 * texture(tHabitat, uv).z;
  v += 1.5 * uWarm.w * exp(-dot(p - uWarm.xy, p - uWarm.xy) / (uWarm.z * uWarm.z * 2.2));
  return v;
}

void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(tS, ip, 0), a = texelFetch(tA, ip, 0), b = texelFetch(tB, ip, 0), c = texelFetch(tC, ip, 0);
  // One such particle would spoil its neighbours, and they theirs, until nothing is left.
  if (broken(s) || broken(a) || broken(b) || broken(c)) { oS = vec4(0.0); oA = oB = vec4(0.5); oC = vec4(0.0); return; }
  // Slots are paired anew at each step. When one of a pair is empty and the other is well fed, it divides into it.
  ivec2 jp = ip ^ uXor;
  vec4 s2 = texelFetch(tS, jp, 0);
  if (broken(s2)) s2 = vec4(0.0);
  rs = uvec4(uvec2(ip), uSeed, uint(ip.x) * 7919u + uint(ip.y));
  rand4();
  vec4 r = rand4();

  if (s.w <= 0.0) {
    vec4 b2 = texelFetch(tB, jp, 0);
    oS = vec4(s.xyz, 0.0); oA = a; oB = b; oC = vec4(c.x, 0.0, 0.0, 0.0);
    if (s2.w > threshold(b2)) {
      vec4 a2 = texelFetch(tA, jp, 0);
      float sigma = 0.022 * (1.0 + 3.0 * warmAt(s2.xy));
      vec4 ga = gauss4() * sigma, gb = gauss4() * sigma;
      // Rarely, a copy goes badly wrong.
      if (r.x < 0.004 * (1.0 + 4.0 * warmAt(s2.xy))) { ga *= 9.0; gb *= vec4(7.0, 9.0, 9.0, 9.0); }
      oS = vec4(s2.xy, s2.z + (r.y - 0.5) * 2.5, s2.w * 0.5 - DIVIDE);
      oA = clamp(a2 + ga, 0.0, 1.0);
      oB = vec4(mod(b2.x + gb.x * 0.9 + 0.15 * (float(genusOf(b2.x)) * TAU / 8.0 - b2.x + (b2.x > TAU * 15.0 / 16.0 ? TAU : 0.0)), TAU), clamp(b2.yzw + gb.yzw, 0.0, 1.0));
      oC = vec4(texelFetch(tC, jp, 0).x + 1.0, 0.0, 0.0, 0.0);
      return;
    }
    for (int k = 0; k < ${SPAWN}; k++) {
      if (r.z < uSpawn[k].w) {
        float an = r.x * TAU;
        vec4 ga = gauss4() * 0.03, gb = gauss4() * 0.03;
        oS = vec4(uSpawn[k].xy + uSpawn[k].z * sqrt(r.y) * vec2(cos(an), sin(an)), r.w * TAU, 0.7);
        oA = clamp(uSpawnA[k] + ga, 0.0, 1.0);
        oB = vec4(mod(uSpawnB[k].x + gb.x, TAU), clamp(uSpawnB[k].yzw + gb.yzw, 0.0, 1.0));
        oC = vec4(c.x, 0.0, 0.0, 0.0);
        return;
      }
      r.z -= uSpawn[k].w;
      if (r.z < 0.0) return;
    }
    return;
  }

  float energy = s.w;
  if (s2.w <= 0.0 && s.w > threshold(b)) energy = energy * 0.5 - DIVIDE;

  vec2 p = s.xy;
  vec2 uv = p * 0.5 + 0.5;
  vec2 tag = vec2(cos(b.x), sin(b.x));
  float warm = warmAt(p);
  float rate = 1.0 + 2.5 * warm;
  vec4 t = texture(tTrail, uv);
  vec4 e = texture(tEnv, uv);

  // Move: three sensors, one turn (Jones 2010).
  int kind = genusOf(b.x);
  vec4 move = MOVE[kind], ways = WAYS[kind];
  float flow = flowAt(p);
  float was = energy;
  float sa = move.x * mix(0.85, 1.15, a.x), ra = move.y * mix(0.85, 1.15, a.y);
  float so = move.z * mix(0.75, 1.25, a.z) * uTexel;
  float h = 0.0;
  #define H s.z
  float f0 = taste(p + so * vec2(cos(H), sin(H)), tag, b.y, energy, ways, SPREAD[kind]);
  float fl = taste(p + so * vec2(cos(H + sa), sin(H + sa)), tag, b.y, energy, ways, SPREAD[kind]);
  float fr = taste(p + so * vec2(cos(H - sa), sin(H - sa)), tag, b.y, energy, ways, SPREAD[kind]);
  if (f0 < fl && f0 < fr) h += r.x < 0.5 ? ra : -ra;
  else if (fl > f0) h += ra;
  else if (fr > f0) h -= ra;
  h += (r.y - 0.5) * ways.y + 0.16 * (vnoise(p * 11.0 + b.x) - 0.5) + ways.x * (0.7 + 0.6 * vnoise(p * 5.0));
  h = s.z + h * flow;

  bool called = false;
  // Starving kin stream together to build a fruiting body.
  for (int k = 0; k < ${GATHER}; k++) {
    vec4 g = uGather[k];
    if (g.w == 0.0) continue;
    vec2 d = g.xy - p;
    float l = length(d);
    if (l < abs(g.w) && dot(tag, vec2(cos(g.z), sin(g.z))) > 0.9) {
      called = true;
      float want = atan(d.y, d.x);
      h += atan(sin(want - h), cos(want - h)) * (g.w > 0.0 ? 0.45 : 0.3 * smoothstep(0.02, 0.05, l)) * flow;
      if (g.w > 0.0 && l < 0.03 && r.w < 0.04 * flow) energy = 0.0;
    }
  }

  vec2 dir = vec2(cos(H), sin(H));
  float y0 = texture(tSurface, uv).x;
  float slope = (texture(tSurface, uv + dir * 0.004).x - y0) / 0.008;
  // A fold with nothing to eat falls asleep where it is, and wakes when food comes back.
  bool asleep = kind == 7 && !called && energy < 0.24 && e.x < 0.3;
  // Fans advance in surges; coils and nets flow evenly.
  float surge = kind == 1 ? 1.0 + 0.8 * sin(uClock * 0.045 + 9.0 * vnoise(p * 5.0)) : 1.0;
  float speed = asleep ? 0.0 : move.w * mix(0.65, 1.4, a.w) * surge * (1.0 + 0.5 * min(warm, 1.5)) * flow * uTexel;
  vec2 q = p + dir * speed / sqrt(1.0 + slope * slope);
  // The patch goes on past its edges as its own mirror image.
  if (abs(q.x) > 1.0) { q.x = sign(q.x) * 2.0 - q.x; h = PI - h; }
  if (abs(q.y) > 1.0) { q.y = sign(q.y) * 2.0 - q.y; h = -h; }
  if (texture(tHabitat, q * 0.5 + 0.5).z > 0.5) { q = p; h = r.z * TAU; }

  // Live: eat, pay, fight.
  float k = kin(t, tag);
  float stranger = t.x * (1.0 - smoothstep(0.72, 0.95, k));
  float theirs = t.x > 1e-4 ? t.w / t.x : 0.0;
  float eat = 0.017 * mix(0.35, 1.0, b.z) * mix(0.72, 1.15, a.w) * e.x / (e.x + 0.22);
  int bin = int(b.x / TAU * ${BINS}.0) % ${BINS};
  float cost = 0.0001 + 0.0018 * a.w * a.w + 0.0015 * b.y * b.y + 0.0002 * a.z + 0.0012 * (1.0 - b.w) * (1.0 - b.w) + 0.0042 * b.z * b.z
    // A small fragment has much surface for its volume, and dries out.
    + 0.003 * exp(-2.2 * t.x * smoothstep(0.72, 0.95, k))
    + unlike(a, b) + 0.0035 * uBlight[bin] + 0.0006 * uDay * texture(tLight, uv).r;
  cost *= 1.08 * UPKEEP[kind];
  if (asleep) cost *= 0.06;
  // Whoever is outnumbered at a spot falls first, so that fronts stay sharp, and move.
  float hurt = (0.006 + 0.020 * smoothstep(0.75, 0.1, k)) * stranger / (1.0 + 0.3 * stranger) * (0.3 + theirs) * (1.2 - 0.5 * b.y);
  float prey = 0.0075 * stranger / (1.0 + 0.3 * stranger) * b.y;
  // Warmth itself feeds a little and wears out more, so that generations follow each other faster there.
  energy += rate * (eat + prey - cost - hurt) + 0.014 * warm;
  // What one part of a plasmodium eats, streaming carries to the rest.
  if (t.x > 0.05 && energy > 0.0) energy += 0.03 * smoothstep(0.5, 1.0, k) * (e.z / t.x - energy);
  energy = min(mix(was, energy, flow), 2.4);
  // Live fast, die young: early dividers wear out sooner.
  if (r.w < (0.00015 + 0.0005 * (1.0 - b.w) * (1.0 - b.w)) * rate * flow + 0.020 * warm * flow) energy = 0.0;

  oS = vec4(q, mod(h, TAU), max(energy, 0.0));
  oA = a;
  oB = b;
  oC = vec4(c.x, c.y + rate * flow, mix(c.z, e.x < 0.12 && energy < 0.42 ? 1.0 : 0.0, 0.01 * rate * flow), s.w > 0.0 && energy <= 0.0 ? 1.0 : 0.0);
}
`;

const depositVertex = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec3 position;
uniform sampler2D tS, tA, tB, tC, tEnv, tHabitat;
uniform vec4 uWarm;
uniform int uSide;
${flow}
out vec4 v0;
out vec4 v1;
out vec4 v2;
void main() {
  ivec2 ip = ivec2(gl_VertexID % uSide, gl_VertexID / uSide);
  vec4 s = texelFetch(tS, ip, 0), b = texelFetch(tB, ip, 0);
  float died = texelFetch(tC, ip, 0).w;
  gl_PointSize = 1.0;
  if (s.w <= 0.0 && died < 0.5) { gl_Position = vec4(9.0, 9.0, 9.0, 1.0); return; }
  gl_Position = vec4(s.xy, 0.0, 1.0);
  float flow = flowAt(s.xy), m = s.w > 0.0 ? 0.16 * flow : 0.0;
  v0 = m * vec4(1.0, cos(b.x), sin(b.x), b.y);
  float food = textureLod(tEnv, s.xy * 0.5 + 0.5, 0.0).x;
  float warm = uWarm.w * exp(-dot(s.xy - uWarm.xy, s.xy - uWarm.xy) / (uWarm.z * uWarm.z));
  float eat = 0.017 * mix(0.35, 1.0, b.z) * food / (food + 0.22) * (1.0 + 2.5 * warm) * flow;
  v1 = vec4(s.w > 0.0 ? eat : 0.0, m * s.w, died, 0.0);
  vec4 a = texelFetch(tA, ip, 0);
  v2 = m * vec4(a.w, b.y, b.z, a.z);
}
`;

const depositFragment = /* glsl */ `
precision highp float;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
in vec4 v0;
in vec4 v1;
in vec4 v2;
void main() { o0 = v0; o1 = v1; o2 = v2; }
`;

const fieldShader = /* glsl */ `
${common}
layout(location = 0) out vec4 oTrail;  // mass, mass * tag direction, mass * aggression
layout(location = 1) out vec4 oEnv;    // bacteria, old slime, mass * energy, detritus
layout(location = 2) out vec4 oOsc;    // contraction wave as a complex number, warmth left behind
layout(location = 3) out vec4 oTrait;  // mass * (speed, aggression, appetite, reach)
uniform sampler2D tTrail, tEnv, tOsc, tTrait, tD0, tD1, tD2, tHabitat;
uniform float uSeedF, uDamp, uLean;
uniform vec4 uWarm;
uniform vec4 uPulse;
uniform vec4 uDrop[${DROP}];
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 top = textureSize(tTrail, 0) - 1;
  vec4 tr = vec4(0.0), en = vec4(0.0), ge = vec4(0.0);
  vec2 z = vec2(0.0), z0 = texelFetch(tOsc, p, 0).xy;
  float zw = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    ivec2 q = clamp(p + ivec2(i, j), ivec2(0), top);
    float w = (i == 0 ? 2.0 : 1.0) * (j == 0 ? 2.0 : 1.0) / 16.0;
    vec4 t = texelFetch(tTrail, q, 0);
    tr += w * t;
    ge += w * texelFetch(tTrait, q, 0);
    en += w * texelFetch(tEnv, q, 0);
    z += w * t.x * texelFetch(tOsc, q, 0).xy;
    zw += w * t.x;
  }
  vec4 old = texelFetch(tTrail, p, 0), e = texelFetch(tEnv, p, 0);
  vec4 d0 = texelFetch(tD0, p, 0), d1 = texelFetch(tD1, p, 0);
  vec2 uv = vUv0();
  vec4 hab = texture(tHabitat, uv);
  float cap = hab.x + 0.11 * (1.0 - hab.z);
  vec2 pos = uv * 2.0 - 1.0;

  // Mass, tag and energy spread and fade alike, so that their ratios stay honest averages.
  float flow = flowAt(pos);
  oTrail = mix(old, mix(old, tr, 0.42) * 0.925, flow) + d0;
  vec4 oldTrait = texelFetch(tTrait, p, 0);
  oTrait = mix(oldTrait, mix(oldTrait, ge, 0.42) * 0.925, flow) + texelFetch(tD2, p, 0);
  float food = mix(e.x, en.x, 0.03 * flow);
  food += flow * ( 0.012 * (1.0 + 0.6 * uDamp) * uLean * (1.0 + 5.0 * uWarm.w * exp(-dot(pos - uWarm.xy, pos - uWarm.xy) / (uWarm.z * uWarm.z))) * food * (1.0 - food / max(cap, 0.02)) + 0.00003 * cap + 0.012 * e.w) - 0.2 * d1.x;
  float litter = mix(e.w, mix(e.w, en.w, 0.1) * 0.988, flow) + 0.16 * d1.z;
  for (int k = 0; k < ${DROP}; k++) {
    float d = distance(pos, uDrop[k].xy) / max(uDrop[k].z, 1e-4);
    litter += uDrop[k].w * exp(-d * d);
  }
  float slime = max(e.y * (1.0 - 0.0012 * flow), min(1.0, oTrail.x * 0.6));
  oEnv = vec4(clamp(food, 0.0, 1.6), slime, mix(e.z, mix(e.z, en.z, 0.42) * 0.925, flow) + d1.y, min(litter, 2.0));

  // Each patch of slime is an oscillator, faster where there is food, coupled to its neighbours.
  vec2 zn = zw > 1e-4 ? z / zw : z0;
  vec2 u = mix(z0, zn, 0.85);
  float w = 0.024 + 0.03 * min(food, 1.0);
  u += 0.06 * u * (1.0 - dot(u, u));
  u = mat2(cos(w), sin(w), -sin(w), cos(w)) * u;
  if (dot(u, u) < 0.01) u += 0.1 * vec2(vnoise(pos * 7.0 + uSeedF) - 0.5, vnoise(pos * 7.0 + 40.0 + uSeedF) - 0.5);
  u *= smoothstep(0.0, 0.1, oTrail.x) * 0.1 + 0.9;
  u = mix(z0, u, flow);
  // A touch passes through the body as a squeeze, unevenly, and only where there is a body to carry it.
  float ring = (distance(pos, uPulse.xy) * (0.75 + 0.5 * vnoise(pos * 9.0 + uSeedF)) - uPulse.z) / 0.05;
  float heat = max(texelFetch(tOsc, p, 0).z * 0.95, uPulse.w * exp(-ring * ring) * max(smoothstep(0.02, 0.3, oTrail.x), 0.5 * exp(-9.0 * uPulse.z)));
  oOsc = vec4(u, heat, 1.0);
}
`.replace('void main() {', 'in vec2 vUv;\nvec2 vUv0() { return vUv; }\nvoid main() {');

const lightShader = /* glsl */ `
${common}
in vec2 vUv;
out vec4 o;
uniform sampler2D tSurface, tOcc;
uniform vec3 uSunDir;
uniform float uTime;
void main() {
  float y = texture(tSurface, vUv).x + 0.004;
  float vis = 1.0;
  float len = max(length(uSunDir.xz), 1e-3);
  for (int i = 1; i <= 36; i++) {
    float t = 0.9 * pow(float(i) / 36.0, 1.6);
    vec2 q = vUv + uSunDir.xz / len * t * 0.5;
    float ray = y + uSunDir.y / len * t;
    if (ray > 0.35) break;
    vis = min(vis, 0.5 + (ray - texture(tSurface, q).x) / (0.06 * t + 0.006));
  }
  float o1 = texture(tOcc, vUv - uSunDir.xz * 0.02).r;
  // Sun through leaves far above, which a slow wind moves.
  vec2 up = (vUv * 2.0 - 1.0) * 1.5 + uSunDir.xz * 2.0 + vec2(0.05 * sin(uTime * 0.31), 0.04 * sin(uTime * 0.23 + 1.0));
  float leaves = fbm(up + 0.12 * vec2(sin(uTime * 0.17), cos(uTime * 0.13))) + 0.22 * (vnoise(up * 5.0 + 0.2 * sin(uTime * 0.4)) - 0.5);
  float dapple = mix(0.2, 1.12, smoothstep(0.36, 0.54, leaves));
  o = vec4(clamp(vis, 0.0, 1.0) * exp(-o1) * dapple, exp(-0.7 * texture(tOcc, vUv).r), 0.0, 1.0);
}
`;

/** What is drawn: the trail, blurred and eased over time, so that the slime has a skin and moves like something thick. */
const skinShader = /* glsl */ `
${common}
in vec2 vUv;
layout(location = 0) out vec4 o;
layout(location = 1) out vec4 oTrait;
uniform sampler2D tFrom, tTrait, tEnv, tLast, tLastTrait;
uniform vec2 uDir;
uniform float uKeep;
void main() {
  vec4 s = vec4(0.0), g = vec4(0.0);
  float total = 0.0;
  for (int i = -5; i <= 5; i++) {
    float w = exp(-float(i * i) / 8.0);
    vec2 q = vUv + uDir * float(i);
    vec4 t = texture(tFrom, q);
    if (uDir.y == 0.0) t.w = texture(tEnv, q).z;
    s += w * t;
    g += w * texture(tTrait, q);
    total += w;
  }
  o = mix(s / total, texture(tLast, vUv), uKeep);
  oTrait = mix(g / total, texture(tLastTrait, vUv), uKeep);
}
`;

const seedShader = /* glsl */ `
${common}
layout(location = 0) out vec4 oS;
layout(location = 1) out vec4 oA;
layout(location = 2) out vec4 oB;
layout(location = 3) out vec4 oC;
void main() { oS = vec4(0.0); oA = vec4(0.5); oB = vec4(0.5); oC = vec4(0.0); }
`;
const seedFields = /* glsl */ `
${common}
layout(location = 0) out vec4 oTrail;
layout(location = 1) out vec4 oEnv;
layout(location = 2) out vec4 oOsc;
layout(location = 3) out vec4 oTrait;
in vec2 vUv;
uniform sampler2D tHabitat;
void main() {
  oTrail = oTrait = vec4(0.0);
  oEnv = vec4(texture(tHabitat, vUv).x * 0.85, 0.0, 0.0, 0.0);
  oOsc = vec4(vnoise(vUv * 14.0) - 0.5, vnoise(vUv * 14.0 + 50.0) - 0.5, 0.0, 1.0);
}
`;

type Uniforms = Record<string, THREE.IUniform>;
const pack = (count: number): THREE.Vector4[] => Array.from({ length: count }, () => new THREE.Vector4());

export class Sim {
  readonly side: number;
  readonly grid: number;
  readonly warm = new THREE.Vector4(0, 0, 0.17, 0);
  /** Where time runs ahead: xz, radius, strength. */
  readonly bubble = new THREE.Vector4(0, 0, 0.3, 0);
  readonly pulse = new THREE.Vector4(0, 0, 9, 0);
  readonly gather = pack(GATHER);
  readonly drop = pack(DROP);
  readonly blight: number[] = Array.from({ length: BINS }, () => 0);
  readonly occluders: THREE.Points;
  steps = 0;

  private readonly spawn = pack(SPAWN);
  private readonly spawnA = pack(SPAWN);
  private readonly spawnB = pack(SPAWN);
  private queue: (Spawn & { left: number })[] = [];
  private agents: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private fields: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly deposit: THREE.WebGLRenderTarget;
  private skins: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly half1: THREE.WebGLRenderTarget;
  private readonly skinMaterial: THREE.RawShaderMaterial;
  private readonly lightTarget: THREE.WebGLRenderTarget;
  private readonly occTarget: THREE.WebGLRenderTarget;
  private readonly occScene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private readonly points: THREE.Points;
  private readonly agentMaterial: THREE.RawShaderMaterial;
  private readonly depositMaterial: THREE.RawShaderMaterial;
  private readonly fieldMaterial: THREE.RawShaderMaterial;
  private readonly lightMaterial: THREE.RawShaderMaterial;
  private readonly half: boolean;
  private reading = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    terrain: Terrain,
    sunDir: THREE.Vector3,
    { side, grid, full }: { side: number; grid: number; full: boolean },
  ) {
    this.side = side;
    this.grid = grid;
    this.half = !full;
    const target = (size: number, count: number, type: THREE.TextureDataType, filter: THREE.MagnificationTextureFilter) =>
      new THREE.WebGLRenderTarget(size, size, { count, type, minFilter: filter, magFilter: filter, wrapS: THREE.MirroredRepeatWrapping, wrapT: THREE.MirroredRepeatWrapping, depthBuffer: false });
    const agents = () => target(side, 4, full ? THREE.FloatType : THREE.HalfFloatType, THREE.NearestFilter);
    const fields = () => target(grid, 4, THREE.HalfFloatType, THREE.LinearFilter);
    this.agents = [agents(), agents()];
    this.fields = [fields(), fields()];
    this.deposit = target(grid, 3, THREE.HalfFloatType, THREE.NearestFilter);
    this.half1 = target(grid, 2, THREE.HalfFloatType, THREE.LinearFilter);
    this.skins = [target(grid, 2, THREE.HalfFloatType, THREE.LinearFilter), target(grid, 2, THREE.HalfFloatType, THREE.LinearFilter)];
    this.lightTarget = target(256, 1, THREE.HalfFloatType, THREE.LinearFilter);
    this.occTarget = target(256, 1, THREE.HalfFloatType, THREE.LinearFilter);

    const none = { value: null };
    const make = (fragmentShader: string, uniforms: Uniforms, vertexShader = quadVertex, extra: Partial<THREE.ShaderMaterialParameters> = {}) =>
      new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader, fragmentShader, uniforms, depthTest: false, depthWrite: false, ...extra });
    const tSurface = { value: terrain.surfaceTexture };
    const tHabitat = { value: terrain.habitatTexture };
    const tLight = { value: this.lightTarget.texture };
    this.agentMaterial = make(agentShader, {
      tS: { ...none }, tA: { ...none }, tB: { ...none }, tC: { ...none }, tTrail: { ...none }, tEnv: { ...none },
      tSurface, tHabitat, tLight,
      uXor: { value: new THREE.Vector2() }, uSeed: { value: 1 }, uTexel: { value: 2 / 1024 },
      uWarm: { value: this.warm }, uPulse: { value: this.pulse }, uDay: { value: 1 }, uClock: { value: 0 }, uBubble: { value: this.bubble },
      uGather: { value: this.gather }, uSpawn: { value: this.spawn }, uSpawnA: { value: this.spawnA }, uSpawnB: { value: this.spawnB },
      uBlight: { value: this.blight },
    });
    this.depositMaterial = make(depositFragment, {
      tS: { ...none }, tA: { ...none }, tB: { ...none }, tC: { ...none }, tEnv: { ...none }, tHabitat, uWarm: { value: this.warm }, uSide: { value: side }, uBubble: { value: this.bubble },
    }, depositVertex, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor, transparent: true });
    this.fieldMaterial = make(fieldShader, {
      tTrail: { ...none }, tEnv: { ...none }, tOsc: { ...none }, tTrait: { ...none }, tD0: { value: this.deposit.textures[0] }, tD1: { value: this.deposit.textures[1] }, tD2: { value: this.deposit.textures[2] },
      tHabitat, uSeedF: { value: Math.random() * 100 }, uDamp: { value: 0 }, uLean: { value: 1 }, uWarm: { value: this.warm }, uPulse: { value: this.pulse }, uDrop: { value: this.drop }, uBubble: { value: this.bubble },
    });
    this.skinMaterial = make(skinShader, { tFrom: { ...none }, tTrait: { ...none }, tLastTrait: { ...none }, tEnv: { ...none }, tLast: { ...none }, uDir: { value: new THREE.Vector2() }, uKeep: { value: 0 } });
    this.lightMaterial = make(lightShader, { tSurface, tOcc: { value: this.occTarget.texture }, uSunDir: { value: sunDir }, uTime: { value: 0 } });

    const slots = new THREE.BufferGeometry();
    slots.setAttribute('position', new THREE.BufferAttribute(new Float32Array(side * side * 3), 3));
    this.points = new THREE.Points(slots, this.depositMaterial);
    this.points.frustumCulled = this.quad.frustumCulled = false;

    // Fruiting bodies seen from above, as soft blots, so that they cast some shade.
    const occ = new THREE.BufferGeometry();
    occ.setAttribute('position', new THREE.BufferAttribute(new Float32Array(1400 * 3), 3));
    this.occluders = new THREE.Points(occ, make(
      'precision highp float; in float vA; out vec4 o; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; o = vec4(vA * smoothstep(1.0, 0.0, d)); }',
      {},
      'precision highp float; in vec3 position; out float vA; void main() { vA = position.z > 0.0 ? 0.9 : 0.0; gl_PointSize = 256.0 * position.z; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      { blending: THREE.AdditiveBlending, transparent: true },
    ));
    this.occluders.frustumCulled = false;
    this.occScene.add(this.occluders);

    for (const t of this.agents) this.pass(make(seedShader, {}), t);
    for (const t of this.fields) this.pass(make(seedFields, { tHabitat }), t);
    this.light();
  }

  /** mass, mass * tag direction, mass * energy */
  get skin(): THREE.Texture { return this.skins[0].textures[0]!; }
  /** mass * (speed, aggression, appetite, reach) */
  get traits(): THREE.Texture { return this.skins[0].textures[1]!; }
  get env(): THREE.Texture { return this.fields[0].textures[1]!; }
  get osc(): THREE.Texture { return this.fields[0].textures[2]!; }
  get lightMap(): THREE.Texture { return this.lightTarget.texture; }
  /** How well bacteria grow back, 0..1: a crowded patch is a poor one. */
  set lean(v: number) { this.fieldMaterial.uniforms.uLean!.value = v; }
  /** How wet the last rain has left the ground, 0..1. Bacteria grow faster in it. */
  set damp(v: number) { this.fieldMaterial.uniforms.uDamp!.value = v; }
  set day(v: number) { this.agentMaterial.uniforms.uDay!.value = v; }

  /** Which part of a step passes at a place. Keep in step with flowAt() in glsl.ts. */
  flow(x: number, z: number): number {
    const { x: bx, y: bz, z: r, w } = this.bubble;
    if (w === 0) return 1;
    const t = Math.min(1, Math.max(0, (1.06 * r - Math.hypot(x - bx, z - bz)) / (0.16 * r)));
    const outside = (1 - (1 - STILL) * w) / (1 + (RUSH - 1) * w);
    return outside + (1 - outside) * t * t * (3 - 2 * t);
  }

  /** Agents appear in empty slots over the next few steps. */
  sow(spawn: Spawn, steps = 12): void {
    this.queue.push({ ...spawn, left: steps });
  }

  private pass(material: THREE.Material, target: THREE.WebGLRenderTarget): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quad, this.camera);
  }

  drawSkin(keep: number): void {
    const u = this.skinMaterial.uniforms;
    u.tEnv!.value = this.env;
    u.tLast!.value = this.skins[0].textures[0];
    u.tLastTrait!.value = this.skins[0].textures[1];
    u.tFrom!.value = this.fields[0].textures[0];
    u.tTrait!.value = this.fields[0].textures[3];
    u.uDir!.value.set(1 / this.grid, 0);
    u.uKeep!.value = 0;
    this.pass(this.skinMaterial, this.half1);
    u.tFrom!.value = this.half1.textures[0];
    u.tTrait!.value = this.half1.textures[1];
    u.uDir!.value.set(0, 1 / this.grid);
    u.uKeep!.value = keep;
    this.pass(this.skinMaterial, this.skins[1]);
    this.skins.reverse();
  }

  /** Soft blots under what lies still: x, z, radius, strength. Drawn once. */
  contact(blots: number[]): THREE.Texture {
    const size = 1024;
    const target = new THREE.WebGLRenderTarget(size, size, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.MirroredRepeatWrapping, wrapT: THREE.MirroredRepeatWrapping, depthBuffer: false });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(blots), 4));
    const points = new THREE.Points(g, new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending,
      vertexShader: `precision highp float; in vec4 position; out float vA; void main() { vA = position.w; gl_PointSize = max(3.0, ${size}.0 * position.z); gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: 'precision highp float; in float vA; out vec4 o; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; o = vec4(vec3(vA * smoothstep(1.0, 0.25, d)), 1.0); }',
    }));
    points.frustumCulled = false;
    this.renderer.setRenderTarget(target);
    this.renderer.clear();
    this.renderer.render(points, this.camera);
    return target.texture;
  }

  light(time = 0): void {
    this.lightMaterial.uniforms.uTime!.value = time;
    this.renderer.setRenderTarget(this.occTarget);
    this.renderer.clear();
    this.renderer.render(this.occScene, this.camera);
    this.pass(this.lightMaterial, this.lightTarget);
  }

  step(): void {
    this.steps++;
    for (let k = 0; k < SPAWN; k++) {
      const s = this.queue[k];
      this.spawn[k]!.set(s?.x ?? 0, s?.z ?? 0, s?.r ?? 0, s?.chance ?? 0);
      if (s === undefined) continue;
      const g = s.genome;
      this.spawnA[k]!.set(g.sensorAngle, g.turn, g.reach, g.speed);
      this.spawnB[k]!.set(g.tag, g.aggression, g.appetite, g.patience);
      s.left--;
    }
    this.queue = this.queue.filter((s) => s.left > 0);

    const [a, b] = this.agents;
    const [f, g] = this.fields;
    const u = this.agentMaterial.uniforms;
    u.tS!.value = a.textures[0]; u.tA!.value = a.textures[1]; u.tB!.value = a.textures[2]; u.tC!.value = a.textures[3];
    u.tTrail!.value = f.textures[0]; u.tEnv!.value = f.textures[1];
    const mask = this.side * this.side - 1;
    const x = 1 + Math.floor(Math.random() * mask);
    (u.uXor!.value as THREE.Vector2).set(x % this.side, Math.floor(x / this.side));
    u.uClock!.value = this.steps;
    u.uSeed!.value = Math.floor(Math.random() * 0x7fffffff);
    this.pass(this.agentMaterial, b);

    const d = this.depositMaterial.uniforms;
    d.tS!.value = b.textures[0]; d.tA!.value = b.textures[1]; d.tB!.value = b.textures[2]; d.tC!.value = b.textures[3]; d.tEnv!.value = f.textures[1];
    this.renderer.setRenderTarget(this.deposit);
    this.renderer.clear();
    this.renderer.render(this.points, this.camera);

    const w = this.fieldMaterial.uniforms;
    w.tTrail!.value = f.textures[0]; w.tEnv!.value = f.textures[1]; w.tOsc!.value = f.textures[2]; w.tTrait!.value = f.textures[3];
    this.pass(this.fieldMaterial, g);
    this.agents = [b, a];
    this.fields = [g, f];
    for (const drop of this.drop) drop.w = 0;
  }

  private readonly spot = new Uint16Array(4);
  private looking = false;
  /** What is drawn at a place: the genus of the slime there, or -1 on bare ground. Null while the last answer is on its way. */
  async look(x: number, z: number): Promise<number | null> {
    if (this.looking) return null;
    this.looking = true;
    try {
      const at = (v: number): number => Math.min(this.grid - 1, Math.max(0, Math.floor((v * 0.5 + 0.5) * this.grid)));
      await this.renderer.readRenderTargetPixelsAsync(this.skins[0], at(x), at(z), 1, 1, this.spot, undefined, 0);
      const [mass, east, north] = Array.from(this.spot, (v) => THREE.DataUtils.fromHalfFloat(v)) as [number, number, number];
      return mass < 0.12 ? -1 : genus(Math.atan2(north, east));
    } finally {
      this.looking = false;
    }
  }

  /** A sample of the living, or null while the last one is still on its way. */
  async sample(): Promise<{ agents: Agent[]; share: number } | null> {
    if (this.reading) return null;
    this.reading = true;
    try {
      const target = this.agents[0];
      const parts = await Promise.all(
        [0, 1, 2, 3].map(async (index) => {
          const size = SAMPLE * SAMPLE * 4;
          const raw = this.half ? new Uint16Array(size) : new Float32Array(size);
          await this.renderer.readRenderTargetPixelsAsync(target, 0, 0, SAMPLE, SAMPLE, raw, undefined, index);
          return raw instanceof Uint16Array ? Float32Array.from(raw, (v) => THREE.DataUtils.fromHalfFloat(v)) : raw;
        }),
      );
      const [s, a, b, c] = parts as [Float32Array, Float32Array, Float32Array, Float32Array];
      const agents: Agent[] = [];
      for (let i = 0; i < s.length; i += 4) {
        if (s[i + 3]! <= 0) continue;
        agents.push({
          x: s[i]!, z: s[i + 1]!, energy: s[i + 3]!,
          sensorAngle: a[i]!, turn: a[i + 1]!, reach: a[i + 2]!, speed: a[i + 3]!,
          tag: b[i]!, aggression: b[i + 1]!, appetite: b[i + 2]!, patience: b[i + 3]!,
          generation: c[i]!, hunger: c[i + 2]!,
        });
      }
      return { agents, share: agents.length / (SAMPLE * SAMPLE) };
    } finally {
      this.reading = false;
    }
  }
}
