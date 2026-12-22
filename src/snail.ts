import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { common, lighting } from './glsl';
import type { Life } from './life';
import type { Terrain } from './terrain';

/** Length of the snail, stretched out. */
const LENGTH = 0.17;

const mark = (g: THREE.BufferGeometry, part: number, along?: (k: number) => number): THREE.BufferGeometry => {
  const n = g.attributes.position!.count;
  g.setAttribute('aPart', new THREE.BufferAttribute(Float32Array.from({ length: n * 2 }, (_, k) => (k % 2 === 0 ? part : (along?.(k >> 1) ?? 0))), 2));
  g.deleteAttribute('uv');
  return g;
};

/** Rings of points joined into a skin. */
const loft = (rows: number, around: number, at: (t: number, a: number) => [number, number, number]): THREE.BufferGeometry => {
  const v: number[] = [];
  const index: number[] = [];
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= around; i++) {
      v.push(...at(j / rows, (i / around) * Math.PI * 2));
      const k = j * (around + 1) + i;
      if (j < rows && i < around) index.push(k, k + 1, k + around + 1, k + 1, k + around + 2, k + around + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(v), 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
};

const geometry = (): THREE.BufferGeometry => {
  // The foot, thin at the tail, and a head that lifts.
  const foot = loft(46, 20, (t, a) => {
    const x = -0.52 + t * 1.04;
    const wide = 0.128 * Math.sin(Math.PI * Math.min(1, t * 0.97 + 0.02)) ** 0.55 * (0.55 + 0.6 * t) * (t > 0.82 ? 1 - (t - 0.82) * 1.1 : 1);
    const high = 0.032 + 0.14 * Math.exp(-(((t - 0.52) / 0.2) ** 2)) + 0.13 * Math.exp(-(((t - 0.84) / 0.15) ** 2));
    const c = Math.cos(a);
    const s = Math.sin(a);
    const lift = 0.05 * Math.max(0, (t - 0.84) / 0.16) ** 1.5;
    const end = Math.min(1, t * 14, (1 - t) * 9) ** 0.6;
    return [x, (s > 0 ? s * high * end : s * 0.012) + lift + 0.012, c * wide * end * (s > 0 ? 1 - 0.35 * s : 1.12)];
  });
  const parts = [mark(foot, 0)];
  for (const side of [-1, 1]) {
    for (const [x, y, dx, dy, dz, r] of [[0.41, 0.145, 0.1, 0.17, 0.05, 0.012], [0.47, 0.07, 0.06, -0.02, 0.03, 0.008]] as const) {
      const stalk = loft(8, 7, (t, a) => [
        x + dx * t + Math.cos(a) * r * (1 - 0.35 * t), y + dy * t, side * (0.028 + dz * t) + Math.sin(a) * r * (1 - 0.35 * t),
      ]);
      parts.push(mark(stalk, 2));
      parts.push(mark(new THREE.SphereGeometry(r * 1.35, 8, 6).translate(x + dx, y + dy, side * (0.028 + dz)), dy > 0 ? 3 : 2));
    }
  }
  // The shell: a tube that turns and narrows, leaning to one side as it winds.
  const turns = 3.1;
  const rows = 130;
  const shell = loft(rows, 22, (t, a) => {
    const turn = t * turns * Math.PI * 2;
    const r = 0.17 * Math.exp(-0.155 * turn);
    const tube = r * 0.86;
    const out = r + Math.cos(a) * tube;
    const ridge = 1 + 0.02 * Math.sin(turn * 26);
    const an = -0.55 + turn;
    return [-0.09 + Math.cos(an) * out * ridge, 0.265 + Math.sin(an) * out * ridge, Math.sin(a) * tube * 1.02 * ridge - 0.10 * (1 - Math.exp(-0.155 * turn))];
  });
  parts.push(mark(shell, 1, (k) => Math.floor(k / 23) / rows));
  return mergeGeometries(parts)!;
};

const vertex = /* glsl */ `
${common}
in vec3 position, normal;
in vec2 aPart;
uniform mat4 viewMatrix, projectionMatrix;
uniform sampler2D tSurface, tTrail;
uniform vec4 uAt;      // xz, heading, how far it is drawn into its shell
uniform float uCrawl, uTime;
out vec3 vP, vN, vL;
out vec2 vPart;
float ground(vec2 p) {
  vec2 uv = p * 0.5 + 0.5;
  float slime = 0.0;
  for (int k = 0; k < 4; k++) slime += textureLod(tTrail, uv + 0.006 * vec2(k < 2 ? 1.0 : -1.0, k % 2 == 0 ? 1.0 : -1.0), 0.0).x;
  return textureLod(tSurface, uv, 0.0).x + 0.019 * (1.0 - exp(-0.3 * slime));
}
void main() {
  vec3 p = position;
  float hide = uAt.w;
  if (aPart.x < 0.5 || aPart.x > 1.5) {
    // Muscle waves run along the foot, and the head sways as it feels its way.
    float t = p.x + 0.5;
    p.x += 0.012 * sin(p.x * 26.0 - uCrawl * 60.0) * (1.0 - hide);
    p.z += 0.05 * sin(uTime * 0.6) * smoothstep(0.55, 1.0, t) + 0.02 * sin(uCrawl * 14.0 + p.x * 5.0);
    if (aPart.x > 1.5) p += vec3(0.0, 0.012, 0.018 * sign(p.z)) * sin(uTime * 1.3 + p.x * 9.0 + sign(p.z)) * smoothstep(0.1, 0.3, p.y);
    p = mix(p, vec3(-0.07 + p.x * 0.22, p.y * 0.42 + 0.01, p.z * 0.62), hide);
  } else {
    p.y -= 0.075 * hide;
    p.z += 0.012 * sin(uCrawl * 14.0) * (1.0 - hide);
  }
  p *= ${LENGTH.toFixed(3)};
  float c = cos(uAt.z), s = sin(uAt.z);
  vec2 q = uAt.xy + vec2(c * p.x - s * p.z, s * p.x + c * p.z);
  // The foot follows the ground; the shell rides on its middle.
  float under = aPart.x > 0.5 && aPart.x < 1.5 ? ground(uAt.xy) + (ground(uAt.xy + 0.03 * vec2(c, s)) - ground(uAt.xy - 0.03 * vec2(c, s))) * p.x / 0.06 : ground(q);
  vP = vec3(q.x, under + p.y, q.y);
  vN = vec3(c * normal.x - s * normal.z, normal.y, s * normal.x + c * normal.z);
  vL = position;
  vPart = aPart;
  gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
}
`;

const fragment = /* glsl */ `
${common}
${lighting}
in vec3 vP, vN, vL;
in vec2 vPart;
out vec4 o;
/** Tubercles: domes with grooves between them. */
float tubercles(vec3 p) {
  vec2 q = vec2(p.x * 62.0, atan(p.z, p.y + 0.01) * 5.5), c = floor(q);
  float d = 1.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 k = c + vec2(i, j);
    d = min(d, length(k + 0.2 + 0.6 * vec2(hash21(k), hash21(k + 31.0)) - q));
  }
  return 1.0 - smoothstep(0.1, 0.75, d);
}
void main() {
  vec3 v = normalize(uCam - vP), n = normalize(vN);
  if (dot(n, v) < 0.0) n = -n;
  vec4 li = texture(tLight, vP.xz * 0.5 + 0.5);
  bool shell = vPart.x > 0.5 && vPart.x < 1.5;
  vec3 alb;
  float gloss, wrap = 0.35, wet = 0.0;
  vec3 coat = n;
  if (shell) {
    float grow = vnoise(vec2(vPart.y * 420.0, 1.0));
    float side = vL.z + 0.10 * (1.0 - exp(-0.155 * vPart.y * 19.5));
    float r = 0.146 * exp(-0.155 * vPart.y * 19.5);
    float band = side / max(r, 1e-3);
    alb = mix(vec3(0.42, 0.25, 0.09), vec3(0.56, 0.4, 0.17), grow);
    float dark = smoothstep(0.14, 0.08, abs(band - 0.5)) + smoothstep(0.1, 0.05, abs(band - 0.15)) + smoothstep(0.16, 0.1, abs(band + 0.42));
    alb = mix(alb, vec3(0.085, 0.034, 0.016), clamp(dark, 0.0, 1.0) * 0.9);
    alb *= 0.8 + 0.35 * vnoise(vL.xy * 60.0);
    gloss = 0.8;
  } else {
    // Rows of soft tubercles, darker along the back.
    float skin = tubercles(vL);
    alb = mix(vec3(0.075, 0.05, 0.034), vec3(0.3, 0.215, 0.14), smoothstep(0.0, 0.8, skin));
    alb *= 0.85 + 0.3 * vnoise3(vL * 40.0);
    alb *= mix(1.15, 0.7, smoothstep(0.04, 0.16, vL.y));
    if (vPart.x > 2.5) alb = vec3(0.01);
    vec3 dx = dFdx(vP), dy = dFdy(vP), r1 = cross(dy, n), r2 = cross(n, dx);
    float det = dot(dx, r1), high = skin * 0.0035;
    // Bumps fade out where they are finer than the pixels.
    float fine = smoothstep(0.012, 0.004, length(dx) + length(dy));
    n = normalize(abs(det) * n - sign(det) * fine * (dFdx(high) * r1 + dFdy(high) * r2) + 1e-12 * n);
    // A film of mucus lies over the bumps and evens them out.
    coat = normalize(mix(n, coat, 0.6));
    gloss = 0.6;
    wet = 1.0;
    wrap = 0.6;
  }
  float d = clamp((dot(n, uSunDir) + wrap) / (1.0 + wrap), 0.0, 1.0);
  float sun = li.r;
  float ground = mix(0.45, 1.0, smoothstep(0.0, 0.12, vL.y));
  vec3 col = alb * (uSunCol * sun * d + ambient(n) * ground + warmth(vP, n, 0.4));
  if (!shell) col += alb * vec3(1.0, 0.7, 0.45) * uSunCol * sun * 0.5 * pow(max(dot(-v, uSunDir), 0.0), 2.0);
  float f = 0.04 + 0.6 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
  col += (surroundings(reflect(-v, n)) * f * ground + uSunCol * sun * (ggx(n, v, uSunDir, 0.2) + 0.4 * ggx(n, v, uSunDir, 0.42))) * gloss;
  if (wet > 0.0) {
    float fc = 0.03 + 0.8 * pow(1.0 - max(dot(coat, v), 0.0), 4.0);
    col += surroundings(reflect(-v, coat)) * (fc + 0.05) * ground + uSunCol * sun * 1.3 * ggx(coat, v, uSunDir, 0.13);
  }
  o = vec4(col, 1.0);
}
`;

/** One snail, unhurried. It grazes on slime, leaves a wet trail, and draws in when touched. */
export class Snail {
  x = -0.02;
  z = 0.1;
  hide = 0;
  readonly mesh: THREE.Mesh;
  private heading = 2.6;
  private want = 2.6;
  private crawl = 0;
  private rest = 0;
  private shy = 0;
  private readonly at = { value: new THREE.Vector4() };
  private readonly crawled = { value: 0 };

  constructor(shared: Record<string, THREE.IUniform>, private readonly terrain: Terrain) {
    this.mesh = new THREE.Mesh(geometry(), new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: vertex, fragmentShader: fragment, side: THREE.DoubleSide, uniforms: { ...shared, uAt: this.at, uCrawl: this.crawled },
    }));
    this.mesh.frustumCulled = false;
  }

  private open(x: number, z: number): boolean {
    return Math.max(Math.abs(x), Math.abs(z)) < 0.86 && !this.terrain.isWater(x, z) && this.terrain.normal(x, z).y > 0.72;
  }

  /** `dt` in seconds: a snail does not hurry when time does. */
  update(dt: number, life: Life, warmX: number, warmZ: number, warm: number): void {
    if (warm > 0.3 && Math.hypot(warmX - this.x, warmZ - this.z) < 0.075) this.shy = 3.5;
    this.shy -= dt;
    this.hide += ((this.shy > 0 ? 1 : 0) - this.hide) * (1 - Math.exp(-dt * (this.shy > 0 ? 7 : 0.9)));
    if (this.shy <= 0 && this.hide < 0.15) {
      this.rest -= dt;
      if (this.rest < -14 - 10 * Math.random()) this.rest = 3 + 4 * Math.random();
      if (this.rest < 0) {
        if (Math.random() < dt * 0.4 && life.agents.length > 0) {
          const a = life.agents[Math.floor(Math.random() * life.agents.length)]!;
          if (Math.hypot(a.x - this.x, a.z - this.z) < 0.4) this.want = Math.atan2(a.z - this.z, a.x - this.x);
        }
        const step = 0.0085 * dt;
        // It goes around water, and around fruiting bodies.
        const ahead = (turn: number): boolean => {
          const [x, z] = [this.x + Math.cos(this.heading + turn) * 0.11, this.z + Math.sin(this.heading + turn) * 0.11];
          return this.open(x, z) && !life.fruitings.some((f) => Math.hypot(f.x - x, f.z - z) < 0.09);
        };
        if (!ahead(0)) this.want = this.heading + (ahead(0.9) ? 1.2 : ahead(-0.9) ? -1.2 : 2.4);
        this.heading += Math.max(-0.35, Math.min(0.35, Math.atan2(Math.sin(this.want - this.heading), Math.cos(this.want - this.heading)))) * dt * 0.8;
        const nx = this.x + Math.cos(this.heading) * step;
        const nz = this.z + Math.sin(this.heading) * step;
        if (this.open(nx, nz) || !this.open(this.x, this.z)) [this.x, this.z] = [nx, nz];
        this.crawl += step;
      }
    }
    this.at.value.set(this.x, this.z, this.heading, this.hide);
    this.crawled.value = this.crawl;
  }

  /** Where its mouth is. */
  get mouth(): [number, number] {
    return [this.x + Math.cos(this.heading) * LENGTH * 0.45, this.z + Math.sin(this.heading) * LENGTH * 0.45];
  }
}
