import * as THREE from 'three';

export const N = 512;
export const WATER = -0.042;

const fract = (x: number): number => x - Math.floor(x);
const h2 = (x: number, y: number): number => fract(Math.sin(x * 127.1 + y * 311.7) * 43758.5453);
const noise = (x: number, y: number): number => {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = (x - i) ** 2 * (3 - 2 * (x - i));
  const v = (y - j) ** 2 * (3 - 2 * (y - j));
  return (h2(i, j) * (1 - u) + h2(i + 1, j) * u) * (1 - v) + (h2(i, j + 1) * (1 - u) + h2(i + 1, j + 1) * u) * v;
};
const fbm = (x: number, y: number): number => {
  let s = 0;
  let a = 0.5;
  for (let k = 0; k < 5; k++) {
    s += a * noise(x, y);
    x = x * 2.03 + 11.3;
    y = y * 2.03 + 5.7;
    a *= 0.5;
  }
  return s;
};
const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

type Stone = { x: number; z: number; rx: number; rz: number; rot: number; h: number };
const stones: Stone[] = [
  { x: -0.5, z: 0.22, rx: 0.24, rz: 0.17, rot: 0.5, h: 0.2 },
  { x: -0.24, z: 0.42, rx: 0.11, rz: 0.085, rot: -0.6, h: 0.09 },
  { x: 0.7, z: -0.12, rx: 0.15, rz: 0.12, rot: 1.1, h: 0.14 },
  { x: 0.08, z: 0.76, rx: 0.1, rz: 0.075, rot: 0.2, h: 0.07 },
  { x: -0.72, z: -0.18, rx: 0.1, rz: 0.13, rot: 0.3, h: 0.1 },
  { x: 0.2, z: -0.08, rx: 0.075, rz: 0.06, rot: 0.9, h: 0.055 },
  { x: -0.86, z: 0.84, rx: 0.2, rz: 0.15, rot: 0.8, h: 0.15 },
  { x: 0.9, z: 0.78, rx: 0.13, rz: 0.18, rot: 0.2, h: 0.12 },
  { x: 0.84, z: -0.84, rx: 0.2, rz: 0.14, rot: 2.4, h: 0.17 },
  { x: -0.34, z: -0.88, rx: 0.16, rz: 0.1, rot: 0.1, h: 0.1 },
];
// The fallen branch, from end to end.
const LOG = { ax: -0.62, az: -0.52, bx: 0.52, bz: -0.44, r: 0.125 };
const POOL = { x: 0.44, z: 0.4, r: 0.25 };

export class Terrain {
  /** height, moss, stone, wood */
  readonly surface = new Float32Array(N * N * 4);
  /** food capacity, moisture, water, ambient occlusion */
  readonly habitat = new Float32Array(N * N * 4);
  readonly surfaceTexture: THREE.DataTexture;
  readonly habitatTexture: THREE.DataTexture;

  constructor(floatLinear: boolean) {
    // Food grows best in a few dozen spots, so that there is something for the veins to connect.
    const spots: { x: number; z: number; r: number; a: number }[] = [];
    for (let k = 0; spots.length < 62 && k < 4000; k++) {
      const x = h2(k, 1.7) * 2 - 1;
      const z = h2(k, 9.1) * 2 - 1;
      if (Math.hypot(x - POOL.x, z - POOL.z) < POOL.r) continue;
      if (spots.some((s) => Math.hypot(s.x - x, s.z - z) < 0.17)) continue;
      spots.push({ x, z, r: 0.03 + 0.035 * h2(k, 4.4), a: 0.6 + 0.4 * h2(k, 6.2) });
    }
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const x = ((i + 0.5) / N) * 2 - 1;
        const z = ((j + 0.5) / N) * 2 - 1;
        const rough = fbm(x * 9 + 3, z * 9);
        let y = (fbm(x * 2.2 + 7, z * 2.2 + 2) - 0.48) * 0.17 + (rough - 0.48) * 0.022;
        let stone = 0;
        let wood = 0;
        const pd = Math.hypot(x - POOL.x, (z - POOL.z) * 1.15) / (POOL.r * (0.85 + 0.35 * fbm(x * 4, z * 4 + 9)));
        y = y * smooth(0.6, 1.5, pd) - 0.1 * (1 - smooth(0.25, 1.15, pd));
        for (const s of stones) {
          const c = Math.cos(s.rot);
          const n = Math.sin(s.rot);
          const u = ((x - s.x) * c + (z - s.z) * n) / s.rx;
          const v = (-(x - s.x) * n + (z - s.z) * c) / s.rz;
          const d = u * u + v * v + (fbm(x * 7 + s.x * 9, z * 7) - 0.48) * 0.55;
          if (d >= 1) continue;
          const top = s.h * (1 - Math.max(0, d) ** 1.35) ** 0.92 + (fbm(x * 22, z * 22) - 0.48) * 0.018 - 0.01;
          if (top > y) {
            stone = Math.max(stone, smooth(0, 0.014, top - y));
            y = top;
          }
        }
        {
          const dx = LOG.bx - LOG.ax;
          const dz = LOG.bz - LOG.az;
          const len = Math.hypot(dx, dz);
          const t = ((x - LOG.ax) * dx + (z - LOG.az) * dz) / (len * len);
          const across = ((x - LOG.ax) * dz - (z - LOG.az) * dx) / len;
          const r = LOG.r * (1.05 - 0.28 * t) + (noise(t * 9, 3) - 0.5) * 0.02;
          const bark = Math.abs(noise(across * 55, t * 5 + 3) - 0.5) * 0.024 + (fbm(across * 30, t * 12) - 0.5) * 0.012;
          const ends = smooth(-0.004, 0.012, t) * smooth(1.004, 0.985, t);
          const q = Math.abs(across) / r;
          if (q < 1 && ends > 0) {
            const top = 0.022 + r * (1 - q * q) ** 0.72 * 1.0 + bark;
            const lifted = y + (top - y) * ends;
            if (lifted > y) {
              wood = smooth(0, 0.02, lifted - y);
              y = lifted;
              stone *= 1 - wood;
            }
          }
        }
        const water = smooth(WATER + 0.004, WATER - 0.006, y);
        const mossy = smooth(0.4, 0.56, fbm(x * 3.4 + 20, z * 3.4 + 4) + 0.06);
        const moss =
          mossy * (1 - water) * smooth(WATER, WATER + 0.03, y) * (1 - 0.86 * stone) * (1 - 0.8 * wood * smooth(0.42, 0.3, rough));
        let food = 0.07 + 0.08 * moss + 0.1 * wood;
        for (const s of spots) {
          const d = Math.hypot(x - s.x, z - s.z) / s.r;
          if (d < 2.4) food += s.a * Math.exp(-d * d * 1.3);
        }
        const k = (j * N + i) * 4;
        this.surface.set([y, moss, stone, wood], k);
        this.habitat.set([Math.min(1, food) * (1 - water) * (1 - 0.35 * stone), smooth(0.8, 0, pd - 0.9), water, 1], k);
      }
    }
    this.occlude();
    this.surfaceTexture = this.upload(this.surface, floatLinear);
    this.habitatTexture = this.upload(this.habitat, floatLinear);
  }

  private occlude(): void {
    const at = (i: number, j: number): number =>
      this.surface[(Math.min(N - 1, Math.max(0, j)) * N + Math.min(N - 1, Math.max(0, i))) * 4]!;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const y = at(i, j);
        let sum = 0;
        for (let a = 0; a < 8; a++) {
          const c = Math.cos((a * Math.PI) / 4);
          const s = Math.sin((a * Math.PI) / 4);
          let steep = 0;
          for (const d of [3, 8, 18]) {
            steep = Math.max(steep, (at(Math.round(i + c * d), Math.round(j + s * d)) - y) / ((d * 2) / N));
          }
          sum += 1 - steep / Math.hypot(1, steep);
        }
        this.habitat[(j * N + i) * 4 + 3] = sum / 8;
      }
    }
  }

  private upload(data: Float32Array, floatLinear: boolean): THREE.DataTexture {
    const texture = floatLinear
      ? new THREE.DataTexture(data as Float32Array<ArrayBuffer>, N, N, THREE.RGBAFormat, THREE.FloatType)
      : new THREE.DataTexture(Uint16Array.from(data, (v) => THREE.DataUtils.toHalfFloat(v)), N, N, THREE.RGBAFormat, THREE.HalfFloatType);
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.wrapS = texture.wrapT = THREE.MirroredRepeatWrapping;
    texture.needsUpdate = true;
    return texture;
  }

  private read(from: Float32Array, x: number, z: number, channel: number): number {
    const u = Math.min(N - 1.001, Math.max(0, (x * 0.5 + 0.5) * N - 0.5));
    const v = Math.min(N - 1.001, Math.max(0, (z * 0.5 + 0.5) * N - 0.5));
    const i = Math.floor(u);
    const j = Math.floor(v);
    const a = u - i;
    const b = v - j;
    const g = (p: number, q: number): number => from[(q * N + p) * 4 + channel]!;
    return (g(i, j) * (1 - a) + g(i + 1, j) * a) * (1 - b) + (g(i, j + 1) * (1 - a) + g(i + 1, j + 1) * a) * b;
  }

  height(x: number, z: number): number {
    return this.read(this.surface, x, z, 0);
  }
  moss(x: number, z: number): number {
    return this.read(this.surface, x, z, 1);
  }
  wood(x: number, z: number): number {
    return this.read(this.surface, x, z, 3);
  }
  isWater(x: number, z: number): boolean {
    return this.read(this.habitat, x, z, 2) > 0.3;
  }
  normal(x: number, z: number): THREE.Vector3 {
    const e = 0.008;
    return new THREE.Vector3(
      this.height(x - e, z) - this.height(x + e, z),
      2 * e,
      this.height(x, z - e) - this.height(x, z + e),
    ).normalize();
  }

  /** Where a ray meets the ground, or null outside the living patch. */
  hit(ray: THREE.Ray): THREE.Vector3 | null {
    const p = new THREE.Vector3();
    const { origin: o, direction: d } = ray;
    if (d.y >= 0) return null;
    let t = (0.32 - o.y) / d.y;
    const end = (-0.12 - o.y) / d.y;
    if (t < 0) t = 0;
    for (; t < end; t += 0.006) {
      ray.at(t, p);
      if (Math.max(Math.abs(p.x), Math.abs(p.z)) > 0.995) continue;
      if (p.y <= Math.max(WATER, this.height(p.x, p.z))) return p;
    }
    return null;
  }
}
