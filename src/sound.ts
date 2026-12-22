const CHORDS = [
  [73.42, 110, 146.83, 174.61, 220],
  [58.27, 116.54, 146.83, 174.61, 233.08],
  [87.31, 130.81, 174.61, 220, 261.63],
  [65.41, 98, 130.81, 164.81, 196],
];

/** A quiet room: a slow drone that breathes with the slime, and a plucked note for what happens in the moss. */
export class Sound {
  on = false;
  private context: AudioContext | null = null;
  private out!: GainNode;
  private echo!: GainNode;
  private hum!: BiquadFilterNode;
  private last = 0;
  private drops!: GainNode;
  private voices: OscillatorNode[] = [];
  private chord = 0;
  private nextChord = 0;
  private nextDrip = 0;
  private nextCricket = 0;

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
    // Life stands still in a hidden tab, so let it be silent there.
    document.addEventListener('visibilitychange', () => void (document.hidden ? c.suspend() : c.resume()));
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
    CHORDS[0]!.forEach((f, k) => {
      const o = new OscillatorNode(c, { type: 'triangle', frequency: f, detune: [0, 6, -5, 4, -7][k]! });
      // Each voice swells at its own pace.
      const swell = new GainNode(c, { gain: 0.75 });
      const slow = new OscillatorNode(c, { frequency: 0.031 + 0.017 * k });
      slow.connect(new GainNode(c, { gain: 0.3 })).connect(swell.gain);
      o.connect(swell).connect(this.hum);
      o.start();
      slow.start();
      this.voices.push(o);
    });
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
    if (this.on && this.context !== null) this.drops.gain.setTargetAtTime(0.95 * amount, this.context.currentTime, 0.5);
  }

  /** Called every frame: keeps the drone moving and lets the night in. */
  breathe(phase: number, haste: number, night: number): void {
    const c = this.context;
    if (!this.on || c === null) return;
    const t = c.currentTime;
    if (t > this.nextChord) {
      this.nextChord = t + 19;
      const chord = CHORDS[this.chord++ % CHORDS.length]!;
      this.voices.forEach((o, k) => o.frequency.setTargetAtTime(chord[k]!, t, 1.8));
    }
    if (t > this.nextDrip) {
      if (this.nextDrip > 0) this.drip(t);
      this.nextDrip = t + 2.5 + Math.random() * 8;
    }
    if (night > 0.6 && t > this.nextCricket) {
      this.nextCricket = t + 0.9 + Math.random() * 1.6;
      this.cricket(t, night);
    }
    this.hum.frequency.setTargetAtTime(330 + 140 * Math.sin(phase) + 520 * haste, t, 0.3);
  }

  private blip(t: number, from: number, to: number, length: number, loud: number, pan: number): void {
    const c = this.context!;
    const g = new GainNode(c, { gain: 0 });
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(loud, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + length);
    const o = new OscillatorNode(c, { frequency: from });
    o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(to, t + length);
    const p = new StereoPannerNode(c, { pan });
    o.connect(g).connect(p);
    p.connect(this.out);
    p.connect(this.echo);
    o.start(t);
    o.stop(t + length + 0.02);
  }

  /** A drop falls into the pool. */
  private drip(t: number): void {
    const f = 620 + Math.random() * 700;
    const pan = Math.random() * 1.2 - 0.6;
    this.blip(t, f, f * 1.9, 0.09, 0.07, pan);
    if (Math.random() < 0.5) this.blip(t + 0.13, f * 1.25, f * 2.2, 0.07, 0.03, pan);
  }

  private cricket(t: number, night: number): void {
    const pan = Math.random() < 0.5 ? -0.7 : 0.55;
    for (let k = 0; k < 3; k++) this.blip(t + k * 0.055, 4300 + pan * 300, 4250 + pan * 300, 0.04, 0.02 * night, pan);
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
