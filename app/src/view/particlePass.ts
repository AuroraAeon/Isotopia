import {
  AddEquation,
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  CustomBlending,
  HalfFloatType,
  LinearFilter,
  NoBlending,
  OneFactor,
  OneMinusSrcAlphaFactor,
  OrthographicCamera,
  Points,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  WebGLRenderTarget,
  Mesh,
  type Camera,
  type RenderTargetOptions,
  type TextureDataType,
  type WebGLRenderer,
} from 'three'
import { isLightGround, type FlightParams, type ParticleField } from './particles.ts'
import type { Look } from './style.ts'

export type ParticlePassRenderArgs = {
  width: number
  height: number
  camera: Camera
  look: Look
  flight: FlightParams
  particleAlpha: number
  focusDistance: number
  renderRadius: number
}

const BLOOM_LEVELS = 5

const DRAW_VS = `
attribute vec4 aFrom;
attribute vec4 aFromCol;
attribute vec4 aTo;
attribute vec4 aToCol;
attribute float aFromDelay;
attribute float aDelay;
attribute vec4 aSeed;

uniform float uT;
uniform float uFlightSeconds;
uniform float uStaggerSeconds;
uniform float uSwirl;
uniform float uInvScale;
uniform float uDissolveScatter;
uniform float uDissolve;
uniform float uSettle;
uniform float uIsOrtho;
uniform float uProjScale;
uniform float uFocus;
uniform float uAperture;
uniform float uFog;
uniform float uMinPx;

varying vec4 vCol;
varying float vSoft;

void main() {
  float rawLife;
  if (uFlightSeconds <= 1e-6) {
    rawLife = uT > 0.0 ? 1.0 : 0.0;
  } else {
    float denom = uFlightSeconds * (0.82 + 0.36 * aSeed.x);
    rawLife = clamp((uT - aDelay * uStaggerSeconds) / denom, 0.0, 1.0);
  }

  float invLife = max(0.0, 1.0 - rawLife);
  float life = rawLife >= 1.0 ? 1.0 : 1.0 - pow(invLife, 1.8);
  float e = life * life * life * (life * (life * 6.0 - 15.0) + 10.0);
  float mid = 4.0 * e * (1.0 - e);

  vec4 p = mix(aFrom, aTo, e);
  vec4 c = mix(aFromCol, aToCol, e);

  float reach = min(1.0, distance(aFrom.xyz, aTo.xyz) * uInvScale * 0.7);
  if (mid > 0.0 || uDissolveScatter > 0.0) {
    vec3 q = p.xyz * uInvScale * 1.35 + aSeed.y * 0.35;
    vec3 drift = vec3(
      sin(q.y * 1.7 + 1.3) + cos(q.z * 1.3),
      sin(q.z * 1.6 + 4.1) + cos(q.x * 1.4 + 0.7),
      sin(q.x * 1.5 + 2.2) + cos(q.y * 1.2 + 5.0)
    );
    float swirlAmp = (mid * reach * uSwirl * (0.55 + 0.9 * aSeed.z)) / uInvScale;
    float breathAmp = (uDissolveScatter * 0.12 * (0.55 + 0.9 * aSeed.z)) / uInvScale;
    p.xyz += drift * (swirlAmp + breathAmp);
  }
  float dWave = clamp((uDissolve - aFromDelay * 0.52) / 0.48, 0.0, 1.0);
  float born = dWave * dWave * dWave * (dWave * (dWave * 6.0 - 15.0) + 10.0);
  float sWave = clamp((uSettle - 0.10 - aDelay * 0.45) / 0.45, 0.0, 1.0);
  float vanish = sWave * sWave * sWave * (sWave * (sWave * 6.0 - 15.0) + 10.0);
  float vis = born * (1.0 - vanish);
  p.w *= mix(0.45, 1.0, vis);
  c.a *= (1.0 + mid * 0.35) * vis;

  vec4 viewPos = modelViewMatrix * vec4(p.xyz, 1.0);
  gl_Position = projectionMatrix * viewPos;
  float viewDepth = max(-viewPos.z, 0.05);

  float sharp;
  float blur;
  float nearFade;
  float fogFade;
  if (uIsOrtho > 0.5) {
    sharp = p.w * uProjScale;
    blur = 0.0;
    nearFade = 1.0;
    fogFade = exp(-max(0.0, (viewDepth - uFocus) * uInvScale) * uFog);
  } else {
    sharp = p.w * uProjScale / viewDepth;
    blur = abs(viewDepth - uFocus) * uInvScale / max(viewDepth * uInvScale, 0.05) * uAperture * uProjScale * 0.34;
    nearFade = smoothstep(0.04, 0.3, viewDepth * uInvScale);
    fogFade = exp(-max(0.0, viewDepth * uInvScale - 0.4) * uFog);
  }

  float px = min(sharp + blur, 96.0);
  float shown = max(px, uMinPx);
  c.a *= (sharp * sharp) / max(shown * shown, 1e-6) * fogFade * nearFade;

  if (vis <= 0.002 || c.a < 0.0004 || -viewPos.z <= 0.02) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
  } else {
    gl_PointSize = shown;
  }
  vSoft = clamp(blur / max(px, 0.001), 0.0, 1.0);
  vCol = c;
}
`

const DRAW_FS = `
precision highp float;
varying vec4 vCol;
varying float vSoft;

void main() {
  float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
  if (d > 1.0) discard;
  float sharpCore = 1.7 * smoothstep(1.0, 0.1, d);
  float bokehRing = smoothstep(1.0, 0.82, d) * (0.82 + 0.3 * d * d);
  float a = vCol.a * mix(sharpCore, bokehRing, vSoft);
  if (a <= 0.0) discard;
  gl_FragColor = vec4(vCol.rgb * a, a);
}
`

const QUAD_VS = `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

const DOWN_FS = `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uPx;
varying vec2 vUv;

void main() {
  vec4 c = texture2D(uTex, vUv) * 0.25;
  c += (
    texture2D(uTex, vUv + uPx) +
    texture2D(uTex, vUv - uPx) +
    texture2D(uTex, vUv + vec2(uPx.x, -uPx.y)) +
    texture2D(uTex, vUv + vec2(-uPx.x, uPx.y))
  ) * 0.1875;
  gl_FragColor = c;
}
`

const UP_FS = `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uPx;
uniform float uGain;
varying vec2 vUv;

void main() {
  vec4 s = texture2D(uTex, vUv) * 4.0;
  s += (
    texture2D(uTex, vUv + vec2(uPx.x, 0.0)) +
    texture2D(uTex, vUv - vec2(uPx.x, 0.0)) +
    texture2D(uTex, vUv + vec2(0.0, uPx.y)) +
    texture2D(uTex, vUv - vec2(0.0, uPx.y))
  ) * 2.0;
  s += texture2D(uTex, vUv + uPx) +
       texture2D(uTex, vUv - uPx) +
       texture2D(uTex, vUv + vec2(uPx.x, -uPx.y)) +
       texture2D(uTex, vUv + vec2(-uPx.x, uPx.y));
  gl_FragColor = (s / 16.0) * uGain;
}
`

const FINAL_FS = `
precision highp float;
uniform sampler2D uTex;
uniform sampler2D uBloom;
uniform float uLight;
uniform float uGain;
uniform float uGlow;
uniform float uParticleAlpha;
varying vec2 vUv;

float noise(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  vec4 s = texture2D(uTex, vUv);
  vec4 b = texture2D(uBloom, vUv);
  float n = (noise(gl_FragCoord.xy) - 0.5) / 255.0;
  vec4 o;
  if (uLight > 0.5) {
    vec4 ink = s + b * uGlow;
    float cover = clamp(1.0 - exp(-ink.a * uGain) + n * 1.6 * step(0.001, ink.a), 0.0, 1.0);
    o = vec4(ink.rgb / max(ink.a, 1e-5) * cover, cover);
  } else {
    vec3 light = 1.0 - exp(-(s.rgb + b.rgb * uGlow) * uGain);
    float a = max(light.r, max(light.g, light.b));
    o = vec4(max(light + n * 1.4 * step(0.001, a), 0.0), a);
  }
  o *= uParticleAlpha;
  gl_FragColor = o;
}
`

const SCENE_FADE_FS = `
precision highp float;
uniform sampler2D uTex;
uniform float uMeshAlpha;
uniform vec2 uPx;
varying vec2 vUv;

void main() {
  if (uMeshAlpha <= 0.0) {
    gl_FragColor = vec4(0.0);
    return;
  }
  vec4 tex = texture2D(uTex, vUv);
  float blurPx = 1.25 * pow(clamp(1.0 - uMeshAlpha, 0.0, 1.0), 1.6);
  if (blurPx > 0.02) {
    vec2 o = uPx * blurPx;
    vec4 soft = tex * 4.0 +
      texture2D(uTex, vUv + o) +
      texture2D(uTex, vUv - o) +
      texture2D(uTex, vUv + vec2(o.x, -o.y)) +
      texture2D(uTex, vUv + vec2(-o.x, o.y));
    tex = soft * 0.125;
  }
  if (tex.a <= 1e-5) {
    gl_FragColor = vec4(0.0);
    return;
  }
  vec3 straightLin = max(tex.rgb / tex.a, vec3(0.0));
  vec3 lo = straightLin * 12.92;
  vec3 hi = 1.055 * pow(max(straightLin, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055;
  vec3 srgb = mix(lo, hi, step(vec3(0.0031308), straightLin));
  float a = tex.a * uMeshAlpha;
  gl_FragColor = vec4(srgb * a, a);
}
`

function probeHalfFloat(renderer: WebGLRenderer): boolean {
  const gl = renderer.getContext() as WebGL2RenderingContext | null
  if (!gl || gl.isContextLost()) return false
  return Boolean(
    gl.getExtension('EXT_color_buffer_float') ||
    gl.getExtension('EXT_color_buffer_half_float'),
  )
}

function createTarget(
  width: number,
  height: number,
  type: TextureDataType,
  depthBuffer: boolean,
  samples = 0,
): WebGLRenderTarget {
  const options: RenderTargetOptions = {
    type,
    format: RGBAFormat,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping,
    wrapT: ClampToEdgeWrapping,
    depthBuffer,
    stencilBuffer: false,
    generateMipmaps: false,
    samples,
  }
  return new WebGLRenderTarget(width, height, options)
}

export class ParticlePass {
  private seeds: Float32Array
  private canHalfFloat = false
  private canColorBufferFloat = false
  private maxSamples = 0
  private count = 0
  private lastFrom: ParticleField | null = null
  private lastTo: ParticleField | null = null

  private pointsGeometry!: BufferGeometry
  private pointsScene!: Scene
  private pointsMesh!: Points<BufferGeometry, ShaderMaterial>

  private quadGeometry!: BufferGeometry
  private quadScene!: Scene
  private quadCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private quadMesh!: Mesh<BufferGeometry, ShaderMaterial>

  private drawMaterial!: ShaderMaterial
  private downMaterial!: ShaderMaterial
  private upMaterial!: ShaderMaterial
  private finalMaterial!: ShaderMaterial
  private sceneFadeMaterial!: ShaderMaterial

  private accumTarget: WebGLRenderTarget | null = null
  private bloomTargets: WebGLRenderTarget[] = []
  private sceneTarget: WebGLRenderTarget | null = null

  private readonly tmpColor = new Color()

  constructor(renderer: WebGLRenderer, seeds: Float32Array) {
    this.seeds = seeds
    this.initResources(renderer)
  }

  private initResources(renderer: WebGLRenderer): void {
    this.canHalfFloat = probeHalfFloat(renderer)
    const gl = renderer.getContext() as WebGL2RenderingContext | null
    this.canColorBufferFloat = Boolean(gl && !gl.isContextLost() && gl.getExtension('EXT_color_buffer_float'))
    this.maxSamples = gl && !gl.isContextLost() ? Math.min(4, Number(gl.getParameter(gl.MAX_SAMPLES)) || 0) : 0

    this.pointsGeometry = new BufferGeometry()
    this.pointsGeometry.setDrawRange(0, 0)

    this.drawMaterial = new ShaderMaterial({
      vertexShader: DRAW_VS,
      fragmentShader: DRAW_FS,
      uniforms: {
        uT: { value: 0 },
        uFlightSeconds: { value: 0 },
        uStaggerSeconds: { value: 0 },
        uSwirl: { value: 0 },
        uInvScale: { value: 1 },
        uDissolveScatter: { value: 0 },
        uDissolve: { value: 1 },
        uSettle: { value: 0 },
        uIsOrtho: { value: 0 },
        uProjScale: { value: 1 },
        uFocus: { value: 5 },
        uAperture: { value: 0.016 },
        uFog: { value: 0.06 },
        uMinPx: { value: 1.2 },
      },
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneFactor,
      blendEquation: AddEquation,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneFactor,
      blendEquationAlpha: AddEquation,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      index0AttributeName: 'aFrom',
    })

    this.pointsMesh = new Points(this.pointsGeometry, this.drawMaterial)
    this.pointsMesh.frustumCulled = false
    this.pointsScene = new Scene()
    this.pointsScene.add(this.pointsMesh)

    this.quadGeometry = new BufferGeometry()
    this.quadGeometry.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([-1, 3, 0, -1, -1, 0, 3, -1, 0]), 3),
    )
    this.quadGeometry.setAttribute(
      'uv',
      new BufferAttribute(new Float32Array([0, 2, 0, 0, 2, 0]), 2),
    )

    this.downMaterial = new ShaderMaterial({
      vertexShader: QUAD_VS,
      fragmentShader: DOWN_FS,
      uniforms: {
        uTex: { value: null },
        uPx: { value: [1, 1] },
      },
      blending: NoBlending,
      transparent: false,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    })

    this.upMaterial = new ShaderMaterial({
      vertexShader: QUAD_VS,
      fragmentShader: UP_FS,
      uniforms: {
        uTex: { value: null },
        uPx: { value: [1, 1] },
        uGain: { value: 0.9 },
      },
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneFactor,
      blendEquation: AddEquation,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneFactor,
      blendEquationAlpha: AddEquation,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    })

    this.finalMaterial = new ShaderMaterial({
      vertexShader: QUAD_VS,
      fragmentShader: FINAL_FS,
      uniforms: {
        uTex: { value: null },
        uBloom: { value: null },
        uLight: { value: 1 },
        uGain: { value: 1.45 },
        uGlow: { value: 0.05 },
        uParticleAlpha: { value: 1 },
      },
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      blendEquation: AddEquation,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneMinusSrcAlphaFactor,
      blendEquationAlpha: AddEquation,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    })

    this.sceneFadeMaterial = new ShaderMaterial({
      vertexShader: QUAD_VS,
      fragmentShader: SCENE_FADE_FS,
      uniforms: {
        uTex: { value: null },
        uMeshAlpha: { value: 1 },
        uPx: { value: [0, 0] },
      },
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      blendEquation: AddEquation,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneMinusSrcAlphaFactor,
      blendEquationAlpha: AddEquation,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    })

    this.quadMesh = new Mesh(this.quadGeometry, this.downMaterial)
    this.quadMesh.frustumCulled = false
    this.quadScene = new Scene()
    this.quadScene.add(this.quadMesh)
  }

  private setFloatAttr(name: string, src: Float32Array, itemSize: number, count: number): void {
    const needed = count * itemSize
    const view = src.length === needed ? src : src.subarray(0, needed)
    const existing = this.pointsGeometry.getAttribute(name) as BufferAttribute | undefined
    if (existing && existing.array.length === needed && existing.itemSize === itemSize) {
      ;(existing.array as Float32Array).set(view)
      existing.needsUpdate = true
      return
    }
    const copy = new Float32Array(needed)
    copy.set(view)
    const attr = new BufferAttribute(copy, itemSize)
    attr.needsUpdate = true
    this.pointsGeometry.setAttribute(name, attr)
  }

  setFields(from: ParticleField, to: ParticleField): void {
    this.lastFrom = from
    this.lastTo = to
    const n = Math.max(
      0,
      Math.min(
        from.count,
        to.count,
        Math.floor(this.seeds.length / 4),
        Math.floor(from.pos.length / 4),
        Math.floor(to.pos.length / 4),
        Math.floor(from.col.length / 4),
        Math.floor(to.col.length / 4),
        Math.floor(from.delay.length),
        Math.floor(to.delay.length),
      ),
    )
    this.count = n
    if (n === 0) {
      this.pointsGeometry.setDrawRange(0, 0)
      return
    }

    this.setFloatAttr('aFrom', from.pos, 4, n)
    this.setFloatAttr('aFromCol', from.col, 4, n)
    this.setFloatAttr('aTo', to.pos, 4, n)
    this.setFloatAttr('aToCol', to.col, 4, n)
    this.setFloatAttr('aFromDelay', from.delay, 1, n)
    this.setFloatAttr('aDelay', to.delay, 1, n)
    this.setFloatAttr('aSeed', this.seeds, 4, n)
    this.pointsGeometry.setDrawRange(0, n)
  }

  private targetType(): TextureDataType {
    return this.canHalfFloat ? HalfFloatType : UnsignedByteType
  }

  private ensureParticleTargets(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width))
    const h = Math.max(1, Math.floor(height))
    if (this.accumTarget && this.accumTarget.width === w && this.accumTarget.height === h) {
      return
    }
    this.disposeParticleTargets()

    const type = this.targetType()
    this.accumTarget = createTarget(w, h, type, false)
    for (let i = 1, tw = Math.ceil(w / 2), th = Math.ceil(h / 2); i <= BLOOM_LEVELS && tw > 2 && th > 2; i++, tw = Math.ceil(tw / 2), th = Math.ceil(th / 2)) {
      this.bloomTargets.push(createTarget(tw, th, type, false))
    }
  }

  private ensureSceneTarget(width: number, height: number): WebGLRenderTarget {
    const w = Math.max(1, Math.floor(width))
    const h = Math.max(1, Math.floor(height))
    if (this.sceneTarget && this.sceneTarget.width === w && this.sceneTarget.height === h) {
      return this.sceneTarget
    }
    if (this.sceneTarget) {
      this.sceneTarget.dispose()
      this.sceneTarget = null
    }
    this.sceneTarget = createTarget(
      w,
      h,
      this.canColorBufferFloat ? HalfFloatType : UnsignedByteType,
      true,
      this.maxSamples,
    )
    return this.sceneTarget
  }

  beginSceneFade(renderer: WebGLRenderer, width: number, height: number): WebGLRenderTarget {
    const target = this.ensureSceneTarget(width, height)
    const prevClearAlpha = renderer.getClearAlpha()
    renderer.getClearColor(this.tmpColor)
    try {
      renderer.setRenderTarget(target)
      renderer.setClearColor(0x000000, 0)
      renderer.clear(true, true, false)
    } finally {
      renderer.setClearColor(this.tmpColor, prevClearAlpha)
    }
    return target
  }

  compositeSceneFade(renderer: WebGLRenderer, target: WebGLRenderTarget, meshAlpha: number): void {
    const prevAutoClear = renderer.autoClear
    const prevClearAlpha = renderer.getClearAlpha()
    renderer.getClearColor(this.tmpColor)
    try {
      renderer.autoClear = false
      renderer.setRenderTarget(null)
      renderer.setClearColor(0x000000, 0)
      renderer.clear(true, true, false)

      this.sceneFadeMaterial.uniforms.uTex.value = target.texture
      this.sceneFadeMaterial.uniforms.uMeshAlpha.value = Math.max(0, Math.min(1, meshAlpha))
      this.sceneFadeMaterial.uniforms.uPx.value = [1 / target.width, 1 / target.height]
      this.quadMesh.material = this.sceneFadeMaterial
      renderer.render(this.quadScene, this.quadCamera)
    } finally {
      renderer.setClearColor(this.tmpColor, prevClearAlpha)
      renderer.autoClear = prevAutoClear
      renderer.setRenderTarget(null)
    }
  }

  renderParticles(renderer: WebGLRenderer, args: ParticlePassRenderArgs): void {
    if (this.count <= 0 || args.width <= 0 || args.height <= 0 || args.particleAlpha <= 0) {
      return
    }
    const w = Math.max(1, Math.floor(args.width))
    const h = Math.max(1, Math.floor(args.height))
    this.ensureParticleTargets(w, h)
    if (!this.accumTarget) return

    const prevAutoClear = renderer.autoClear
    const prevClearAlpha = renderer.getClearAlpha()
    renderer.getClearColor(this.tmpColor)

    try {
      renderer.autoClear = false

      const isOrtho = Boolean((args.camera as { isOrthographicCamera?: boolean }).isOrthographicCamera)
      const projScale = h * 0.5 * args.camera.projectionMatrix.elements[5]
      const fallbackInvScale = 1 / Math.max(args.renderRadius, 0.5)
      const invScale = Number.isFinite(args.flight.invScale) && args.flight.invScale > 0
        ? args.flight.invScale
        : fallbackInvScale

      const du = this.drawMaterial.uniforms
      du.uT.value = args.flight.t
      du.uFlightSeconds.value = args.flight.flightSeconds
      du.uStaggerSeconds.value = args.flight.staggerSeconds
      du.uSwirl.value = args.flight.swirl
      du.uInvScale.value = invScale
      du.uDissolveScatter.value = args.flight.dissolveScatter ?? 0
      du.uDissolve.value = args.flight.dissolve ?? 1
      du.uSettle.value = args.flight.settle ?? 0
      du.uIsOrtho.value = isOrtho ? 1 : 0
      du.uProjScale.value = projScale
      du.uFocus.value = args.focusDistance
      du.uAperture.value = 0.016
      du.uFog.value = 0.06
      du.uMinPx.value = Math.max(1.15, Math.min(2.0, (h / 720) * 1.25))

      renderer.setRenderTarget(this.accumTarget)
      renderer.setClearColor(0x000000, 0)
      renderer.clear(true, false, false)
      renderer.render(this.pointsScene, args.camera)

      const chain: WebGLRenderTarget[] = [this.accumTarget, ...this.bloomTargets]
      for (let i = 1; i < chain.length; i++) {
        const src = chain[i - 1]
        const dst = chain[i]
        this.downMaterial.uniforms.uTex.value = src.texture
        this.downMaterial.uniforms.uPx.value = [1 / src.width, 1 / src.height]
        this.quadMesh.material = this.downMaterial
        renderer.setRenderTarget(dst)
        renderer.render(this.quadScene, this.quadCamera)
      }

      for (let i = chain.length - 1; i > 1; i--) {
        const src = chain[i]
        const dst = chain[i - 1]
        this.upMaterial.uniforms.uTex.value = src.texture
        this.upMaterial.uniforms.uPx.value = [1 / src.width, 1 / src.height]
        this.upMaterial.uniforms.uGain.value = 0.9
        this.quadMesh.material = this.upMaterial
        renderer.setRenderTarget(dst)
        renderer.render(this.quadScene, this.quadCamera)
      }

      const light = isLightGround(args.look.ground)
      const hasBloom = this.bloomTargets.length > 0
      const gain = this.canHalfFloat ? (light ? 1.45 : 1.15) : (light ? 1.2 : 1.0)
      const glow = hasBloom ? (this.canHalfFloat ? (light ? 0.05 : 0.16) : (light ? 0.05 : 0.14)) : 0

      this.finalMaterial.uniforms.uTex.value = this.accumTarget.texture
      this.finalMaterial.uniforms.uBloom.value = hasBloom ? this.bloomTargets[0].texture : this.accumTarget.texture
      this.finalMaterial.uniforms.uLight.value = light ? 1 : 0
      this.finalMaterial.uniforms.uGain.value = gain
      this.finalMaterial.uniforms.uGlow.value = glow
      this.finalMaterial.uniforms.uParticleAlpha.value = Math.max(0, Math.min(1, args.particleAlpha))

      this.quadMesh.material = this.finalMaterial
      renderer.setRenderTarget(null)
      renderer.render(this.quadScene, this.quadCamera)
    } finally {
      renderer.setClearColor(this.tmpColor, prevClearAlpha)
      renderer.autoClear = prevAutoClear
      renderer.setRenderTarget(null)
    }
  }

  recreate(renderer: WebGLRenderer): void {
    const savedFrom = this.lastFrom
    const savedTo = this.lastTo
    this.disposeResources()
    this.initResources(renderer)
    if (savedFrom && savedTo) {
      this.setFields(savedFrom, savedTo)
    }
  }

  private disposeParticleTargets(): void {
    if (this.accumTarget) {
      this.accumTarget.dispose()
      this.accumTarget = null
    }
    for (const t of this.bloomTargets) {
      t.dispose()
    }
    this.bloomTargets = []
  }

  private disposeResources(): void {
    this.disposeParticleTargets()
    if (this.sceneTarget) {
      this.sceneTarget.dispose()
      this.sceneTarget = null
    }
    this.pointsGeometry?.dispose()
    this.quadGeometry?.dispose()
    this.drawMaterial?.dispose()
    this.downMaterial?.dispose()
    this.upMaterial?.dispose()
    this.finalMaterial?.dispose()
    this.sceneFadeMaterial?.dispose()
  }

  dispose(): void {
    this.disposeResources()
    this.lastFrom = null
    this.lastTo = null
    this.count = 0
  }
}
