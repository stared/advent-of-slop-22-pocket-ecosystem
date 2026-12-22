import * as THREE from 'three';
import { quadVertex } from './glsl';

/** Depth of field, a little bloom, and the film. */
export class Post {
  readonly focus = { value: 3 };
  readonly aperture = { value: 1 };
  readonly fog = { value: new THREE.Color() };
  readonly mist = { value: 3 };
  /** The bubble: its middle and radius, and how much of it there is. */
  readonly ball = { value: new THREE.Vector4(0, 0, 0, 0.3) };
  readonly haste = { value: 0 };
  private readonly scene: THREE.WebGLRenderTarget;
  private readonly blurred: THREE.WebGLRenderTarget;
  private readonly glow: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private readonly camera = new THREE.Camera();
  private readonly dof: THREE.RawShaderMaterial;
  private readonly blur: THREE.RawShaderMaterial;
  private readonly even: THREE.RawShaderMaterial;
  private readonly clean: THREE.WebGLRenderTarget;
  private readonly film: THREE.RawShaderMaterial;

  constructor(private readonly renderer: THREE.WebGLRenderer, samples: number) {
    const target = (extra: THREE.RenderTargetOptions = {}) =>
      new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, ...extra });
    this.scene = target({ depthBuffer: true, samples });
    this.scene.depthTexture = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
    this.blurred = target();
    this.clean = target();
    this.glow = [target(), target()];
    this.quad.frustumCulled = false;
    const make = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
      new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: quadVertex, fragmentShader: `precision highp float; precision highp sampler2D; in vec2 vUv; out vec4 o;\n${fragmentShader}`, uniforms, depthTest: false, depthWrite: false });
    this.dof = make(/* glsl */ `
      uniform sampler2D tColor, tDepth;
      uniform vec2 uPx;
      uniform float uNear, uFar, uFocus, uAperture, uMist;
      uniform vec3 uFog;
      float z(vec2 uv) { float d = texture(tDepth, uv).r; return uNear * uFar / (uFar - d * (uFar - uNear)); }
      float coc(float d) { return clamp(abs(1.0 - uFocus / d) * uAperture - 0.0006, 0.0, 0.0085); }
      void main() {
        float d0 = z(vUv), c0 = coc(d0);
        vec3 sum = texture(tColor, vUv).rgb;
        float total = 1.0;
        float turn = 6.2832 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        for (int i = 1; i < 28; i++) {
          float r = sqrt(float(i) / 28.0) * 0.011, a = float(i) * 2.39996 + turn;
          vec2 q = vUv + r * vec2(cos(a) * uPx.x / uPx.y, sin(a));
          float d = z(q), c = coc(d);
          if (d > d0) c = min(c, c0 * 1.5);
          float w = smoothstep(r - 0.0012, r + 0.0012, c);
          vec3 s = min(texture(tColor, q).rgb, vec3(4.0));
          w *= 1.0 + 0.5 * max(s.r, max(s.g, s.b));
          sum += s * w; total += w;
        }
        vec3 c = sum / total;
        float m = 1.0 - exp(-pow(max(d0 - uMist, 0.0) * 0.75, 1.4));
        o = vec4(mix(c, uFog, m), c0);
      }`, { tColor: { value: this.scene.texture }, tDepth: { value: this.scene.depthTexture }, uPx: { value: new THREE.Vector2() }, uNear: { value: 0.1 }, uFar: { value: 60 }, uFocus: this.focus, uAperture: this.aperture, uFog: this.fog, uMist: this.mist });
    // The turned samples leave grain; this evens it out, only where the picture is soft.
    this.even = make(/* glsl */ `
      uniform sampler2D tColor; uniform vec2 uPx;
      void main() {
        vec4 c = texture(tColor, vUv);
        float soft = clamp(c.a * 260.0, 0.0, 1.0);
        if (soft < 0.05) { o = c; return; }
        vec3 s = c.rgb; float t = 1.0;
        for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
          if (i == 0 && j == 0) continue;
          vec4 q = texture(tColor, vUv + vec2(i, j) * uPx * (0.4 + 0.8 * soft));
          float w = smoothstep(0.0, 0.002, q.a) * soft * exp(-float(i * i + j * j) * 0.18);
          s += min(q.rgb, vec3(4.0)) * w; t += w;
        }
        o = vec4(s / t, 1.0);
      }`, { tColor: { value: this.blurred.texture }, uPx: this.dof.uniforms.uPx! });
    this.blur = make(/* glsl */ `
      uniform sampler2D tColor; uniform vec2 uDir; uniform float uCut;
      void main() {
        vec3 s = vec3(0.0); float t = 0.0;
        for (int i = -9; i <= 9; i++) {
          float w = exp(-float(i * i) / 32.0);
          s += w * max(min(texture(tColor, vUv + uDir * float(i)).rgb, vec3(6.0)) - uCut, 0.0); t += w;
        }
        o = vec4(s / t, 1.0);
      }`, { tColor: { value: null }, uDir: { value: new THREE.Vector2() }, uCut: { value: 0 } });
    this.film = make(/* glsl */ `
      uniform sampler2D tColor, tGlow, tDepth; uniform float uTime, uNear, uFar;
      uniform mat4 uEye; uniform vec2 uSpan; uniform vec4 uBall; uniform float uHaste;
      float h(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      void main() {
        vec2 at = vUv;
        vec3 film = vec3(0.0);
        float still = 0.0;
        if (uHaste > 0.004) {
          // A bubble in which time runs ahead: a thin wet membrane, standing in the moss.
          float d = texture(tDepth, vUv).r, z = uNear * uFar / (uFar - d * (uFar - uNear));
          vec3 way = vec3((vUv * 2.0 - 1.0) * uSpan, -1.0);
          vec3 ray = normalize(mat3(uEye) * way), eye = uEye[3].xyz, ground = eye + mat3(uEye) * way * z;
          vec3 out1 = normalize(ground - uBall.xyz);
          // It is never quite round.
          float sway = 0.022 * (sin(out1.x * 4.0 + uTime * 1.3) + sin(out1.z * 5.0 - uTime * 1.7) + sin(out1.y * 6.0 + uTime));
          float away = distance(ground, uBall.xyz) / uBall.w - sway;
          still = smoothstep(0.96, 1.04, away) * uHaste;
          vec3 oc = eye - uBall.xyz;
          float b = dot(oc, ray), disc = b * b - dot(oc, oc) + uBall.w * uBall.w * (1.0 + 2.0 * sway);
          // Where it stands on the ground it leaves a wet line.
          film += vec3(1.0, 0.86, 0.6) * 0.16 * exp(-pow((away - 1.0) * 26.0, 2.0));
          if (disc > 0.0) {
            float t = -b - sqrt(disc), deep = z * length(way);
            if (t > 0.0 && t < deep) {
              // Soft at the very edge, or it would show steps.
              float whole = smoothstep(0.0, 0.035, disc / (uBall.w * uBall.w));
              vec3 n = normalize(oc + ray * t);
              float edge = 1.0 - max(dot(n, -ray), 0.0), rim = pow(edge, 3.0);
              vec3 seen = transpose(mat3(uEye)) * n;
              at -= seen.xy * rim * 0.035 * uHaste * whole;
              // Colours of a soap film, which drains and swirls.
              float thin = 1.4 * n.y + 0.5 * sin(n.x * 5.0 + uTime * 0.9) + 0.4 * sin(n.z * 7.0 - uTime * 0.7 + n.y * 4.0) + edge * 2.0;
              vec3 soap = 0.5 + 0.5 * cos(6.2832 * (thin * 0.55 + vec3(0.0, 0.33, 0.62)));
              film += (mix(vec3(0.75, 0.8, 0.72), soap, 0.55) * (0.02 + 0.42 * rim)) * (0.25 + 0.75 * whole) * (0.5 + 0.5 * smoothstep(-0.2, 0.7, n.y));
              vec3 h = normalize(vec3(-0.45, 0.8, 0.4));
              film += vec3(1.0, 0.95, 0.85) * 0.5 * smoothstep(0.975, 0.995, dot(n, normalize(mat3(uEye) * h))) ;
            }
          }
          film *= uHaste;
        }
        vec3 c = texture(tColor, at).rgb + texture(tGlow, at).rgb * 0.55;
        // Outside, where time nearly stands, light and colour drain a little.
        c = mix(c, mix(vec3(dot(c, vec3(0.3, 0.55, 0.15))), c, 0.45) * vec3(0.6, 0.66, 0.72), still * 0.85);
        c += film * (0.35 + 0.65 * smoothstep(0.0, 0.3, dot(c, vec3(0.4))));
        vec2 q = vUv - 0.5;
        c *= 1.0 - 0.75 * dot(q, q);
        c *= 1.12;
        c = clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
        c = pow(c, vec3(1.0 / 2.2));
        c += (h(gl_FragCoord.xy + fract(uTime) * 91.0) - 0.5) * 0.018;
        o = vec4(c, 1.0);
      }`, { tColor: { value: this.clean.texture }, tGlow: { value: this.glow[1].texture }, uTime: { value: 0 }, tDepth: { value: this.scene.depthTexture }, uNear: { value: 0.1 }, uFar: { value: 60 }, uEye: { value: new THREE.Matrix4() }, uSpan: { value: new THREE.Vector2() }, uBall: this.ball, uHaste: this.haste });
  }

  resize(w: number, h: number): void {
    this.scene.setSize(w, h);
    this.blurred.setSize(w, h);
    this.clean.setSize(w, h);
    for (const g of this.glow) g.setSize(Math.ceil(w / 5), Math.ceil(h / 5));
    (this.dof.uniforms.uPx!.value as THREE.Vector2).set(1 / w, 1 / h);
  }

  private pass(material: THREE.Material, target: THREE.WebGLRenderTarget | null): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quad, this.camera);
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, time: number): void {
    this.renderer.setRenderTarget(this.scene);
    this.renderer.clear();
    this.renderer.render(scene, camera);
    this.dof.uniforms.uNear!.value = camera.near;
    this.dof.uniforms.uFar!.value = camera.far;
    this.pass(this.dof, this.blurred);
    this.pass(this.even, this.clean);
    const { tColor, uDir, uCut } = this.blur.uniforms as Record<string, THREE.IUniform>;
    const [a, b] = this.glow;
    tColor!.value = this.clean.texture; uDir!.value.set(1 / a.width, 0); uCut!.value = 0.75;
    this.pass(this.blur, a);
    tColor!.value = a.texture; uDir!.value.set(0, 1 / a.height); uCut!.value = 0;
    this.pass(this.blur, b);
    const film = this.film.uniforms;
    film.uTime!.value = time;
    film.uNear!.value = camera.near;
    film.uFar!.value = camera.far;
    film.uEye!.value.copy(camera.matrixWorld);
    const tall = Math.tan((camera.fov * Math.PI) / 360);
    film.uSpan!.value.set(tall * camera.aspect, tall);
    this.pass(this.film, null);
  }
}
