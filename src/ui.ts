import { BURST, type Life, type Place, RIPE } from './life';
import type { Agent } from './sim';
import { GENERA, type Genome, HABITS, NAMES, TAU, genus, oddity, strainRgb } from './strains';

const css = (tag: number, k = 1): string => `rgb(${strainRgb(tag).map((v) => Math.round(v * 255 * k)).join(' ')})`;
const find = <T extends Element>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (element === null) throw new Error(`Missing ${selector}`);
  return element;
};

/** The colony of a genus around a point, as an average of the sampled agents, or null where too few were sampled. */
export const strainAt = (life: Life, x: number, z: number, kind: number): (Genome & { generation: number; energy: number; foe: Genome | undefined }) | null => {
  const close = life.agents
    .map((a) => ({ a, d: Math.hypot(a.x - x, a.z - z) }))
    .filter(({ d }) => d < 0.075)
    .sort((p, q) => p.d - q.d)
    .slice(0, 14);
  const kin = close.map(({ a }) => a).filter((a) => genus(a.tag) === kind);
  const lead = kin[0];
  if (lead === undefined) return null;
  const mean = (k: Exclude<keyof Agent, 'x' | 'z'>): number => kin.reduce((s, a) => s + a[k], 0) / kin.length;
  const foe = close.find(({ a, d }) => d < 0.05 && genus(a.tag) !== kind)?.a;
  return {
    foe, sensorAngle: mean('sensorAngle'), turn: mean('turn'), reach: mean('reach'), speed: mean('speed'), tag: lead.tag,
    aggression: mean('aggression'), appetite: mean('appetite'), patience: mean('patience'), generation: mean('generation'), energy: mean('energy'),
  };
};

const average = (agents: Genome[]): Genome => {
  const sum: Genome = { sensorAngle: 0, turn: 0, reach: 0, speed: 0, tag: 0, aggression: 0, appetite: 0, patience: 0 };
  for (const key of Object.keys(sum) as (keyof Genome)[]) sum[key] = agents.reduce((s, a) => s + a[key], 0) / Math.max(1, agents.length);
  return sum;
};

const swatch = (k: number): HTMLElement => {
  const dot = document.createElement('span');
  dot.className = 'swatch';
  dot.style.background = css((k / 8) * TAU);
  return dot;
};
/** The text with every name of a kind set apart, in its colour. */
const named = (text: string): (string | HTMLElement)[] => text.split(new RegExp(`(${NAMES.join('|')})`)).map((part) => {
  const k = NAMES.indexOf(part);
  if (k < 0) return part;
  const name = document.createElement('b');
  name.append(swatch(k), part);
  return name;
});

type Tag = { element: HTMLElement; place: Place; x: number; z: number; sure: boolean; misses: number; until: number };
/** Where a place on the ground is on the screen, or null behind the camera. */
type Screen = (x: number, z: number) => [number, number] | null;

export class Panel {
  private readonly title = find<HTMLElement>('.panel h1');
  private readonly text = find<HTMLElement>('.panel p');
  private readonly river = find<HTMLCanvasElement>('.river canvas');
  private readonly label = find<HTMLElement>('.river span');
  private readonly newsLine = find<HTMLElement>('.news');
  private readonly tagLayer = find<HTMLElement>('.tags');
  private readonly bars: HTMLElement[];
  private shown = '';
  private newsTimer = 0;
  private tags: Tag[] = [];
  /** The kind picked in the list, or -1. */
  picked = -1;
  onVisit: (genus: number) => void = () => {};

  constructor() {
    this.bars = NAMES.map((name, k) => {
      const button = document.createElement('button');
      const bar = document.createElement('i');
      const label = document.createElement('span');
      label.textContent = name;
      bar.style.background = css((k / 8) * TAU);
      button.type = 'button';
      button.title = `${name} (${GENERA[k]}). ${HABITS[k]}`;
      button.append(label, bar);
      button.addEventListener('pointerenter', () => (this.picked = k));
      // A tap also focuses, but nothing would tell when it is over.
      button.addEventListener('focus', () => button.matches(':focus-visible') && (this.picked = k));
      for (const kind of ['pointerleave', 'blur']) button.addEventListener(kind, () => (this.picked = -1));
      button.addEventListener('click', () => this.onVisit(k));
      find('.kinds').append(button);
      return bar;
    });
  }

  /** A line that comes and goes, and names on the ground at the places it is about. */
  news(text: string, places: Place[] = []): void {
    this.newsLine.replaceChildren(...named(text));
    this.newsLine.classList.add('on');
    clearTimeout(this.newsTimer);
    this.newsTimer = window.setTimeout(() => this.newsLine.classList.remove('on'), 9000);
    this.mark(places, 9000);
  }

  /** Kinds that are pointed out now: they glow a little. */
  get lit(): number[] {
    return this.picked >= 0 ? [this.picked] : this.tags.map((t) => t.place.genus);
  }

  mark(places: Place[], span: number): void {
    for (const t of this.tags) t.until = 0;
    const until = performance.now() + span;
    for (const place of places) {
      const element = document.createElement('span');
      const name = document.createElement('em');
      name.append(swatch(place.genus), NAMES[place.genus]!);
      element.append(name);
      element.style.color = css((place.genus / 8) * TAU);
      this.tagLayer.append(element);
      this.tags.push({ element, place: place.fixed ? place : { ...place }, x: place.x, z: place.z, sure: place.fixed === true, misses: 0, until });
    }
  }

  private turn = 0;
  /** Checks one name at a time against what is drawn under it, and sends it after its slime, or away. */
  async check(life: Life, look: (x: number, z: number) => Promise<number | null>): Promise<void> {
    const loose = this.tags.filter((t) => t.place.fixed !== true && performance.now() < t.until);
    const t = loose[this.turn++ % Math.max(1, loose.length)];
    if (t === undefined) return;
    const { place } = t;
    const kind = await look(place.x, place.z);
    if (kind === null) return;
    if (kind === place.genus) {
      if (!t.sure) [t.x, t.z] = [place.x, place.z];
      t.sure = true;
      t.misses = 0;
      return;
    }
    const at = life.nearest(place.genus, place.x + (Math.random() - 0.5) * 0.02 * t.misses, place.z + (Math.random() - 0.5) * 0.02 * t.misses);
    if (at === null || ++t.misses > 6) t.until = 0;
    else [place.x, place.z] = [at.x, at.z];
  }

  /** Keeps the names above their places while the view turns. */
  follow(screen: Screen): void {
    const now = performance.now();
    for (const t of this.tags) {
      t.x += (t.place.x - t.x) * 0.07;
      t.z += (t.place.z - t.z) * 0.07;
    }
    const spots = this.tags.map((t) => screen(t.x, t.z));
    this.tags.forEach((t, i) => {
      const at = spots[i]!;
      const seen = at !== null && at[0] > 20 && at[0] < innerWidth - 20 && at[1] > 90 && at[1] < innerHeight - 20;
      t.element.classList.toggle('on', seen && t.sure && now < t.until);
      if (at !== null) {
        // Of two names close together, the one on the left reaches out to the left.
        const other = spots.find((o, k) => k !== i && o !== null && this.tags[k]!.until === t.until && Math.abs(o[0] - at[0]) < 170 && Math.abs(o[1] - at[1]) < 60);
        t.element.classList.toggle('left', at[0] > innerWidth - 260 && innerWidth > 640 ? true : other != null && (at[0] < other[0] || (at[0] === other[0] && i === 0)));
        t.element.style.transform = `translate(${at[0].toFixed(1)}px, ${at[1].toFixed(1)}px)`;
      }
      if (now > t.until + 1200) t.element.remove();
    });
    this.tags = this.tags.filter((t) => now <= t.until + 1200);
  }

  /** What to say before anything was touched, and over bare ground. */
  intro(): void {
    const touch = matchMedia('(pointer: coarse)').matches;
    this.say(
      'Eight kinds of slime mould',
      -1,
      touch
        ? 'Tap to sow spores. Hold to grow a bubble where time runs faster. Swipe to look around, pinch to come closer.'
        : 'Slime comes to the warmth of your pointer. Click to sow spores. Hold to grow a bubble where time runs faster. Drag to look around, scroll to come closer.',
    );
  }

  /** What is under the pointer: a fruiting body, else the slime that is drawn there. */
  point(life: Life, x: number, z: number, kind: number): void {
    const f = life.fruitings.find((b) => Math.hypot(b.x - x, b.z - z) < 0.06 && b.age > 150);
    if (f === undefined) return kind < 0 ? this.intro() : this.strain(life, kind, strainAt(life, x, z, kind));
    this.say(NAMES[f.genus]!, f.genus,
      f.age < RIPE ? 'Starving, it has gathered here and is climbing up to fruit.'
      : f.age < BURST ? 'In fruit. Each head is packed with spores, soon to burst.'
      : 'Empty heads. The spores are on their way.');
  }

  private strain(life: Life, k: number, at: ReturnType<typeof strainAt>): void {
    if (at === null) return this.say(NAMES[k]!, k, HABITS[k]!);
    const odd = oddity(at, average(life.agents.filter((a) => genus(a.tag) === k)));
    const state =
      at.foe !== undefined ? `Fighting ${NAMES[genus(at.foe.tag)]} here. ${NAMES[at.foe.aggression > at.aggression ? genus(at.foe.tag) : k]} is the fiercer.`
      : at.energy < 0.3 ? (k === 7 ? 'Asleep, waiting for food.' : 'Starving, and drying into a crust.')
      : odd === '' ? '' : `This colony has evolved ${odd} than the rest of its kind.`;
    this.say(NAMES[k]!, k, `${HABITS[k]} ${state}`);
  }

  private say(title: string, k: number, text: string): void {
    const key = title + text;
    if (key === this.shown) return;
    this.shown = key;
    this.title.replaceChildren(...(k < 0 ? [title] : [swatch(k), title]));
    if (k >= 0) {
      const latin = document.createElement('small');
      latin.textContent = GENERA[k]!;
      this.title.append(' ', latin);
    }
    this.text.replaceChildren(...named(text));
  }

  /** The history of the patch: each colour a strain, its height the share of the population. */
  draw(life: Life): void {
    life.shares.forEach((v, k) => {
      const bar = this.bars[k]!;
      bar.style.width = `${Math.max(2, Math.sqrt(v) * 74).toFixed(0)}px`;
      bar.parentElement!.classList.toggle('gone', v < 0.004);
    });
    const { river } = this;
    const dpr = Math.min(2, devicePixelRatio);
    const w = Math.round(river.clientWidth * dpr);
    const h = Math.round(river.clientHeight * dpr);
    if (river.width !== w || river.height !== h) [river.width, river.height] = [w, h];
    const g = river.getContext('2d')!;
    g.clearRect(0, 0, w, h);
    const { history } = life;
    const n = history.length;
    if (n < 2) return;
    const step = w / Math.max(12, n - 1);
    const left = w - step * (n - 1);
    const below = new Float32Array(n);
    for (let k = 0; k < 48; k++) {
      if (!history.some((bins) => bins[k]! > 0.002)) continue;
      g.beginPath();
      for (let i = 0; i < n; i++) g.lineTo(left + i * step, h - below[i]! * h);
      for (let i = 0; i < n; i++) below[i]! += history[i]![k]!;
      for (let i = n - 1; i >= 0; i--) g.lineTo(left + i * step, h - below[i]! * h);
      g.fillStyle = g.strokeStyle = css(((k + 0.5) / 48) * TAU, 0.9);
      g.fill();
      g.stroke();
    }
    this.label.textContent = `Generation ${Math.round(life.generation)}. Every band is a kind, as wide as its share of the patch.`;
  }
}
