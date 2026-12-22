import * as THREE from 'three';
import './style.css';
import { RUSH } from './glsl';
import { BURST, Life } from './life';
import { Post } from './post';
import { Sim } from './sim';
import { Sound } from './sound';
import { Terrain } from './terrain';
import { NAMES, genus } from './strains';
import { Panel } from './ui';
import { FERNS, World } from './world';

const canvas = document.querySelector<HTMLCanvasElement>('#jar')!;
const params = new URLSearchParams(location.search);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const small = Math.min(screen.width, screen.height) < 600 || matchMedia('(pointer: coarse)').matches;

/** Steps of life in a second. */
const PACE = 18;
/** How far the bubble reaches in which it does. */
const BUBBLE = 0.3;
/** A press shorter than this sows, in milliseconds. */
const CLICK = 280;
const LOST = 'pocket-ecosystem-lost';
const fail = (why = 'This needs WebGL 2 with float textures, which this browser does not offer. Try a recent Chrome, Firefox or Safari.'): void => {
  const note = document.createElement('p');
  note.className = 'failure';
  note.textContent = why;
  document.querySelector('#app')!.replaceChildren(note);
};

const start = (): void => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const full = gl.getExtension('EXT_color_buffer_float') !== null;
  if (!full && gl.getExtension('EXT_color_buffer_half_float') === null) return fail();
  renderer.autoClear = false;
  renderer.setClearColor(0x000000, 0);

  const sunDir = new THREE.Vector3(0.5, 0.6, 0.3).normalize();
  const terrain = new Terrain(gl.getExtension('OES_texture_float_linear') !== null);
  const sim = new Sim(renderer, terrain, sunDir, { side: small ? 256 : 512, grid: small ? 640 : 1024, full });
  const life = new Life(sim, terrain);
  const world = new World(sim, terrain, sunDir, small ? 0.55 : 1);
  const post = new Post(renderer, small ? 2 : 4);
  const panel = new Panel();
  const sound = new Sound();
  const camera = new THREE.PerspectiveCamera(27, 1, 0.03, 60);

  // View
  const view = { turn: 0.35, tilt: 0.52, far: 1.95, x: -0.08, z: 0.02 };
  const goal = { ...view };
  let scale = Math.min(devicePixelRatio, 1.5);
  const resize = (): void => {
    const w = innerWidth;
    const h = innerHeight;
    renderer.setPixelRatio(1);
    renderer.setSize(Math.round(w * scale), Math.round(h * scale), false);
    post.resize(Math.round(w * scale), Math.round(h * scale));
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    world.shared.uScale!.value = (h * scale) / Math.tan((camera.fov * Math.PI) / 360) / 2;
  };
  // A lost context takes the whole patch with it, so begin again.
  // Losing it again within a minute means that it does not fit here, and trying on would never end.
  canvas.addEventListener('webglcontextlost', () => {
    let again = true;
    try {
      again = Date.now() - Number(sessionStorage.getItem(LOST) ?? 0) < 60_000;
      sessionStorage.setItem(LOST, String(Date.now()));
    } catch {
      // Without storage there is no telling, so do not risk reloading for ever.
    }
    if (again) fail('The graphics memory ran out here. Closing other tabs, or a larger device, may help.');
    else setTimeout(() => location.reload(), 1500);
  });
  addEventListener('resize', resize);
  resize();

  // Pointer: over the ground it warms, held still it lets time race, dragged it turns the view.
  const pointer = new THREE.Vector2(9, 9);
  const touches = new Map<number, { x: number; y: number }>();
  const ray = new THREE.Raycaster();
  let over: THREE.Vector3 | null = null;
  let inside = false;
  let held = false;
  let turning = false;
  let lastTouch = -99;
  let pressed = { x: 0, y: 0, at: 0 };
  let haste = 0;
  let pinch = 0;
  const pick = (): THREE.Vector3 | null => {
    if (!inside) return null;
    ray.setFromCamera(pointer, camera);
    return terrain.hit(ray.ray);
  };
  let lastMove = 0;
  addEventListener('pointermove', () => (lastMove = clock));
  for (const kind of ['keydown', 'pointerdown', 'pointerup']) addEventListener(kind, () => (lastMove = clock));
  const place = (e: PointerEvent): void => {
    pointer.set((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2);
    inside = true;
  };
  const orbit = (dx: number, dy: number): void => {
    goal.turn += dx * 0.006;
    goal.tilt = Math.min(1.5, Math.max(0.3, goal.tilt + dy * 0.005));
    lastTouch = clock;
  };
  const zoom = (factor: number, toward: THREE.Vector3 | null): void => {
    const before = goal.far;
    goal.far = Math.min(2.9, Math.max(0.28, goal.far * factor));
    const k = 1 - goal.far / before;
    if (toward !== null && k > 0) {
      goal.x += (toward.x - goal.x) * k;
      goal.z += (toward.z - goal.z) * k;
    }
    const reach = Math.max(0.12, 0.95 - goal.far * 0.32);
    goal.x = Math.min(reach, Math.max(-reach, goal.x));
    goal.z = Math.min(reach, Math.max(-reach, goal.z));
    lastTouch = clock;
  };
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    place(e);
    over = pick();
    if (touches.size === 2) {
      held = false;
      turning = true;
      pinch = 0;
    } else if (over === null || e.button === 2 || e.shiftKey) turning = true;
    else {
      held = true;
      pressed = { x: e.clientX, y: e.clientY, at: performance.now() };
    }
    canvas.classList.toggle('turning', turning);
  });
  canvas.addEventListener('pointermove', (e) => {
    const from = touches.get(e.pointerId);
    // A quick drag turns; once time is racing, the warmth can be moved about.
    if (held && touches.size === 1 && performance.now() - pressed.at < 350 && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 9) {
      held = false;
      turning = true;
      canvas.classList.add('turning');
    }
    if (from !== undefined && turning) {
      orbit((e.clientX - from.x) / touches.size, (e.clientY - from.y) / touches.size);
    }
    if (from !== undefined) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) {
      const [a, b] = [...touches.values()];
      const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      if (pinch > 0) zoom(pinch / d, null);
      pinch = d;
    }
    place(e);
  });
  const release = (e: PointerEvent): void => {
    // A short click sows.
    if (e.type === 'pointerup' && held && touches.size === 1 && performance.now() - pressed.at < CLICK && over !== null) {
      const tag = life.plant(over.x, over.z);
      if (tag !== null) {
        sim.pulse.set(over.x, over.z, 0, 1);
        panel.news(`You sowed ${NAMES[genus(tag)]} here.`, [{ x: over.x, z: over.z, genus: genus(tag), fixed: true }]);
        sound.note(tag, over.x, 0.8, 1);
      }
    }
    touches.delete(e.pointerId);
    held = false;
    pinch = 0;
    if (touches.size === 0) turning = false;
    if (e.pointerType === 'touch' && touches.size === 0) inside = false;
    canvas.classList.toggle('turning', turning);
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => (inside = touches.size > 0));
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.004), over);
  }, { passive: false });
  let spaceHeld = false;
  canvas.addEventListener('keydown', (e) => {
    const turn = { ArrowLeft: [-14, 0], ArrowRight: [14, 0], ArrowUp: [0, 14], ArrowDown: [0, -14] }[e.key];
    if (turn !== undefined) orbit(turn[0]!, turn[1]!);
    else if (e.key === '+' || e.key === '=') zoom(0.9, null);
    else if (e.key === '-') zoom(1.1, null);
    else if (e.key === ' ') spaceHeld = true;
    else return;
    e.preventDefault();
  });
  addEventListener('keyup', (e) => { if (e.key === ' ') spaceHeld = false; });
  addEventListener('blur', () => (held = spaceHeld = false));

  const soundButton = document.querySelector<HTMLButtonElement>('#sound')!;
  soundButton.addEventListener('click', () => {
    const on = sound.toggle();
    soundButton.textContent = on ? 'Sound off' : 'Sound on';
  });
  const notes = document.querySelector<HTMLDialogElement>('#notes')!;
  document.querySelector('#open-notes')!.addEventListener('click', () => notes.showModal());
  notes.addEventListener('click', (e) => { if (e.target === notes) notes.close(); });
  life.onNews = (text, places) => panel.news(text, places);
  // From the list to the largest colony of a kind.
  panel.onVisit = (k) => {
    const at = life.colony(k, (x, z) => Math.max(Math.abs(x), Math.abs(z)) < 0.85) ?? life.colony(k);
    if (at === null) return panel.news(`There is no ${NAMES[k]} here now. Click the ground to sow what is missing.`);
    const near = (v: number): number => Math.min(0.75, Math.max(-0.75, v));
    Object.assign(goal, { x: near(at.x), z: near(at.z), far: 0.95, tilt: 0.7 });
    lastTouch = clock;
    panel.mark([at], 7000);
  };
  life.onEvent = (kind, tag, x) => sound.note(tag, x, kind === 'burst' ? 0.9 : 0.45, kind === 'burst' ? 1 : kind === 'land' ? 0 : -1);

  // Sun: a day lasts about ten minutes, and nearly stands still while the bubble is open.
  let hours = 0;
  const DAY = 10800;
  const color = (u: string, day: number, night: [number, number, number], low: [number, number, number], high: [number, number, number], dusk: number): void => {
    const lit = high.map((v, k) => v * (1 - dusk) + low[k]! * dusk);
    (world.shared[u]!.value as THREE.Color).setRGB(...(lit.map((v, k) => v * day + night[k]! * (1 - day)) as [number, number, number]));
  };
  const shine = (): void => {
    const t = (hours / DAY + 0.14) % 1;
    // Two thirds of the cycle are day.
    const sun = t < 0.66 ? t / 0.66 : (t - 0.66) / 0.34;
    const isDay = t < 0.66;
    const rise = Math.sin(Math.PI * sun);
    const edge = Math.min(1, rise * 5);
    const day = isDay ? 0.5 + 0.5 * edge : 0.5 - 0.5 * edge;
    const an = -0.6 + sun * 2.3;
    const up = 0.2 + 0.75 * rise;
    sunDir.set(Math.cos(an) * 0.8, up, -Math.sin(an) * 0.75 + 0.15).normalize();
    const dusk = 1 - Math.min(1, rise * 1.6);
    const strength = 0.25 + 0.75 * edge;
    color('uSunCol', day, [0.32, 0.42, 0.66], [2.9, 1.4, 0.6], [2.35, 2.0, 1.5], dusk);
    (world.shared.uSunCol!.value as THREE.Color).multiplyScalar(strength * (1 - 0.72 * rain));
    color('uSkyCol', day, [0.1, 0.15, 0.24], [0.28, 0.27, 0.35], [0.26, 0.33, 0.35], dusk);
    color('uGroundCol', day, [0.03, 0.045, 0.05], [0.12, 0.08, 0.06], [0.1, 0.11, 0.07], dusk);
    color('uFog', day, [0.018, 0.034, 0.042], [0.12, 0.075, 0.06], [0.06, 0.09, 0.072], dusk);
    color('uTop', day, [0.012, 0.024, 0.04], [0.07, 0.07, 0.085], [0.035, 0.06, 0.046], dusk);
    world.shared.uNight!.value = 1 - day;
    sim.day = day * edge;
  };

  // Weather: a shower every few minutes, which the ground remembers for a while.
  let rain = 0;
  let damp = 0;
  let shower = params.has('rain') ? { from: 0, until: 1e9 } : { from: 110, until: 150 };
  const weather = (dt: number): void => {
    if (clock > shower.until) shower = { from: clock + 150 + Math.random() * 160, until: 0 };
    if (shower.until === 0) shower.until = shower.from + 30 + Math.random() * 25;
    const falling = clock > shower.from;
    if (falling && rain === 0) panel.news('Rain. Bacteria will bloom, and slime will follow them.');
    rain = falling ? Math.min(1, rain + dt / 7) : Math.max(0, rain - dt / 9);
    damp += ((rain > 0.2 ? 1 : 0) - damp) * (1 - Math.exp(-dt / (rain > 0.2 ? 9 : 45)));
    world.shared.uRain!.value = rain * 0.9;
    world.shared.uDamp!.value = sim.damp = damp;
    sound.rain(rain);
    life.rain = rain;
  };

  let clock = 0;
  /** The bubble is explained once. */
  let told = false;
  let nextLook = 0;
  let nextCheck = 0;
  let previous = performance.now();
  let owed = 0;
  let sinceSample = 0;
  let slow = 0;
  /** The patch as it was when time began to race. */
  let before: typeof life.agents | null = null;
  // A browser may cap the frame rate, to save the battery for one. Then drawing less would only blur.
  let limit = 0.021;
  let mean = 0.016;
  let probe = 0;
  let idle: number[] = [];
  const target = new THREE.Vector3();

  const advance = (steps: number): void => {
    for (let k = 0; k < steps; k++) {
      if (sim.pulse.w > 0) {
        sim.pulse.z += 0.011;
        sim.pulse.w = Math.max(0, 1 - sim.pulse.z / 0.9);
      }
      sim.step();
    }
    sinceSample += steps;
    if (sinceSample >= 24) {
      sinceSample = 0;
      void sim.sample().then((s) => {
        if (s === null) return;
        life.observe(s.agents, s.share);
        panel.draw(life);
      });
    }
  };

  // Left alone, the camera wanders: close to what is fruiting, then back to see the whole patch.
  let nextVisit = 24;
  let wandering = 0;
  /** Whether a fern would stand between the camera and a place, seen from where the camera turns now. */
  const screened = (x: number, z: number, far: number): boolean => FERNS.some(([fx, fz]) => {
    // The camera is turning, so look a little ahead of it.
    const turn = goal.turn + 0.2;
    const along = (fx - x) * Math.sin(turn) + (fz - z) * Math.cos(turn);
    const aside = Math.abs((fx - x) * Math.cos(turn) - (fz - z) * Math.sin(turn));
    return along > 0.08 && along < far + 0.2 && aside < 0.38;
  });
  const wander = (dt: number): void => {
    document.body.classList.toggle('watching', !held && !spaceHeld && clock - Math.max(lastTouch, lastMove) > 12 && opening === 0 && clock > 40);
    const alone = !calm && !turning && clock - lastTouch > 4 && (over === null || opening > 0);
    if (!alone) nextVisit = Math.max(nextVisit, clock + 20);
    wandering += ((alone && (clock > nextVisit - 31 || opening > 0) ? 1 : 0) - wandering) * (1 - Math.exp(-dt * 2));
    if (!alone) return;
    goal.turn += dt * 0.012;
    if (clock < nextVisit) return;
    nextVisit = clock + 32;
    const sights = life.fruitings.filter((f) => f.age > 200 && f.age < BURST && Math.max(Math.abs(f.x), Math.abs(f.z)) < 0.65 && !screened(f.x, f.z, 1.1));
    const sight = goal.far > 1.7 ? sights[Math.floor(Math.random() * sights.length)] : undefined;
    // Or a front between two strains, from above.
    const other = goal.far > 1.7 ? Math.random() : 1;
    const front = other < 0.4 ? life.front() : null;
    if (front !== null && !screened(front.x, front.z, 0.35)) Object.assign(goal, { x: front.x, z: front.z, far: 0.42 + Math.random() * 0.15, tilt: 0.85 + Math.random() * 0.35 });
    else if (sight === undefined) Object.assign(goal, { x: -0.08, z: 0.02, far: 1.95, tilt: 0.52 });
    else Object.assign(goal, { x: sight.x, z: sight.z, far: 0.8 + Math.random() * 0.4, tilt: 0.42 + Math.random() * 0.25 });
  };

  const spot = new THREE.Vector3();
  const onScreen = (x: number, z: number): [number, number] | null => {
    spot.set(x, terrain.height(x, z) + 0.01, z).project(camera);
    return spot.z > 1 ? null : [((spot.x + 1) / 2) * innerWidth, ((1 - spot.y) / 2) * innerHeight];
  };
  // In view, and not under the texts at the edges or behind a fern.
  life.inView = (x, z) => {
    const at = onScreen(x, z);
    return at !== null && at[0] > innerWidth * 0.12 && at[0] < innerWidth * 0.85 && at[1] > innerHeight * 0.24 && at[1] < innerHeight * 0.8 && !screened(x, z, view.far);
  };
  let wind = 0;
  const draw = (dt: number): void => {
    wander(dt);
    const ease = 1 - Math.exp(-dt * (4 - 3.78 * wandering));
    for (const k of ['turn', 'tilt', 'far', 'x', 'z'] as const) view[k] += (goal[k] - view[k]) * ease;
    const portrait = Math.max(1, 1.12 / camera.aspect);
    const far = view.far * (1 + (portrait - 1) * 0.35);
    const close = Math.min(1, Math.max(0, (2.6 - view.far) / 1.8));
    target.set(view.x, terrain.height(view.x, view.z) * close, view.z);
    camera.position.set(
      target.x + Math.sin(view.turn) * Math.cos(view.tilt) * far,
      target.y + Math.sin(view.tilt) * far,
      target.z + Math.cos(view.turn) * Math.cos(view.tilt) * far,
    );
    camera.position.y = Math.max(camera.position.y, terrain.height(camera.position.x, camera.position.z) + 0.08);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    const sharp = over ?? target;
    const depth = Math.max(0.2, sharp.clone().sub(camera.position).dot(camera.getWorldDirection(new THREE.Vector3())));
    post.focus.value += (depth - post.focus.value) * (1 - Math.exp(-dt * 4));
    post.aperture.value = 0.017 + 0.008 * close;
    post.fog.value.copy(world.shared.uFog!.value as THREE.Color);
    post.mist.value = far * 1.12;
    (world.shared.uCam!.value as THREE.Vector3).copy(camera.position);
    // The body follows the particles at its own unhurried pace.
    sim.drawSkin(Math.exp(-dt * (2.6 + 5 * haste)));
    // Outside the bubble even the wind holds its breath.
    wind += dt * (1 - 0.8 * haste);
    const lit = panel.lit;
    const show = world.shared.uLit!.value as THREE.Vector3;
    if (lit.length > 0) show.set(lit[0]!, lit[1] ?? -1, show.z);
    show.z += ((lit.length > 0 ? (panel.picked >= 0 ? 1 : 0.6) : 0) - show.z) * (1 - Math.exp(-dt * 2.5));
    world.update(life, wind);
    sim.light(wind);
    post.haste.value = sim.bubble.w;
    post.ball.value.set(sim.bubble.x, terrain.height(sim.bubble.x, sim.bubble.y), sim.bubble.y, sim.bubble.z);
    post.render(world.scene, camera, clock);
    panel.follow(onScreen);
  };

  const frame = (now: number): void => {
    requestAnimationFrame(frame);
    // The first frame may be stamped before the clock was read.
    const real = Math.max(0, now - previous) / 1000;
    previous = now;
    if (probe > 0) {
      // Nothing is drawn for a few frames: this is the pace of the browser itself.
      if (--probe < 9) idle.push(real);
      if (probe > 0) return;
      // The middle one of nine, so that a single hitch does not pass for the pace.
      limit = Math.max(0.021, idle.sort((a, b) => a - b)[4]! * 1.25);
      // Already as fast as the browser goes.
      if (mean < limit) return;
      if (scale > 0.55) {
        scale *= 0.85;
        resize();
      }
      return;
    }
    const dt = Math.min(0.05, real);
    clock += dt;
    // Keep it smooth with fewer pixels.
    // Longer gaps are a hidden tab. One long frame is a hitch, and it takes a few in a row to count.
    if (real < 2) {
      const blend = 1 - Math.exp(-Math.min(real, 0.25) * 1.5);
      slow += ((real > limit ? 1 : 0) - slow) * blend;
      mean += (real - mean) * blend;
    }
    if (mean < limit * 0.6) limit = 0.021;
    if (slow > 0.6) {
      slow = 0;
      if (scale > 0.55) {
        probe = 11;
        idle = [];
      }
    }

    over = turning ? null : pick();
    // A click is over before the bubble begins.
    const racing = (held && performance.now() - pressed.at > CLICK) || spaceHeld;
    if (racing && haste > 0.5 && !told) {
      told = true;
      panel.news('Inside the bubble time runs eight times faster. Outside, it nearly stands still.');
    }
    if (racing && before === null) {
      const at = over ?? target;
      if (haste < 0.05) sim.bubble.set(at.x, at.z, 0.02, 0);
      before = life.agents;
    }
    if (!racing && before !== null) {
      const news = haste > 0.75 ? life.since(before, sim.bubble.x, sim.bubble.y, BUBBLE) : null;
      if (news !== null) panel.news(news.text, news.places);
      before = null;
    }
    haste += ((racing ? 1 : 0) - haste) * (1 - Math.exp(-dt * 1.1));
    // The bubble swells from the pointer, drifts after it like something heavy, and sinks away when let go.
    sim.bubble.w = haste < 0.002 ? 0 : haste;
    sim.bubble.z += ((racing ? BUBBLE * (1 + 0.02 * Math.sin(clock * 1.6)) : 0.02) - sim.bubble.z) * (1 - Math.exp(-dt * (racing ? 1.7 : 1.1)));
    if (racing && over !== null) {
      sim.bubble.x += (over.x - sim.bubble.x) * (1 - Math.exp(-dt * 2.2));
      sim.bubble.y += (over.z - sim.bubble.y) * (1 - Math.exp(-dt * 2.2));
    }
    const heat = over === null ? 0 : 0.75;
    sim.warm.w += (heat - sim.warm.w) * (1 - Math.exp(-dt * 4));
    if (over !== null) {
      sim.warm.x = over.x;
      sim.warm.y = over.z;
      (world.shared.uWarmPos!.value as THREE.Vector3).copy(over);
    }
    if (opening > 0) opening = Math.max(0, opening - dt / 26);
    const pace = PACE * (1 + (RUSH - 1) * Math.max(haste, opening > 0 ? 0.3 : 0));
    owed += dt * pace;
    const steps = Math.min(8, Math.floor(owed));
    owed = Math.min(1, owed - steps);
    if (steps > 0) advance(steps);
    // Spores and fruiting bodies move with every frame, also between the steps.
    hours += dt * PACE * (1 - 0.8 * haste);
    life.update(dt * pace, sim.warm.x, sim.warm.y, sim.warm.w, (x, z) => sim.flow(x, z));
    if (clock > nextCheck) {
      nextCheck = clock + 0.12;
      void panel.check(life, (x, z) => sim.look(x, z));
    }
    // The panel names what is drawn under the pointer now.
    if (over !== null && clock > nextLook) {
      nextLook = clock + 0.2;
      const { x, z } = over;
      void sim.look(x, z).then((kind) => kind !== null && panel.point(life, x, z, kind));
    }
    weather(dt);
    shine();
    sound.breathe(clock * 0.35, haste, world.shared.uNight!.value as number);
    draw(dt);
  };

  panel.intro();
  shine();
  // `?age=4000` opens an older patch, and `?view=turn,tilt,distance,x,z` sets the camera, for screenshots and tests.
  const shot = params.get('view')?.split(',').map(Number);
  if (shot?.length === 5) {
    (['turn', 'tilt', 'far', 'x', 'z'] as const).forEach((k, i) => (view[k] = goal[k] = shot[i]!));
    lastTouch = 1e9;
  }
  const age = Number(params.get('age') ?? 700);
  // The opening: close to one young plasmodium, then slowly back while the first networks spread.
  let opening = shot === undefined && !params.has('age') ? 1 : 0;
  const grow = async (): Promise<void> => {
    while (sim.steps < age) {
      for (let k = 0; k < 24; k += 4) {
        for (let j = 0; j < 4; j++) sim.step();
        life.update(4, 9, 9, 0);
      }
      const s = await sim.sample();
      if (s !== null) life.observe(s.agents, s.share);
    }
    if (opening > 0 && !calm) {
      const first = life.agents.reduce((best, a) => (Math.hypot(a.x, a.z) < Math.hypot(best.x, best.z) ? a : best), life.agents[0]!);
      Object.assign(view, { x: first.x, z: first.z, far: 0.5, tilt: 0.5, turn: 0.05 });
      wandering = 1;
      nextVisit = 50;
    }
    hours = sim.steps;
    shine();
    panel.draw(life);
    previous = performance.now();
    document.documentElement.dataset.ready = 'yes';
    requestAnimationFrame(frame);
  };
  void grow();
  if (params.has('debug')) Object.assign(window, { jar: { panel, sound, sim, life, view, goal, world, post, renderer, terrain, screen: (x: number, z: number) => { const v = new THREE.Vector3(x, terrain.height(x, z), z).project(camera); return [((v.x + 1) / 2) * innerWidth, ((1 - v.y) / 2) * innerHeight]; }, stats: () => ({ scale, slow, limit, steps: sim.steps }) } });
};

try {
  start();
} catch (error) {
  console.error(error);
  fail();
}
