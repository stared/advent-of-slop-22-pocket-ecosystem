/** Recognition tags are angles on a circle. Each of these eight stops is modelled on a genus of real slime moulds. */
export const PALETTE: [number, number, number][] = [
  [0.96, 0.78, 0.06], // Physarum, yellow
  [0.95, 0.47, 0.08], // Leocarpus, orange
  [0.85, 0.16, 0.13], // Arcyria, red
  [0.95, 0.48, 0.56], // Lycogala, pink
  [0.5, 0.27, 0.66], // Cribraria, purple
  [0.17, 0.42, 0.8], // Diachea, iridescent blue
  [0.88, 0.94, 0.9], // Ceratiomyxa, white
  [0.66, 0.77, 0.2], // Trichia, olive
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

/** A name and a description from the genes in which a strain differs most from the rest of the jar. */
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
