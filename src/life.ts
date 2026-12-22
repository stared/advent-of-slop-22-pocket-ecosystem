import { type Agent, BINS, GATHER, type Sim, DROP } from './sim';
import { type Genome, NAMES, TAU, genus } from './strains';
import { type Terrain, WATER } from './terrain';

/** A fruiting body cluster: sporangia of one strain, from the first pale bulge to the empty stalks. */
export type Fruiting = {
  genome: Genome;
  genus: number;
  x: number;
  z: number;
  age: number;
  burst: boolean;
  heads: { x: number; y: number; z: number; size: number; turn: number; lean: number; delay: number }[];
};
export type Spore = { x: number; y: number; z: number; tx: number; tz: number; age: number; life: number; genome: Genome; fertile: boolean; seed: number; sown?: boolean };

export const RIPE = 620;
export const BURST = 1150;
export const GONE = 1750;
const HEADS = [16, 20, 26, 9, 30, 24, 34, 22];
const between = (a: number, b: number): number => a + Math.random() * (b - a);
const near = (a: number, b: number): number => Math.cos(a - b);
const genes = ['sensorAngle', 'turn', 'reach', 'speed', 'aggression', 'appetite', 'patience'] as const;

/** The build of a genus, which its strains vary around. Keep in step with `unlike` in sim.ts. */
const build = (h: number): Pick<Genome, 'speed' | 'appetite' | 'reach' | 'aggression'> => ({
  speed: 0.5 + 0.35 * Math.cos(h * 3), appetite: 0.65 + 0.15 * Math.sin(h * 2), reach: 0.5 + 0.35 * Math.sin(h * 3 + 1),
  aggression: 0.27 + 0.17 * Math.cos(h - 3.0),
});

export const randomGenome = (tag: number): Genome => {
  const own = build(tag);
  const vary = (v: number): number => Math.min(1, Math.max(0, v + between(-0.12, 0.12)));
  return {
    sensorAngle: between(0.1, 0.6), turn: between(0.2, 0.8), reach: vary(own.reach), speed: vary(own.speed),
    tag: ((tag % TAU) + TAU) % TAU, aggression: vary(own.aggression), appetite: vary(own.appetite), patience: between(0.2, 0.6),
  };
};

/** Spores hatch into amoebae, which mate in pairs: each gene comes from one parent or the other. */
const mate = (a: Genome, b: Genome): Genome => {
  const child = { ...a };
  for (const g of genes) if (Math.random() < 0.5) child[g] = b[g];
  return child;
};

type Summary = { count: number; generation: number; genera: number[]; genes: number[] };
// Patience is left out: it only ever falls, as sharing food takes away the reward for waiting.
const DRIFT: [keyof Genome, string, string][] = [
  ['speed', 'quicker', 'slower'], ['aggression', 'fiercer', 'more peaceful'], ['appetite', 'hungrier', 'more sparing'],
  ['reach', 'more far-sighted', 'closer-knit'], ['turn', 'more winding', 'straighter'],
];

/** Where a kind is. A fixed one stays there, others follow the slime. */
export type Place = { x: number; z: number; genus: number; fixed?: boolean };

export class Life {
  readonly fruitings: Fruiting[] = [];
  readonly spores: Spore[] = [];
  readonly history: Float32Array[] = [];
  agents: Agent[] = [];
  share = 0;
  generation = 0;
  /** Mean and spread of speed, aggression, appetite and reach in the patch now. */
  readonly mean: [number, number, number, number] = [0.5, 0.25, 0.5, 0.4];
  readonly spread: [number, number, number, number] = [0.2, 0.2, 0.2, 0.2];
  /** What changed in the patch, in a sentence. */
  onNews: (text: string, places: Place[]) => void = () => {};
  /** Whether a place can be seen now. */
  inView: (x: number, z: number) => boolean = () => true;
  onEvent: (kind: 'fruit' | 'burst' | 'land', tag: number, x: number) => void = () => {};
  private bank: Genome[] = [];
  private gathers: { x: number; z: number; tag: number; left: number; apart?: boolean }[] = [];
  private nextDrop = 300;
  private seen = 0;
  private readonly held = new Float32Array(8).fill(0.125);
  /** Sown by hand but not yet counted, fading as the census catches up. */
  private readonly handful = new Float32Array(8);
  private readonly gone = new Array<boolean>(8).fill(false);
  /** Genera that were rare when sown by hand, and are still to make their way. */
  private readonly sown = new Set<number>();
  /** The genus that died out last. */
  private offered = -1;
  private leader = -1;
  // The opening is for looking.
  private quiet = performance.now() + 32_000;
  /** Time that passed outside the bubble since the last look, in steps. */
  private elapsed = 24;
  private nextSplit = 12;
  private nextRunner = 8;
  /** Single veins on their way to new ground. */
  private runners: { x: number; z: number; tx: number; tz: number; heading: number; laid: number; genome: Genome; genus: number; fixed: boolean }[] = [];
  /** How hard it rains, 0..1. */
  rain = 0;
  private stride = 1;

  constructor(private readonly sim: Sim, private readonly terrain: Terrain) {
    // The first inoculum: eight strains, one of each colour, around the dish.
    for (let k = 0; k < 8; k++) {
      const [x, z] = this.land((k / 8) * TAU + 0.3, k % 2 === 0 ? 0.68 : 0.34);
      const genome = randomGenome((k / 8) * TAU * 3 + 0.02);
      // Cushions grow slowly, so they begin with more.
      this.sim.sow({ x, z, r: 0.05, chance: genus(genome.tag) === 3 ? 0.003 : 0.0011, genome }, 12);
      this.bank.push(genome);
    }
  }

  private land(angle?: number, radius = 0): [number, number] {
    if (angle === undefined) {
      for (let k = 0; k < 40; k++) {
        const [x, z] = [between(-0.95, 0.95), between(-0.95, 0.95)];
        if (!this.terrain.isWater(x, z)) return [x, z];
      }
      return [0, 0];
    }
    for (let k = 0; k < 40; k++) {
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      if (!this.terrain.isWater(x, z)) return [x, z];
      angle += 0.2;
    }
    return [0, 0];
  }

  /** Slots are finite, so a wanted number of newborns is a chance per empty slot. */
  private germinate(genome: Genome, x: number, z: number, wanted: number): void {
    // One bad number would spread through the whole patch.
    if (!Number.isFinite(x + z)) return;
    const empty = Math.max(1000, (1 - this.share) * this.sim.side ** 2);
    this.sim.sow({ x, z, r: 0.014, chance: Math.min(0.05, wanted / empty / 10), genome }, 10);
  }

  /** The thickest colony of a genus, of those that pass a test, or null. */
  colony(k: number, fits: (x: number, z: number) => boolean = () => true): Place | null {
    const kin = this.agents.filter((a) => genus(a.tag) === k);
    let best: Agent | null = null;
    let most = 0;
    for (const a of kin) {
      if (!fits(a.x, a.z)) continue;
      const n = kin.reduce((c, b) => c + (Math.abs(a.x - b.x) < 0.06 && Math.abs(a.z - b.z) < 0.06 ? 1 : 0), 0);
      if (n > most) [most, best] = [n, a];
    }
    return best === null ? null : { x: best.x, z: best.z, genus: k };
  }

  /** The nearest body of a genus around a place, or null when it has left. */
  nearest(k: number, x: number, z: number): { x: number; z: number } | null {
    const kin = this.agents.filter((a) => genus(a.tag) === k && Math.hypot(a.x - x, a.z - z) < 0.16);
    const close = kin.map((a) => ({ a, d: Math.hypot(a.x - x, a.z - z) - 0.012 * kin.filter((b) => Math.hypot(a.x - b.x, a.z - b.z) < 0.03).length })).sort((p, q) => p.d - q.d);
    return close[0]?.a ?? null;
  }

  /** The share of each genus, smoothed. */
  get shares(): Float32Array { return this.held; }

  /** Where strangers press on each other most, near the middle of the patch, or null at peace. */
  front(): Agent | null {
    const near = this.agents.filter((a) => Math.hypot(a.x, a.z) < 0.6 && this.inView(a.x, a.z));
    let best: Agent | null = null;
    let most = 2;
    for (const a of near) {
      let foes = 0;
      for (const b of near) if (Math.abs(a.x - b.x) < 0.035 && Math.abs(a.z - b.z) < 0.035 && Math.cos(a.tag - b.tag) < 0.3) foes++;
      if (foes > most) [most, best] = [foes, a];
    }
    return best;
  }

  /** What lives around a place, to compare with later. */
  private around(agents: Agent[], x: number, z: number, radius: number): Summary {
    const near = agents.filter((a) => Math.hypot(a.x - x, a.z - z) < radius);
    const n = Math.max(1, near.length);
    const genera = new Array<number>(8).fill(0);
    for (const a of near) genera[genus(a.tag)]! += 1 / n;
    return { count: near.length, generation: near.reduce((s, a) => s + a.generation, 0) / n, genera, genes: DRIFT.map(([gene]) => near.reduce((s, a) => s + a[gene], 0) / n) };
  }

  /** What time did in the bubble since the patch was as in `then`, or null when too little of it has passed. */
  since(then: Agent[], x: number, z: number, radius: number): { text: string; places: Place[] } | null {
    const [was, now] = [this.around(then, x, z, radius), this.around(this.agents, x, z, radius)];
    const passed = Math.round(now.generation - was.generation);
    const change = now.genera.map((v, k) => v - was.genera[k]!);
    const up = change.indexOf(Math.max(...change));
    const down = change.indexOf(Math.min(...change));
    const drift = DRIFT.map(([, more, less], k) => ({ d: now.genes[k]! - was.genes[k]!, more, less })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d))[0]!;
    const who = now.genera.indexOf(Math.max(...now.genera));
    if (now.genera[who] === 0) return null;
    this.quiet = performance.now() + 16_000;
    const inside = (k: number): Place[] => {
      const at = this.colony(k, (px, pz) => Math.hypot(px - x, pz - z) < radius);
      return at === null || !this.inView(at.x, at.z) ? [] : [at];
    };
    if (was.count < 8) return { text: `Time ran ahead inside the bubble. ${NAMES[who]} has moved in.`, places: inside(who) };
    const span = passed >= 2 ? `${passed} generations passed inside the bubble` : 'Time ran ahead inside the bubble';
    if (change[up]! > 0.12 && change[down]! < -0.12) return { text: `${span}. ${NAMES[up]} took ground from ${NAMES[down]}.`, places: [...inside(up), ...inside(down)] };
    if (passed >= 2 && Math.abs(drift.d) > 0.05) return { text: `${span}. Slime there grew ${drift.d > 0 ? drift.more : drift.less}.`, places: [] };
    return { text: `${span}. ${NAMES[who]} still holds it.`, places: inside(who) };
  }

  /** Reads the population every so often: strains, history, and where to fruit. */
  observe(agents: Agent[], share: number): void {
    // What happens here and there keeps the pace of the patch, not of the bubble.
    const part = Math.min(1, this.elapsed / 24);
    // What keeps the rare alive must not fall behind the race in the bubble.
    const guard = Math.max(part, 0.6);
    this.elapsed = 0;
    this.agents = agents;
    this.share = share;
    const crowd = Math.min(1, Math.max(0, (share - 0.45) / 0.3));
    this.sim.lean = 1 - 0.85 * crowd * crowd * (3 - 2 * crowd);
    const bins = new Float32Array(48);
    let generation = 0;
    for (const a of agents) {
      bins[Math.floor((a.tag / TAU) * 48) % 48]! += 1;
      generation += a.generation;
    }
    const n = Math.max(1, agents.length);
    (['speed', 'aggression', 'appetite', 'reach'] as const).forEach((gene, k) => {
      const mean = agents.reduce((s, a) => s + a[gene], 0) / n;
      const spread = Math.sqrt(agents.reduce((s, a) => s + (a[gene] - mean) ** 2, 0) / n);
      this.mean[k]! += (mean - this.mean[k]!) * 0.1;
      this.spread[k]! += (Math.max(0.05, spread) - this.spread[k]!) * 0.1;
    });
    this.generation = generation / n;
    for (let k = 0; k < 48; k++) bins[k]! /= n;
    // The whole history stays, at half the detail each time it fills up.
    if (this.seen++ % this.stride === 0) this.history.push(bins);
    if (this.history.length > 720) {
      for (let k = 0; k < 360; k++) this.history[k] = this.history[k * 2]!;
      this.history.length = 360;
      this.stride *= 2;
    }
    this.chronicle(agents, n);
    // A parasite follows whoever is most common, and the rare are left alone.
    for (let k = 0; k < BINS; k++) {
      let near = 0;
      for (let d = -1; d < 4; d++) near += bins[(k * 3 + d + 48) % 48]!;
      const target = Math.max(0, near - 0.16) * 8;
      this.sim.blight[k]! += (target - this.sim.blight[k]!) * 0.02 * guard;
    }

    const young = this.fruitings.filter((f) => f.age < RIPE).length;
    if (young < 5 && this.fruitings.length < 26) {
      const hungry = agents.filter((a) => a.hunger > 0.55);
      for (let tries = 0; tries < 12 && hungry.length > 0; tries++) {
        const a = hungry[Math.floor(Math.random() * hungry.length)]!;
        const kin = hungry.filter((b) => Math.hypot(a.x - b.x, a.z - b.z) < 0.11 && near(a.tag, b.tag) > 0.8);
        if (Math.random() > this.sim.flow(a.x, a.z) || kin.length < 6 || this.fruitings.some((f) => Math.hypot(f.x - a.x, f.z - a.z) < 0.16)) continue;
        this.fruit(a, kin);
        break;
      }
    }
    this.nextRunner -= part;
    this.nextSplit -= part;
    if (this.nextRunner < 0) {
      this.nextRunner = between(14, 26);
      this.run(0);
    }
    if (this.rain > 0.5 && Math.random() < 0.12 * part && this.spores.length < 600) this.shed(6);
    if (this.nextSplit < 0) {
      this.nextSplit = between(16, 30);
      const k = Math.random() < 0.65 ? 3 : 1;
      if (this.held[k]! > 0.06) {
        const at = this.split(k);
        if (at !== null && performance.now() > this.quiet) this.tell(`${NAMES[k]} is pinching in two.`, [at]);
      }
    }
    // A wind-blown stranger, when the dish has grown too uniform or too empty.
    const diversity = 1 / bins.reduce((s, v) => s + v * v, 1e-6);
    if (this.spores.length < 200 && Math.random() < guard && (Math.random() < 0.012 || (this.held.some((v) => v < 0.02) && Math.random() < 0.05) || (diversity < 3.5 && Math.random() < 0.08) || (share < 0.05 && Math.random() < 0.5))) {
      // Mostly of a kind that is missing here.
      const genome = randomGenome(((Math.random() < 0.8 ? this.held.indexOf(Math.min(...this.held)) : Math.floor(Math.random() * 8)) / 8) * TAU);
      const [tx, tz] = this.land();
      this.spores.push({ x: -1.1, y: 0.7, z: between(-0.6, 0.6), tx, tz, age: 0, life: 260, genome, fertile: true, seed: Math.random() * 9 });
    }
  }

  private chronicle(agents: Agent[], n: number): void {
    const now = new Float32Array(8);
    for (const a of agents) now[genus(a.tag)]! += 1 / n;
    for (let k = 0; k < 8; k++) {
      this.held[k]! += (now[k]! - this.held[k]!) * 0.08;
      this.handful[k]! *= 0.92;
    }
    if (performance.now() < this.quiet) return;
    for (const k of this.sown) {
      if (this.held[k]! < 0.14) continue;
      if (!this.tell(`The ${NAMES[k]} you sowed has made it: now ${Math.round(this.held[k]! * 100)}% of all slime.`, [k])) continue;
      this.sown.delete(k);
      this.gone[k] = false;
      return;
    }
    for (let k = 0; k < 8; k++) {
      const share = this.held[k]!;
      if (!this.gone[k] && share < 0.004) {
        this.gone[k] = true;
        this.offered = k;
        this.tell(`${NAMES[k]} has died out. ${matchMedia('(pointer: coarse)').matches ? 'Tap' : 'Click'} the ground to sow it again.`, []);
        return;
      }
      if (this.gone[k] && share > 0.03) {
        this.gone[k] = false;
        if (this.tell(`${NAMES[k]} is back, grown from a spore.`, [k])) return;
      }
    }
    const lead = this.held.indexOf(Math.max(...this.held));
    if (lead !== this.leader && this.held[lead]! > 0.24) {
      const before = this.leader;
      if (before < 0) this.leader = lead;
      else if (this.tell(`${NAMES[lead]} is now the most common, ahead of ${NAMES[before]}.`, [lead])) {
        this.leader = lead;
        return;
      }
    }
    if (Math.random() < 0.05) {
      const a = this.front();
      const near = a === null ? [] : agents.filter((b) => Math.hypot(a.x - b.x, a.z - b.z) < 0.12);
      // Each side stands for itself in the middle of its own, and the news needs enough of both.
      const sides = [...new Set(near.map((b) => genus(b.tag)))].map((k) => near.filter((b) => genus(b.tag) === k)).sort((p, q) => q.length - p.length).slice(0, 2);
      if (sides.length === 2 && sides[1]!.length > 4) {
        const mean = (side: Agent[], gene: 'x' | 'z' | 'aggression'): number => side.reduce((c, b) => c + b[gene], 0) / side.length;
        sides.sort((p, q) => mean(q, 'aggression') - mean(p, 'aggression'));
        const [strong, weak] = sides.map((side) => {
          const [mx, mz] = [mean(side, 'x'), mean(side, 'z')];
          // On its body, not in a bend beside it.
          const at = side.reduce((best, b) => (Math.hypot(b.x - mx, b.z - mz) < Math.hypot(best.x - mx, best.z - mz) ? b : best));
          return { x: at.x, z: at.z, genus: genus(at.tag) };
        }) as [Place, Place];
        const how = sides[0]!.length > sides[1]!.length * 2 ? 'is overrunning' : sides[1]!.length > sides[0]!.length * 1.5 ? 'is outnumbered, but attacks' : 'is attacking';
        this.tell(`${NAMES[strong.genus]} ${how} ${NAMES[weak.genus]}.`, [strong, weak]);
        return;
      }
    }
    const folds = agents.filter((a) => genus(a.tag) === 7);
    if (Math.random() < 0.04 && folds.length > 60 && folds.filter((a) => a.energy < 0.24).length > folds.length * 0.5) this.tell('Olive fold has run out of food and fallen asleep.', [7]);
  }

  /** Says something, but only about what can be seen now. A genus stands for its thickest colony in view. */
  private tell(text: string, about: (number | Place)[]): boolean {
    const places = about.map((a) => (typeof a === 'number' ? this.colony(a, this.inView) : this.inView(a.x, a.z) ? a : null)).filter((a) => a !== null);
    if (places.length < about.length) return false;
    this.quiet = performance.now() + 22_000;
    this.onNews(text, places);
    return true;
  }

  /** A large colony pinches in two: its halves are drawn apart until nothing joins them. */
  split(k: number): Place | null {
    const at = this.colony(k, this.inView) ?? this.colony(k);
    if (at === null || this.gathers.length > GATHER - 2) return null;
    // A small one would not live through it.
    if (this.agents.filter((a) => genus(a.tag) === k && Math.hypot(a.x - at.x, a.z - at.z) < 0.08).length < 14) return null;
    const an = Math.random() * TAU;
    for (const side of [1, -1]) this.gathers.push({ x: at.x + side * 0.1 * Math.cos(an), z: at.z + side * 0.1 * Math.sin(an), tag: (k / 8) * TAU, left: 190, apart: true });
    return at;
  }

  /** A colony sends a single vein to ground where there is no slime. */
  run(k: number): Place | null {
    const at = this.colony(k, this.inView) ?? this.colony(k);
    if (at === null || this.held[k]! < 0.02) return null;
    const parent = this.agents.find((a) => a.x === at.x && a.z === at.z)!;
    let free: [number, number] | null = null;
    let fewest = 14;
    for (let tries = 0; tries < 16; tries++) {
      const an = Math.random() * TAU;
      const far = between(0.26, 0.42);
      const [x, z] = [at.x + Math.cos(an) * far, at.z + Math.sin(an) * far];
      if (Math.max(Math.abs(x), Math.abs(z)) > 0.93 || this.terrain.isWater(x, z) || this.terrain.isWater((x + at.x) / 2, (z + at.z) / 2)) continue;
      const crowd = this.agents.reduce((c, a) => c + (Math.hypot(a.x - x, a.z - z) < 0.1 ? 1 : 0), 0);
      if (crowd < fewest) [fewest, free] = [crowd, [x, z]];
    }
    if (free === null) return null;
    const runner = { fixed: true, genus: k, x: at.x, z: at.z, tx: free[0], tz: free[1], heading: Math.atan2(free[1] - at.z, free[0] - at.x) + between(-0.7, 0.7), laid: 0, genome: { ...parent } };
    this.runners.push(runner);
    if (performance.now() > this.quiet) this.tell(`${NAMES[k]} sends out a single vein to look for new ground. Follow its tip.`, [runner]);
    return at;
  }

  /** Spores straight from a living body, without fruit or mating. */
  shed(k: number): Place | null {
    const at = this.colony(k, this.inView) ?? this.colony(k);
    if (at === null) return null;
    const body = this.agents.filter((a) => genus(a.tag) === k && Math.hypot(a.x - at.x, a.z - at.z) < 0.16);
    for (let n = 0; n < 36; n++) {
      const a = body[Math.floor(Math.random() * body.length)]!;
      const an = Math.random() * TAU;
      const r = between(0.1, 0.4);
      const [tx, tz] = [Math.min(0.95, Math.max(-0.95, a.x + Math.cos(an) * r)), Math.min(0.95, Math.max(-0.95, a.z + Math.sin(an) * r))];
      this.spores.push({ x: a.x, z: a.z, y: this.terrain.height(a.x, a.z) + 0.015, tx, tz, age: -n * 2, life: between(150, 300), genome: { ...a }, fertile: n < 2 && !this.terrain.isWater(tx, tz), seed: Math.random() * 99 });
    }
    if (performance.now() > this.quiet) this.tell(`${NAMES[k]} sheds spores into the rain, straight from its living body.`, [at]);
    return at;
  }

  private fruit(a: Agent, kin: Agent[]): void {
    let x = 0;
    let z = 0;
    for (const k of kin) {
      x += k.x / kin.length;
      z += k.z / kin.length;
    }
    if (this.terrain.isWater(x, z)) return;
    const kind = genus(a.tag);
    const heads: Fruiting['heads'] = [];
    const count = HEADS[kind]!;
    for (let k = 0; heads.length < count && k < count * 6; k++) {
      const r = 0.058 * Math.sqrt(Math.random());
      const an = Math.random() * TAU;
      const hx = x + Math.cos(an) * r;
      const hz = z + Math.sin(an) * r;
      const gap = kind === 3 ? 0.017 : 0.0075;
      if (Math.max(Math.abs(hx), Math.abs(hz)) > 0.98 || this.terrain.isWater(hx, hz)) continue;
      if (heads.some((h) => Math.hypot(h.x - hx, h.z - hz) < gap)) continue;
      heads.push({ x: hx, z: hz, y: this.terrain.height(hx, hz), size: between(0.7, 1.15) * (1.1 - r * 5), turn: Math.atan2(hz - z, hx - x), lean: r * 4 + between(0, 0.12), delay: between(0, 180) });
    }
    if (heads.length < 4) return;
    this.fruitings.push({ genome: { ...a }, genus: kind, x, z, age: 0, burst: false, heads });
    this.gathers.push({ x, z, tag: a.tag, left: 300 });
    this.onEvent('fruit', a.tag, x);
    if (performance.now() > this.quiet ) this.tell(`${NAMES[kind]} is starving here, so it gathers to climb and fruit.`, [{ x, z, genus: kind, fixed: true }]);
  }

  private burst(f: Fruiting): void {
    f.burst = true;
    this.bank.push(f.genome);
    if (this.bank.length > 14) this.bank.shift();
    for (let k = 0; k < 70 && this.spores.length < 900; k++) {
      const h = f.heads[k % f.heads.length]!;
      const [tx, tz] = this.land();
      const fertile = k < 4;
      const other = this.bank[Math.floor(Math.random() * this.bank.length)]!;
      this.spores.push({
        x: h.x + between(-0.01, 0.01), y: h.y + between(0.03, 0.07), z: h.z + between(-0.01, 0.01), tx, tz, age: -k * 1.5,
        life: between(260, 620), genome: fertile && Math.random() < 0.6 ? mate(f.genome, other) : f.genome, fertile, seed: Math.random() * 99,
      });
    }
    this.onEvent('burst', f.genome.tag, f.x);
    if (performance.now() > this.quiet ) this.tell(`${NAMES[f.genus]} has burst. Its spores drift off to mate and start new colonies.`, [{ x: f.x, z: f.z, genus: f.genus, fixed: true }]);
  }

  /** Sows spores by hand, of the genus that is rarest now. Returns its tag, or null over water. */
  plant(x: number, z: number): number | null {
    if (this.terrain.isWater(x, z)) return null;
    const seen = Array.from(this.held, (v, k) => v + this.handful[k]!);
    // First the one that the news has just offered.
    const rare = this.gone[this.offered] && this.handful[this.offered]! < 0.01 ? this.offered : seen.indexOf(Math.min(...seen));
    // Sown again before it shows in the census, the next one is another.
    this.handful[rare]! += 0.05;
    // Remembered while it is rare, to tell when it has made its way.
    if (this.held[rare]! < 0.06) this.sown.add(rare);
    const genome = randomGenome(((rare + between(-0.15, 0.15)) / 8) * TAU);
    const y = Math.max(WATER, this.terrain.height(x, z));
    for (let k = 0; k < 120; k++) {
      const r = 0.075 * Math.sqrt(Math.random());
      const an = Math.random() * TAU;
      const [tx, tz] = [x + Math.cos(an) * r, z + Math.sin(an) * r];
      this.spores.push({
        x: x + (tx - x) * 0.5, z: z + (tz - z) * 0.5, y: y + between(0.03, 0.12), tx: k === 0 ? x : tx, tz: k === 0 ? z : tz,
        age: -k * 0.12, life: between(45, 125), genome, fertile: k === 0, seed: Math.random() * 99, sown: true,
      });
    }
    return genome.tag;
  }

  /** `dt` is in simulation steps, and `flow` tells which part of it passes at a place. */
  update(all: number, warmX: number, warmZ: number, warm: number, flow: (x: number, z: number) => number = () => 1): void {
    let dt = all;
    for (const f of this.fruitings) {
      dt = all * flow(f.x, f.z);
      f.age += dt * (1 + 1.5 * warm * Math.exp(-((f.x - warmX) ** 2 + (f.z - warmZ) ** 2) / 0.04));
      if (!f.burst && f.age > BURST) this.burst(f);
    }
    for (let k = this.fruitings.length - 1; k >= 0; k--) if (this.fruitings[k]!.age > GONE) this.fruitings.splice(k, 1);

    for (const g of this.gathers) g.left -= all * flow(g.x, g.z);
    this.gathers = this.gathers.filter((g) => g.left > 0).slice(-GATHER);
    for (let k = 0; k < GATHER; k++) {
      const g = this.gathers[k];
      this.sim.gather[k]!.set(g?.x ?? 0, g?.z ?? 0, g?.tag ?? 0, g === undefined ? 0 : g.apart ? -0.1 : 0.13);
    }

    for (let k = this.spores.length - 1; k >= 0; k--) {
      const s = this.spores[k]!;
      dt = all * flow(s.x, s.z);
      s.age += dt;
      if (s.age < 0) continue;
      const t = s.age / s.life;
      const pull = dt * 0.012 * t;
      s.x += (s.tx - s.x) * pull + dt * 0.0011 * Math.sin(s.age * 0.021 + s.seed) * (1 - t);
      s.z += (s.tz - s.z) * pull + dt * 0.0011 * Math.cos(s.age * 0.017 + s.seed * 2) * (1 - t);
      const ground = Math.max(WATER, this.terrain.height(s.x, s.z));
      const lift = 0.42 * Math.sin(Math.PI * Math.min(1, t) ** 0.7) * (0.5 + 0.5 * Math.abs(Math.sin(s.seed)));
      s.y += (ground + 0.004 + (s.sown ? 0 : lift) - s.y) * Math.min(1, 0.03 * dt);
      if (t < 1) continue;
      // Sown by hand, they come with crumbs, as growers sow Physarum on oat flakes.
      if (s.sown) this.sim.drop[1 + Math.floor(Math.random() * (DROP - 1))]!.set(s.x, s.z, 0.045, 0.5);
      if (s.fertile) {
        this.germinate(s.genome, s.x, s.z, s.sown ? 700 : 300);
        this.onEvent('land', s.genome.tag, s.x);
      }
      this.spores.splice(k, 1);
    }

    dt = all * flow(warmX, warmZ);
    // Bacteria thrive in the warmth, and slime comes for them.
    if (warm > 0.2 && Math.random() < 0.12 * dt) this.sim.drop[0]!.set(warmX, warmZ, 0.05, 0.09 * warm);

    this.runners = this.runners.filter((r) => {
      const own = all * flow(r.x, r.z);
      const want = Math.atan2(r.tz - r.z, r.tx - r.x);
      r.heading += Math.sin(want - r.heading) * 0.03 * own + (Math.random() - 0.5) * 0.12 * Math.sqrt(own);
      r.x += Math.cos(r.heading) * 0.0021 * own;
      r.z += Math.sin(r.heading) * 0.0021 * own;
      r.laid += own;
      const there = Math.hypot(r.tx - r.x, r.tz - r.z) < 0.03;
      if (r.laid > 5 || there) {
        r.laid = 0;
        // At its end it finds something to eat, and settles.
        this.germinate(r.genome, r.x, r.z, there ? 400 : 90);
        if (there) this.sim.drop[1 + Math.floor(Math.random() * (DROP - 1))]!.set(r.x, r.z, 0.05, 0.6);
      }
      return !there && !this.terrain.isWater(r.x, r.z);
    });

    this.elapsed += all * flow(9, 9);
    this.nextDrop -= all * flow(9, 9);
    if (this.nextDrop < 0) {
      this.nextDrop = between(160, 420);
      const [x, z] = this.land();
      this.sim.drop[1 + Math.floor(Math.random() * (DROP - 1))]!.set(x, z, between(0.02, 0.05), 1.3);
    }
  }
}
