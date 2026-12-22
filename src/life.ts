import { type Agent, BINS, GATHER, GRAZE, type Sim, DROP } from './sim';
import { GENERA, type Genome, TAU, genus } from './strains';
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
export type Springtail = { x: number; z: number; y: number; heading: number; walk: number; hop: number; hx: number; hz: number; meal: number; cargo: Genome | null };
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

export type Snapshot = { generation: number; genera: number[]; genes: number[] };
// Patience is left out: it only ever falls, as sharing food takes away the reward for waiting.
const DRIFT: [keyof Genome, string, string][] = [
  ['speed', 'quicker', 'slower'], ['aggression', 'fiercer', 'more peaceful'], ['appetite', 'hungrier', 'more sparing'],
  ['reach', 'more far-sighted', 'closer-knit'], ['turn', 'more winding', 'straighter'],
];

export class Life {
  readonly fruitings: Fruiting[] = [];
  readonly springtails: Springtail[] = [];
  readonly spores: Spore[] = [];
  readonly history: Float32Array[] = [];
  agents: Agent[] = [];
  share = 0;
  generation = 0;
  /** Mean and spread of speed, aggression, appetite and reach in the patch now. */
  readonly mean: [number, number, number, number] = [0.5, 0.25, 0.5, 0.4];
  readonly spread: [number, number, number, number] = [0.2, 0.2, 0.2, 0.2];
  /** What changed in the patch, in a sentence. */
  onNews: (text: string, tag: number) => void = () => {};
  onEvent: (kind: 'fruit' | 'burst' | 'land', tag: number, x: number) => void = () => {};
  private bank: Genome[] = [];
  private gathers: { x: number; z: number; tag: number; left: number }[] = [];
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
  private quiet = 190;
  private hunting = false;
  private fast = false;
  private stride = 1;

  constructor(private readonly sim: Sim, private readonly terrain: Terrain) {
    // The first inoculum: eight strains, one of each colour, around the dish.
    for (let k = 0; k < 8; k++) {
      const [x, z] = this.land((k / 8) * TAU + 0.3, k % 2 === 0 ? 0.68 : 0.34);
      const genome = randomGenome((k / 8) * TAU * 3 + 0.02);
      this.sim.sow({ x, z, r: 0.05, chance: 0.0011, genome }, 12);
      this.bank.push(genome);
    }
    for (let k = 0; k < GRAZE - 1; k++) {
      const [x, z] = this.land(Math.random() * TAU, between(0.1, 0.85));
      this.springtails.push({ x, z, y: 0, heading: Math.random() * TAU, walk: Math.random() * 100, hop: 0, hx: x, hz: z, meal: 0, cargo: null });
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
    const empty = Math.max(1000, (1 - this.share) * this.sim.side ** 2);
    this.sim.sow({ x, z, r: 0.014, chance: Math.min(0.05, wanted / empty / 10), genome }, 10);
  }

  /** Where strangers press on each other most, near the middle of the patch, or null at peace. */
  front(): { x: number; z: number } | null {
    const near = this.agents.filter((a) => Math.hypot(a.x, a.z) < 0.6);
    let best: Agent | null = null;
    let most = 2;
    for (const a of near) {
      let foes = 0;
      for (const b of near) if (Math.abs(a.x - b.x) < 0.035 && Math.abs(a.z - b.z) < 0.035 && Math.cos(a.tag - b.tag) < 0.3) foes++;
      if (foes > most) [most, best] = [foes, a];
    }
    return best;
  }

  /** The patch now, to compare with later. */
  snapshot(): Snapshot {
    const n = Math.max(1, this.agents.length);
    const genera = new Array<number>(8).fill(0);
    for (const a of this.agents) genera[genus(a.tag)]! += 1 / n;
    return { generation: this.generation, genera, genes: DRIFT.map(([gene]) => this.agents.reduce((s, a) => s + a[gene], 0) / n) };
  }

  /** What evolved since the snapshot, measured from the living, or null when too little time has passed. */
  since(was: Snapshot): { text: string; tag: number } | null {
    const now = this.snapshot();
    const passed = Math.round(now.generation - was.generation);
    if (passed < 2) return null;
    const drift = DRIFT.map(([, more, less], k) => ({ d: now.genes[k]! - was.genes[k]!, more, less }))
      .filter(({ d }) => Math.abs(d) > 0.035)
      .sort((a, b) => Math.abs(b.d) - Math.abs(a.d))
      .slice(0, 2)
      .map(({ d, more, less }) => (d > 0 ? more : less));
    const change = now.genera.map((v, k) => v - was.genera[k]!);
    const up = change.indexOf(Math.max(...change));
    const down = change.indexOf(Math.min(...change));
    const percent = (v: number): string => `${Math.round(v * 100)}%`;
    const body = drift.length > 0 ? ` Slime grew ${drift.join(' and ')}.` : ' Its nature held.';
    const [who, verb] = change[up]! >= -change[down]! ? [up, 'rose'] : [down, 'fell'];
    // Let it be read before the next piece of news.
    this.quiet = Math.max(this.quiet, 40);
    return { text: `${passed} generations passed.${body} ${GENERA[who]} ${verb} from ${percent(was.genera[who]!)} to ${percent(now.genera[who]!)}.`, tag: (who / 8) * TAU };
  }

  /** Reads the population every so often: strains, history, and where to fruit. */
  observe(agents: Agent[], share: number): void {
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
      const target = Math.max(0, near - 0.12) * 6;
      this.sim.blight[k]! += (target - this.sim.blight[k]!) * 0.012;
    }

    const young = this.fruitings.filter((f) => f.age < RIPE).length;
    if (young < 5 && this.fruitings.length < 26) {
      const hungry = agents.filter((a) => a.hunger > 0.55);
      for (let tries = 0; tries < 12 && hungry.length > 0; tries++) {
        const a = hungry[Math.floor(Math.random() * hungry.length)]!;
        const kin = hungry.filter((b) => Math.hypot(a.x - b.x, a.z - b.z) < 0.11 && near(a.tag, b.tag) > 0.8);
        if (kin.length < 6 || this.fruitings.some((f) => Math.hypot(f.x - a.x, f.z - a.z) < 0.16)) continue;
        this.fruit(a, kin);
        break;
      }
    }
    // A wind-blown stranger, when the dish has grown too uniform or too empty.
    const diversity = 1 / bins.reduce((s, v) => s + v * v, 1e-6);
    if (this.spores.length < 200 && (Math.random() < 0.012 || (diversity < 3.5 && Math.random() < 0.08) || (share < 0.05 && Math.random() < 0.5))) {
      const genome = Math.random() < 0.5 ? randomGenome(Math.random() * TAU) : { ...this.bank[Math.floor(Math.random() * this.bank.length)]! };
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
    if (--this.quiet > 0) return;
    const say = (text: string, k: number): void => {
      this.quiet = 45;
      this.onNews(text, (k / 8) * TAU);
    };
    for (const k of this.sown) {
      if (this.held[k]! < 0.14) continue;
      this.sown.delete(k);
      this.gone[k] = false;
      return say(`The ${GENERA[k]} you sowed has made it: ${Math.round(this.held[k]! * 100)}% of all slime here.`, k);
    }
    for (let k = 0; k < 8; k++) {
      const share = this.held[k]!;
      if (!this.gone[k] && share < 0.004) {
        this.gone[k] = true;
        this.offered = k;
        return say(`${GENERA[k]} has died out. ${matchMedia('(pointer: coarse)').matches ? 'Tap' : 'Click'} to sow it again.`, k);
      }
      if (this.gone[k] && share > 0.03) {
        this.gone[k] = false;
        return say(`${GENERA[k]} is back, grown from a spore.`, k);
      }
    }
    const lead = this.held.indexOf(Math.max(...this.held));
    if (lead !== this.leader && this.held[lead]! > 0.26) {
      const before = this.leader;
      this.leader = lead;
      return before < 0 ? undefined : say(`${GENERA[lead]} has overtaken ${GENERA[before]}.`, lead);
    }
    const [speed, aggression] = this.mean;
    if (!this.hunting && aggression > 0.42) {
      this.hunting = true;
      return say('Hunters are winning. Look for thorns.', lead);
    }
    if (this.hunting && aggression < 0.28) {
      this.hunting = false;
      return say('Peace pays again: with less to hunt, thorns are a waste.', lead);
    }
    if (!this.fast && speed > 0.75) {
      this.fast = true;
      say('Generation by generation, slime here has grown quicker.', lead);
    }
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
    // Not under the snail.
    if (Math.hypot(x - this.sim.snail.x, z - this.sim.snail.y) < 0.19) return;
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
    for (let k = 0; k < 60; k++) {
      const r = 0.05 * Math.sqrt(Math.random());
      const an = Math.random() * TAU;
      const [tx, tz] = [x + Math.cos(an) * r, z + Math.sin(an) * r];
      this.spores.push({
        x: x + (tx - x) * 0.4, z: z + (tz - z) * 0.4, y: y + between(0.1, 0.22), tx: k === 0 ? x : tx, tz: k === 0 ? z : tz,
        age: -k * 0.5, life: between(75, 130), genome, fertile: k === 0, seed: Math.random() * 99, sown: true,
      });
    }
    return genome.tag;
  }

  /** `dt` is in simulation steps. */
  update(dt: number, warmX: number, warmZ: number, warm: number): void {
    for (const f of this.fruitings) {
      f.age += dt * (1 + 1.5 * warm * Math.exp(-((f.x - warmX) ** 2 + (f.z - warmZ) ** 2) / 0.04));
      if (!f.burst && f.age > BURST) this.burst(f);
    }
    for (let k = this.fruitings.length - 1; k >= 0; k--) if (this.fruitings[k]!.age > GONE) this.fruitings.splice(k, 1);

    for (const g of this.gathers) g.left -= dt;
    this.gathers = this.gathers.filter((g) => g.left > 0).slice(-GATHER);
    for (let k = 0; k < GATHER; k++) {
      const g = this.gathers[k];
      this.sim.gather[k]!.set(g?.x ?? 0, g?.z ?? 0, g?.tag ?? 0, g === undefined ? 0 : 0.13);
    }

    for (let k = this.spores.length - 1; k >= 0; k--) {
      const s = this.spores[k]!;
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
        this.germinate(s.genome, s.x, s.z, s.sown ? 600 : 160);
        this.onEvent('land', s.genome.tag, s.x);
      }
      this.spores.splice(k, 1);
    }

    // Bacteria thrive in the warmth, and slime comes for them.
    if (warm > 0.2 && Math.random() < 0.12 * dt) this.sim.drop[0]!.set(warmX, warmZ, 0.05, 0.09 * warm);

    this.nextDrop -= dt;
    if (this.nextDrop < 0) {
      this.nextDrop = between(160, 420);
      const [x, z] = this.land();
      this.sim.drop[1 + Math.floor(Math.random() * (DROP - 1))]!.set(x, z, between(0.02, 0.05), 1.3);
    }
    this.graze(dt, warmX, warmZ, warm);
  }

  private graze(dt: number, warmX: number, warmZ: number, warm: number): void {
    // Springtails live on wall-clock time, or they would blur when time races.
    const d = Math.min(dt, 2);
    this.springtails.forEach((s, k) => {
      if (s.hop > 0) {
        s.hop = Math.max(0, s.hop - 0.035 * d);
        s.x += (s.hx - s.x) * 0.09 * d;
        s.z += (s.hz - s.z) * 0.09 * d;
      } else {
        s.walk += d;
        const moving = s.meal <= 0 && Math.sin(s.walk * 0.03 + k) > -0.3;
        if (s.meal > 0) s.meal -= d;
        if (moving) {
          s.heading += (Math.random() - 0.5) * 0.24 * d;
          const nx = s.x + Math.cos(s.heading) * 0.0007 * d;
          const nz = s.z + Math.sin(s.heading) * 0.0007 * d;
          if (Math.max(Math.abs(nx), Math.abs(nz)) > 0.96 || this.terrain.isWater(nx, nz)) s.heading += 0.6;
          else [s.x, s.z] = [nx, nz];
        }
        if (this.agents.length > 0 && Math.random() < 0.02 * d) {
          const a = this.agents[Math.floor(Math.random() * this.agents.length)]!;
          const l = Math.hypot(a.x - s.x, a.z - s.z);
          if (l < 0.012 && s.meal <= 0) s.meal = 130;
          else if (l < 0.3) s.heading += Math.sin(Math.atan2(a.z - s.z, a.x - s.x) - s.heading) * 0.7;
        }
        // They carry spores from ripe fruiting bodies on their bristles.
        if (s.cargo === null) {
          const f = this.fruitings.find((b) => b.age > RIPE && Math.hypot(b.x - s.x, b.z - s.z) < 0.06);
          if (f !== undefined) s.cargo = f.genome;
        } else if (Math.random() < 0.0012 * d) {
          this.germinate(s.cargo, s.x, s.z, 90);
          s.cargo = null;
        }
        const scare = Math.hypot(s.x - warmX, s.z - warmZ) < 0.05 && warm > 0.4;
        if (Math.random() < (scare ? 0.12 : 0.0007) * d) {
          const an = scare ? Math.atan2(s.z - warmZ, s.x - warmX) + between(-0.6, 0.6) : Math.random() * TAU;
          const hx = s.x + Math.cos(an) * 0.17;
          const hz = s.z + Math.sin(an) * 0.17;
          if (Math.max(Math.abs(hx), Math.abs(hz)) < 0.95 && !this.terrain.isWater(hx, hz)) {
            Object.assign(s, { hx, hz, hop: 1, heading: an, meal: 0 });
          }
        }
      }
      s.y = this.terrain.height(s.x, s.z) + 0.16 * Math.sin(Math.PI * s.hop) * (s.hop > 0 ? 1 : 0);
      this.sim.graze[k]!.set(s.hop > 0 ? 9 : s.x, s.z, 0.013);
    });
  }
}
