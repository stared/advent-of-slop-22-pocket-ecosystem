/** Recognition tags are angles on a circle. Each of these eight stops is modelled on a genus of real slime moulds. */
export const PALETTE: [number, number, number][] = [
  [0.86, 0.65, 0.15], // Physarum, yellow
  [0.76, 0.41, 0.15], // Leocarpus, amber
  [0.6, 0.19, 0.14], // Arcyria, brick red
  [0.8, 0.49, 0.44], // Lycogala, salmon
  [0.42, 0.28, 0.41], // Cribraria, plum
  [0.28, 0.39, 0.5], // Diachea, slate blue
  [0.85, 0.82, 0.7], // Ceratiomyxa, cream
  [0.54, 0.54, 0.22], // Trichia, olive
];
export const GENERA = ['Physarum', 'Leocarpus', 'Arcyria', 'Lycogala', 'Cribraria', 'Diachea', 'Ceratiomyxa', 'Trichia'];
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

const traits: { gene: keyof Genome; high: [string, string]; low: [string, string] }[] = [
  { gene: 'speed', high: ['velox', 'quick'], low: ['tardum', 'slow and thrifty'] },
  { gene: 'aggression', high: ['ferox', 'hunts other strains'], low: ['placidum', 'peaceful'] },
  { gene: 'appetite', high: ['vorax', 'ravenous'], low: ['parcum', 'a sparing eater'] },
  { gene: 'reach', high: ['vagans', 'senses far ahead'], low: ['densum', 'keeps close'] },
  { gene: 'patience', high: ['grande', 'divides late'], low: ['fecundum', 'divides early'] },
  { gene: 'turn', high: ['tortum', 'winding'], low: ['rectum', 'runs straight'] },
];

/** A name and a description from the genes in which a strain differs most from the rest of the patch. */
export const describe = (g: Genome, rest: Genome): { name: string; traits: string } => {
  const ranked = traits
    .map((t) => ({ t, d: g[t.gene] - rest[t.gene] }))
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d))
    .map(({ t, d }) => (d > 0 ? t.high : t.low));
  return {
    name: `${GENERA[genus(g.tag)]} ${ranked[0]![0]}`,
    traits: ranked
      .slice(0, 3)
      .map((r) => r[1])
      .join(', '),
  };
};
