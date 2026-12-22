/** A quiet room: a slow drone that breathes with the slime, and a plucked note for what happens in the moss. */
export class Sound {
  on = false;
  private context: AudioContext | null = null;
  private out!: GainNode;
  private echo!: GainNode;
  private hum!: BiquadFilterNode;
  private last = 0;
  private drops!: GainNode;

  toggle(): boolean {
    if (this.context === null) this.build();
    this.on = !this.on;
    const context = this.context!;
    void context.resume();
    this.out.gain.setTargetAtTime(this.on ? 0.5 : 0, context.currentTime, 0.6);
    return this.on;
  }

  private build(): void {
    const c = new AudioContext();
    this.context = c;
    this.out = new GainNode(c, { gain: 0 });
    this.out.connect(new DynamicsCompressorNode(c)).connect(c.destination);
    // A room, from decaying noise.
    const room = c.createBuffer(2, c.sampleRate * 4, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = room.getChannelData(ch);
      for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length) ** 3.2;
    }
    this.echo = new GainNode(c, { gain: 0.5 });
    this.echo.connect(new ConvolverNode(c, { buffer: room })).connect(this.out);
    this.hum = new BiquadFilterNode(c, { type: 'lowpass', frequency: 420, Q: 0.6 });
    const level = new GainNode(c, { gain: 0.055 });
    this.hum.connect(level);
    level.connect(this.out);
    level.connect(this.echo);
    for (const [f, d] of [[73.42, 0], [73.42, 7], [110, -5], [146.83, 4], [220, -8]] as const) {
      const o = new OscillatorNode(c, { type: 'triangle', frequency: f, detune: d });
      o.connect(this.hum);
      o.start();
    }
    // Rain: bright noise, unheard until it falls.
    const hiss = c.createBuffer(2, c.sampleRate * 4, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = hiss.getChannelData(ch);
      for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (Math.random() < 0.004 ? 1 : 0.12);
    }
    const shower = new AudioBufferSourceNode(c, { buffer: hiss, loop: true });
    this.drops = new GainNode(c, { gain: 0 });
    shower.connect(new BiquadFilterNode(c, { type: 'bandpass', frequency: 2600, Q: 0.4 })).connect(this.drops);
    this.drops.connect(this.out);
    shower.start();
    // Damp air.
    const air = c.createBuffer(1, c.sampleRate * 3, c.sampleRate);
    const data = air.getChannelData(0);
    let v = 0;
    for (let i = 0; i < data.length; i++) data[i] = v = v * 0.985 + (Math.random() * 2 - 1) * 0.03;
    const wind = new AudioBufferSourceNode(c, { buffer: air, loop: true });
    wind.connect(new GainNode(c, { gain: 0.16 })).connect(this.out);
    wind.start();
  }

  rain(amount: number): void {
    if (this.on && this.context !== null) this.drops.gain.setTargetAtTime(0.35 * amount, this.context.currentTime, 0.5);
  }

  breathe(phase: number, haste: number): void {
    if (!this.on || this.context === null) return;
    this.hum.frequency.setTargetAtTime(330 + 140 * Math.sin(phase) + 520 * haste, this.context.currentTime, 0.3);
  }

  /** `tag` picks the note on a pentatonic scale, so that each strain has its own. */
  note(tag: number, pan: number, loud: number, octave = 0): void {
    const c = this.context;
    if (!this.on || c === null || c.currentTime - this.last < 0.09) return;
    this.last = c.currentTime;
    const scale = [0, 3, 5, 7, 10, 12, 15, 17];
    const f = 293.66 * 2 ** (scale[Math.floor((tag / 6.2832) * 8) % 8]! / 12 + octave);
    const t = c.currentTime;
    const g = new GainNode(c, { gain: 0 });
    g.gain.linearRampToValueAtTime(loud * 0.2, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 2.6);
    const p = new StereoPannerNode(c, { pan: Math.max(-0.8, Math.min(0.8, pan)) });
    g.connect(p);
    p.connect(this.out);
    p.connect(this.echo);
    for (const [m, a] of [[1, 1], [2.99, 0.12], [5.4, 0.03]] as const) {
      const o = new OscillatorNode(c, { frequency: f * m });
      o.connect(new GainNode(c, { gain: a })).connect(g);
      o.start(t);
      o.stop(t + 2.7);
    }
  }
}
