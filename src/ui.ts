import { BURST, type Life, RIPE } from './life';
import { GENERA, type Genome, TAU, describe, genus, strainRgb } from './strains';

const css = (tag: number, k = 1): string => `rgb(${strainRgb(tag).map((v) => Math.round(v * 255 * k)).join(' ')})`;
const find = <T extends Element>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (element === null) throw new Error(`Missing ${selector}`);
  return element;
};

/** The strain that lives around a point, as an average of the sampled agents, or null where it is bare. */
export const strainAt = (life: Life, x: number, z: number): (Genome & { generation: number; energy: number; foe: Genome | undefined }) | null => {
  const close = life.agents
    .map((a) => ({ a, d: Math.hypot(a.x - x, a.z - z) }))
    .filter(({ d }) => d < 0.075)
    .sort((p, q) => p.d - q.d)
    .slice(0, 9);
  if (close.length < 2) return null;
  const lead = close[0]!.a;
  const kin = close.map(({ a }) => a).filter((a) => Math.cos(a.tag - lead.tag) > 0.8);
  const mean = (k: Exclude<keyof typeof lead, 'x' | 'z'>): number => kin.reduce((s, a) => s + a[k], 0) / kin.length;
  const foe = close.find(({ a, d }) => d < 0.05 && Math.cos(a.tag - lead.tag) < 0.3 && genus(a.tag) !== genus(lead.tag))?.a;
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

const KEY = 'pocket-ecosystem-finds';
const recall = (): number[] => {
  let kept: unknown;
  try {
    kept = JSON.parse(localStorage.getItem(KEY) ?? '[]');
  } catch {
    // Storage is blocked, or holds something else: start with no finds.
    return [];
  }
  return Array.isArray(kept) ? kept.filter((k): k is number => Number.isInteger(k) && k >= 0 && k < 8) : [];
};
/** Silhouettes of the eight fruiting bodies, in the order of the genera. */
const SHAPES = [
  '<path d="M12 23V12" class="stalk"/><circle cx="8" cy="9" r="4"/><circle cx="16" cy="9" r="4"/><circle cx="12" cy="5.5" r="4"/>',
  '<ellipse cx="7" cy="15" rx="4" ry="7"/><ellipse cx="17" cy="15" rx="4" ry="7"/><ellipse cx="12" cy="12" rx="4" ry="8"/>',
  '<path d="M7 23v-6M12 23v-7M17 23v-6" class="stalk"/><rect x="5" y="5" width="4" height="13" rx="2"/><rect x="10" y="2" width="4" height="15" rx="2"/><rect x="15" y="5" width="4" height="13" rx="2"/>',
  '<circle cx="8" cy="16" r="6"/><circle cx="17" cy="17" r="5"/><circle cx="14" cy="8" r="4.5"/>',
  '<path d="M12 23V7M12 23Q8 16 6 11M12 23q4-7 6-12" class="stalk"/><circle cx="12" cy="5" r="3"/><circle cx="6" cy="9.500" r="3"/><circle cx="18" cy="9.500" r="3"/>',
  '<path d="M8 23v-7M16 23v-7" class="stalk"/><rect x="5.500" y="4" width="5" height="13" rx="2.500"/><rect x="13.500" y="6" width="5" height="12" rx="2.500"/>',
  '<path d="M12 22V4M12 20L6 7M12 20l6-13M9 13L4 11M15 13l5-2" class="finger"/>',
  '<path d="M8 23v-9M16 23v-8" class="stalk"/><path d="M8 17C3 11 4 4 8 4s5 7 0 13zM16 18c-4-5-4-11 0-11s4 6 0 11z"/>',
];

export class Panel {
  private readonly title = find<HTMLElement>('.panel h1');
  private readonly text = find<HTMLElement>('.panel p');
  private readonly river = find<HTMLCanvasElement>('.river canvas');
  private readonly label = find<HTMLElement>('.river span');
  private shown = '';
  private readonly newsLine = find<HTMLElement>('.news');
  private readonly finds = find<HTMLElement>('.finds');
  private readonly found = new Set<number>(recall());
  private newsTimer = 0;
  onFind: (genus: number) => void = () => {};

  constructor() {
    this.drawFinds();
  }

  /** A line that comes and goes. */
  news(text: string, tag: number): void {
    const dot = document.createElement('span');
    dot.className = 'swatch';
    dot.style.background = css(tag);
    this.newsLine.replaceChildren(dot, text);
    this.newsLine.classList.add('on');
    clearTimeout(this.newsTimer);
    this.newsTimer = window.setTimeout(() => this.newsLine.classList.remove('on'), 7000);
  }

  /** The fruiting bodies seen so far. Hidden until there is one. */
  private drawFinds(fresh = -1): void {
    this.finds.hidden = this.found.size === 0;
    this.finds.innerHTML = GENERA.map((name, k) => {
      const seen = this.found.has(k);
      return `<li class="${seen ? 'seen' : ''}${k === fresh ? ' fresh' : ''}" style="color:${css((k / 8) * TAU)}" title="${seen ? name : 'Not found yet'}"><svg viewBox="0 0 24 24" role="img" aria-label="${seen ? name : 'Not found yet'}">${SHAPES[k]}</svg></li>`;
    }).join('');
  }

  /** What to say before anything was touched, and over bare ground. */
  intro(): void {
    const touch = matchMedia('(pointer: coarse)').matches;
    this.say(
      touch ? 'Warm it with your finger' : 'Warm it with your pointer',
      null,
      touch
        ? 'Slime comes to it. Tap to sow spores, hold to let the generations race, swipe to look around, pinch to come closer.'
        : 'Slime comes to it. Click to sow spores, hold to let the generations race, drag to look around, scroll to come closer.',
    );
  }

  snail(): void {
    this.say('Garden snail', null, 'It grazes on slime and leaves a wet trail that slime avoids. It draws in when touched.');
  }

  /** What is under the pointer: a fruiting body, else the slime. */
  point(life: Life, x: number, z: number): void {
    const f = life.fruitings.find((b) => Math.hypot(b.x - x, b.z - z) < 0.06 && b.age > 150);
    if (f === undefined) return this.strain(life, strainAt(life, x, z));
    if (f.age > RIPE * 0.85 && f.age < BURST && !this.found.has(f.genus)) {
      this.found.add(f.genus);
      try {
        localStorage.setItem(KEY, JSON.stringify([...this.found]));
      } catch {
        // Storage is blocked: the finds last for this visit.
      }
      this.drawFinds(f.genus);
      this.onFind(f.genus);
      this.news(this.found.size === 8 ? 'All eight in fruit, found. The moss is yours.' : `${GENERA[f.genus]} in fruit: ${this.found.size} of 8 found.`, f.genome.tag);
    }
    const stage =
      f.age < RIPE ? 'The hungry have gathered here and are climbing up to fruit.'
      : f.age < BURST ? 'Fruiting bodies, ripe. Each head is packed with spores.'
      : 'Empty heads. The spores are on their way.';
    this.say(`${GENERA[f.genus]}, in fruit`, f.genome.tag, stage);
  }

  private strain(life: Life, at: ReturnType<typeof strainAt>): void {
    if (at === null) return;
    const { name, traits } = describe(at, average(life.agents));
    const state =
      at.energy < 0.3 ? ' Starving, and drying into a crust.'
      : at.foe === undefined ? ''
      : ` At war with ${GENERA[genus(at.foe.tag)]}, ${at.foe.aggression > at.aggression ? 'which is fiercer' : 'and the fiercer side'}.`;
    this.say(name, at.tag, `Generation ${Math.round(at.generation)}: ${traits}.${state}`);
  }

  private say(title: string, tag: number | null, text: string): void {
    const key = title + text + (tag === null ? '' : css(tag));
    if (key === this.shown) return;
    this.shown = key;
    this.title.textContent = title;
    if (tag !== null) {
      const dot = document.createElement('span');
      dot.className = 'swatch';
      dot.style.background = css(tag);
      this.title.prepend(dot);
    }
    this.text.textContent = text;
  }

  /** The history of the patch: each colour a strain, its height the share of the population. */
  draw(life: Life): void {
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
    this.label.textContent = `Generation ${Math.round(life.generation)}. Every band is a strain, as wide as its share of the patch.`;
  }
}
