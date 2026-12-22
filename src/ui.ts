import { BURST, type Life, RIPE } from './life';
import { GENERA, type Genome, TAU, describe, strainRgb } from './strains';

const css = (tag: number, k = 1): string => `rgb(${strainRgb(tag).map((v) => Math.round(v * 255 * k)).join(' ')})`;
const find = <T extends Element>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (element === null) throw new Error(`Missing ${selector}`);
  return element;
};

/** The strain that lives around a point, as an average of the sampled agents, or null where it is bare. */
export const strainAt = (life: Life, x: number, z: number): (Genome & { generation: number; energy: number }) | null => {
  const close = life.agents
    .map((a) => ({ a, d: Math.hypot(a.x - x, a.z - z) }))
    .filter(({ d }) => d < 0.075)
    .sort((p, q) => p.d - q.d)
    .slice(0, 9);
  if (close.length < 2) return null;
  const lead = close[0]!.a;
  const kin = close.map(({ a }) => a).filter((a) => Math.cos(a.tag - lead.tag) > 0.8);
  const mean = (k: Exclude<keyof typeof lead, 'x' | 'z'>): number => kin.reduce((s, a) => s + a[k], 0) / kin.length;
  return {
    sensorAngle: mean('sensorAngle'), turn: mean('turn'), reach: mean('reach'), speed: mean('speed'), tag: lead.tag,
    aggression: mean('aggression'), appetite: mean('appetite'), patience: mean('patience'), generation: mean('generation'), energy: mean('energy'),
  };
};

const average = (agents: Genome[]): Genome => {
  const sum: Genome = { sensorAngle: 0, turn: 0, reach: 0, speed: 0, tag: 0, aggression: 0, appetite: 0, patience: 0 };
  for (const key of Object.keys(sum) as (keyof Genome)[]) sum[key] = agents.reduce((s, a) => s + a[key], 0) / Math.max(1, agents.length);
  return sum;
};

export class Panel {
  private readonly title = find<HTMLElement>('.panel h1');
  private readonly text = find<HTMLElement>('.panel p');
  private readonly river = find<HTMLCanvasElement>('.river canvas');
  private readonly label = find<HTMLElement>('.river span');
  private shown = '';

  /** What to say before anything was touched, and over bare ground. */
  intro(): void {
    const touch = matchMedia('(pointer: coarse)').matches;
    this.say(
      touch ? 'Warm it with your finger' : 'Warm it with your pointer',
      null,
      `Slime comes to it, and life runs faster there. ${touch ? 'Hold on' : 'Press and hold'} to let the generations race. ${touch ? 'Swipe to look around, pinch' : 'Drag to look around, scroll'} to come closer.`,
    );
  }

  /** What is under the pointer: a fruiting body, else the slime. */
  point(life: Life, x: number, z: number): void {
    const f = life.fruitings.find((b) => Math.hypot(b.x - x, b.z - z) < 0.06 && b.age > 150);
    if (f === undefined) return this.strain(life, strainAt(life, x, z));
    const stage =
      f.age < RIPE ? 'The hungry have gathered here and are climbing up to fruit.'
      : f.age < BURST ? 'Fruiting bodies, ripe. Each head is packed with spores.'
      : 'Empty heads. The spores are on their way.';
    this.say(`${GENERA[f.genus]}, in fruit`, f.genome.tag, stage);
  }

  private strain(life: Life, at: ReturnType<typeof strainAt>): void {
    if (at === null) return;
    const { name, traits } = describe(at, average(life.agents));
    const state = at.energy < 0.3 ? ' Starving.' : '';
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
