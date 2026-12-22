/** Recognition tags are angles on a circle. Each of these eight stops is modelled on a genus of real slime moulds. */
export const PALETTE: [number, number, number][] = [
  [0.86, 0.65, 0.15], // Physarum, yellow
  [0.76, 0.41, 0.15], // Leocarpus, amber
  [0.6, 0.19, 0.14], // Arcyria, brick red
  [0.8, 0.49, 0.44], // Lycogala, salmon
  [0.58, 0.34, 0.62], // Cribraria, purple
  [0.27, 0.43, 0.62], // Diachea, blue
  [0.85, 0.82, 0.7], // Ceratiomyxa, cream
  [0.54, 0.54, 0.22], // Trichia, olive
];
export const GENERA = ['Physarum', 'Leocarpus', 'Arcyria', 'Lycogala', 'Cribraria', 'Diachea', 'Ceratiomyxa', 'Trichia'];
/** What everyone calls them here: a colour and a form, so that a name is enough to find one. */
export const NAMES = ['Yellow net', 'Amber fan', 'Red lace', 'Pink cushion', 'Purple thread', 'Blue coil', 'Cream coral', 'Olive fold'];
export const HABITS = [
  'Spreads as a net, and sends single veins to new ground.',
  'Advances as one broad sheet, in surges.',
  'Knits a fine mesh over whatever it feeds on.',
  'Sits in round cushions. A big colony pinches in two.',
  'Sends out many fine threads, the fastest here.',
  'Winds into curves, with beads of flow running along.',
  'Branches like coral. In rain it sheds spores from its living body.',
  'Lies in thick folds. When hungry, it falls asleep until food returns.',
];
export const TAU = Math.PI * 2;

/** All genes but the tag are in 0..1. */
export type Genome = {
  sensorAngle: number;
  turn: number;
  reach: number;
  speed: number;
  tag: number;
  aggression: number;
  appetite: number;
  patience: number;
};

export const genus = (tag: number): number => Math.round((((tag / TAU) % 1) + 1) * 8) % 8;

export const strainRgb = (tag: number): [number, number, number] => {
  const x = ((((tag / TAU) % 1) + 1) % 1) * 8;
  const i = Math.floor(x) % 8;
  const f = Math.min(1, Math.max(0, (x - Math.floor(x) - 0.2) / 0.6));
  const t = f * f * (3 - 2 * f);
  const a = PALETTE[i]!;
  const b = PALETTE[(i + 1) % 8]!;
  const mix = (k: 0 | 1 | 2): number => (a[k] ** 2.2 * (1 - t) + b[k] ** 2.2 * t) ** (1 / 2.2);
  return [mix(0), mix(1), mix(2)];
};

const traits: { gene: keyof Genome; high: string; low: string }[] = [
  { gene: 'speed', high: 'quicker', low: 'slower' },
  { gene: 'aggression', high: 'fiercer', low: 'more peaceful' },
  { gene: 'appetite', high: 'hungrier', low: 'more sparing' },
  { gene: 'reach', high: 'more far-sighted', low: 'more short-sighted' },
];

/** The one gene in which a colony differs most from the rest of the patch, in words, or nothing if it is like the rest. */
export const oddity = (g: Genome, rest: Genome): string => {
  const { t, d } = traits.map((t) => ({ t, d: g[t.gene] - rest[t.gene] })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d))[0]!;
  return Math.abs(d) < 0.12 ? '' : d > 0 ? t.high : t.low;
};
