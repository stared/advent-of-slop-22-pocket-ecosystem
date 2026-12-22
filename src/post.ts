import * as THREE from 'three';
import { quadVertex } from './glsl';

/** Depth of field, a little bloom, and the film. */
export class Post {
  readonly focus = { value: 3 };
  readonly aperture = { value: 1 };
  readonly fog = { value: new THREE.Color() };
  readonly mist = { value: 3 };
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
        for (int i = 1; i < 40; i++) {
          float r = sqrt(float(i) / 40.0) * 0.011, a = float(i) * 2.39996 + turn;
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
      uniform sampler2D tColor, tGlow; uniform float uTime;
      float h(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      void main() {
        vec3 c = texture(tColor, vUv).rgb + texture(tGlow, vUv).rgb * 0.55;
        vec2 q = vUv - 0.5;
        c *= 1.0 - 0.75 * dot(q, q);
        c *= 1.12;
        c = clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
        c = pow(c, vec3(1.0 / 2.2));
        c += (h(gl_FragCoord.xy + fract(uTime) * 91.0) - 0.5) * 0.018;
        o = vec4(c, 1.0);
      }`, { tColor: { value: this.clean.texture }, tGlow: { value: this.glow[1].texture }, uTime: { value: 0 } });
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
    this.film.uniforms.uTime!.value = time;
    this.pass(this.film, null);
  }
}
