// The Earth canvas: a WebGL 2 renderer that owns its canvas and draws the planet in one full-screen pass, through the
// GPU inverse of Orbcraft's orthographic, Equal Earth or Mercator map for the same camera d3 uses for the vectors.
// Imagery loads progressively (1k, 4k, then 8k only when the view needs it and the device can hold it, plus 16k tiles
// via surfaceTiles); every layer degrades to the next coarser one, or to a plain ocean, while it is missing. The
// interactive forces (illustrative) upload only the fields whose revision moved; the wind texture carries the air's
// back-traced displacement for the clouds when the field has one (docs/physical-forces.md). A lost context is rebuilt in place.
// Optional details (earthDetail.ts) add hydro connectivity, a fine DEM, fine imagery and basin zones the caller loads;
// they are uploaded once per identity and released as soon as they are no longer passed. An optional modern water mask
// (coverage.ts; Orbcraft's SolarWaterMask) decides the static sea, lakes and land, and so the glint, in place of the
// imagery's colour; it is uploaded once per array and released as soon as it is no longer passed.
import {globeScale,globeLatitudeLimit} from '@dajiaohuang/orbcraft/view/navigation'
import {bindEclipse,HOT_ROCK_KELVIN,packSurfaceMotion,createProgramGate,inverseUniforms,type EclipseField} from '@dajiaohuang/orbcraft/gpu'
import type {GlslInverse} from '@dajiaohuang/orbcraft/gpu'
import {inverse as orthographic} from '@dajiaohuang/orbcraft/gpu/orthographic'
import {inverse as equalEarth} from '@dajiaohuang/orbcraft/gpu/equal-earth'
import {inverse as mercator} from '@dajiaohuang/orbcraft/gpu/mercator'
import type {ForceFrame} from '@dajiaohuang/orbcraft/simulation/forces'
import {transportOf} from './disturbances'
import {earthFragment, earthUniformNames, earthVertex} from './earthShader'
import {createWaterPlaneCache} from './waterPlane'
import {createSurfaceTiles} from './surfaceTiles'
import {createDetailTextures, DETAIL_UNITS, DETAIL_UNITS_REQUIRED, type EarthDetails, type EarthDetailStats} from './earthDetail'
import {waterMaskProblem, type WaterMask} from './coverage'
import {earthDetailUniformNames} from './earthDetailShader'

export type {EarthDetails, EarthDetailStats} from './earthDetail'
export type {WaterMask} from './coverage'

export type EarthProjection = 'orthographic' | 'equal-earth' | 'mercator'
export type EarthMode = 'natural' | 'night' | 'relief' | 'thermal'

export interface EarthView {
  /** Viewport in CSS pixels; the canvas holds the device pixels. */
  width: number
  height: number
  longitude: number
  latitude: number
  /** Orbcraft zoom: the world is 256 · 2^zoom CSS pixels wide. */
  zoom: number
  projection: EarthProjection
  /** Animation seconds of the force field; the renderers draw nothing from it, so a still field stays still. */
  time: number
  /** Subsolar longitude and latitude, degrees. */
  sun: [number, number]
  eclipse?: EclipseField
  /** Cloud opacity 0..1. */
  clouds: number
  atmosphere: boolean
  mode: EarthMode
  /** Sea level, metres relative to the ETOPO datum. */
  seaLevel: number
  grid: boolean
  lighting: boolean
}

export interface Earth {
  /**
   * `waterMask`: modern water coverage (2:1 R8, 255 water, 0 land, cell-centred, north row first) that decides the
   * static sea, lakes and land and the glint; without it the imagery's colour and ETOPO decide, as before. The same
   * array is uploaded once; passing none releases it.
   */
  render(view: EarthView, forces: ForceFrame | undefined, overview?: Int16Array, details?: EarthDetails,
         waterMask?: Pick<import('@dajiaohuang/orbcraft/solar/surface').SolarWaterMask, 'width' | 'height' | 'data'>): void
  /** The widest water mask this renderer takes (its texture limit), so the caller can pick a level; 0 once disposed. */
  waterLimit?(): number
  dispose(): void
  stats(): {resolution: number, loaded: number, pending: number}
  /** What the detail layers hold on the GPU, how often they were uploaded, and what was refused (WebGL 2 renderer only). */
  detailStats?(): EarthDetailStats
  /** Connectivity windows accepted by the software renderer for this frame. */
  hydroStats?(): {overview: boolean, regional: boolean, basin: boolean}
  /**
   * Waits for the map programs still compiling, so that the next render draws the view (a capture). Otherwise a
   * map whose program the driver has not finished draws nothing, and onChange asks for a frame once it is ready.
   */
  finishPrograms?(projection?: EarthProjection): void
  /**
   * `compiling` until the requested projection (default globe) can draw, `ready` once it can, `failed` when it does not link,
   * so a renderer created with `deferCompile` falls back as a failed creation would (onChange reports the change).
   */
  programStatus?(projection?: EarthProjection): 'compiling' | 'ready' | 'failed'
}

export interface EarthOptions {
  /**
   * With KHR_parallel_shader_compile, return without waiting for the globe program (seconds on a cold driver) and
   * draw nothing until a map links; programStatus and onChange report when it does or fails. Without the
   * extension, or by default, creation waits for the globe and returns undefined when it does not link.
   */
  deferCompile?: boolean
}

export const EARTH_INVERSES: Readonly<Record<EarthProjection, GlslInverse>> = {
  orthographic, 'equal-earth': equalEarth, mercator,
}

const ROOT = './assets/surface/'
const OVERVIEW_WIDTH = 1024, OVERVIEW_HEIGHT = 512
const TILE_RADIUS = 850
const RETRY_MS = 15000, RETRIES = 3
const MODES: Record<EarthMode, number> = {natural: 0, night: 1, relief: 2, thermal: 3}
const GRID_STEPS = [30, 15, 10, 5, 2, 1, .5, .25, .1, .05]
const DEG = Math.PI / 180

// Ground holds the height change (r) and the shake (g) as one RG16F texture: the slope reads both at the same taps, and
// unit 8 is left for the water mask, so the base takes units 0–10 and the detail layers keep 11–15 on 16-unit devices.
const enum Unit { Day, Night, Cloud, Elevation, Ground, Wave, Wind, Heat, Water, TileAtlas, TileIndex }

type Uniforms = Record<typeof earthUniformNames[number] | typeof earthDetailUniformNames[number], WebGLUniformLocation | null>
interface Program { program: WebGLProgram, uniforms: Uniforms, detail: boolean }
/** One map program: the projection, and whether it is the variant that reads the detail layers. */
type ProgramKey = `${EarthProjection}:${'detail' | 'plain'}`
type Field = 'ground' | 'wave' | 'wind' | 'heat'
type Revision = 'terrain' | 'shake' | 'wave' | 'wind' | 'heat'

/** The CSS pixels to one radian of arc at the centre of the view (the orthographic disc's radius). */
export function pixelsPerRadian(view: Pick<EarthView, 'projection' | 'zoom' | 'latitude'>): number {
  const base = globeScale(view.projection === 'orthographic' ? 'orthographic' : 'mercator', view.zoom)
  return view.projection === 'mercator' ? base / Math.max(.05, Math.cos(Math.min(globeLatitudeLimit('mercator'), Math.abs(view.latitude)) * DEG)) : base
}

/** The graticule step in degrees: the finest whose lines stay at least `minPx` CSS pixels apart. */
export function gridStep(pixelsPerRad: number, minPx = 70): number {
  const perDegree = pixelsPerRad * DEG
  let step = GRID_STEPS[0]
  for (const s of GRID_STEPS) if (s * perDegree >= minPx) step = s
  return step
}

function deviceMemory(): number {
  const memory = (globalThis.navigator as {deviceMemory?: number} | undefined)?.deviceMemory
  return typeof memory === 'number' && memory > 0 ? memory : 8
}

export function createEarth(canvas: HTMLCanvasElement, onChange: () => void, options: EarthOptions = {}): Earth | undefined {
  const attributes: WebGLContextAttributes = {
    alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false,
    preserveDrawingBuffer: false, powerPreference: 'high-performance',
  }
  const context = canvas.getContext('webgl2', attributes)
  if (!context) return undefined
  const gl: WebGL2RenderingContext = context

  let disposed = false
  let lost = gl.isContextLost()
  let res: ReturnType<typeof build> | undefined
  const notify = () => { if (!disposed && !lost) onChange() }

  function build() {
    const abort = new AbortController()
    const anisotropy = gl.getExtension('EXT_texture_filter_anisotropic')
    const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    // The detail layers take units 11–15; WebGL 2 guarantees 16, but a device reporting fewer keeps the plain shader.
    const units = Math.min(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number, gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) as number)
    const detailUnits = units >= DETAIL_UNITS_REQUIRED
    // With KHR_parallel_shader_compile the driver links the maps in the background, and a map that settles asks
    // for a frame; without it each program links when first drawn, as before.
    const gate = createProgramGate<ProgramKey>(gl, key => {
      const [id, variant] = key.split(':') as [EarthProjection, string]
      return {vertex: earthVertex, fragment: earthFragment(EARTH_INVERSES[id], {detail: variant === 'detail'})}
    }, {onSettle: () => notify()})
    const programs = new Map<ProgramKey, Program>()
    const reported = new Set<ProgramKey>()
    // Start all three at once.
    for (const id of Object.keys(EARTH_INVERSES) as EarthProjection[]) gate.request(`${id}:${detailUnits ? 'detail' : 'plain'}`)
    let details: ReturnType<typeof createDetailTextures> | undefined
    try { details = createDetailTextures(gl, maxTexture) } catch { details = undefined }
    const vao = gl.createVertexArray()

    function texture(unit: Unit, internal: number, width: number, height: number, format: number, type: number,
                     data: ArrayBufferView | null, linear = true, repeat = true): WebGLTexture | null {
      const t = gl.createTexture()
      if (!t) return null
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, t)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, format, type, data)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, linear ? gl.LINEAR : gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      return t
    }
    // Stand-ins keep every sampler complete: a deep ocean for the day side, zero for the rest.
    const ocean = texture(Unit.Day, gl.RGBA8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, Uint8Array.of(9, 28, 62, 255))
    const zero = texture(Unit.Night, gl.RGBA8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))

    const images: Record<'day' | 'night' | 'clouds', {texture: WebGLTexture | null, level: number}> = {
      day: {texture: null, level: 0}, night: {texture: null, level: 0}, clouds: {texture: null, level: 0},
    }
    const pending = new Set<string>()
    const attempts = new Map<string, number>()
    // A failed file waits before any new request (the render loop asks every frame), and gives up after RETRIES.
    const blockedUntil = new Map<string, number>()
    const timers = new Set<ReturnType<typeof setTimeout>>()

    async function loadImage(layer: keyof typeof images, file: string, level: number, single = false, then?: () => void) {
      if (pending.has(file) || images[layer].level >= level || (blockedUntil.get(file) ?? 0) > Date.now()) return
      pending.add(file)
      let bitmap: ImageBitmap | undefined
      try {
        const response = await fetch(ROOT + file, {signal: abort.signal})
        if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`)
        const blob = await response.blob()
        bitmap = await createImageBitmap(blob, {premultiplyAlpha: 'none', colorSpaceConversion: 'none'})
        if (abort.signal.aborted || images[layer].level >= level) return
        const t = gl.createTexture()
        if (!t) return
        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, t)
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
        // Immutable storage with a full mip chain; one channel for clouds.
        const levels = Math.floor(Math.log2(Math.max(bitmap.width, bitmap.height))) + 1
        gl.texStorage2D(gl.TEXTURE_2D, levels, single ? gl.R8 : gl.RGBA8, bitmap.width, bitmap.height)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, single ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE, bitmap)
        gl.generateMipmap(gl.TEXTURE_2D)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        if (anisotropy) {
          const max = gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number
          gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max))
        }
        // The finer level replaces the coarser one: one day texture is resident at a time.
        if (images[layer].texture) gl.deleteTexture(images[layer].texture)
        images[layer] = {texture: t, level}
        attempts.delete(file)
        blockedUntil.delete(file)
        notify()
        then?.()
      } catch {
        if (abort.signal.aborted) return
        const n = (attempts.get(file) ?? 0) + 1
        attempts.set(file, n)
        blockedUntil.set(file, n < RETRIES ? Date.now() + RETRY_MS * n - 1 : Infinity)
        if (n < RETRIES) {
          const timer = setTimeout(() => { timers.delete(timer); void loadImage(layer, file, level, single, then) }, RETRY_MS * n)
          timers.add(timer)
        }
      } finally {
        bitmap?.close()
        pending.delete(file)
      }
    }

    void loadImage('day', 'day-1024.jpg', 1024, false, () => void loadImage('day', 'day-4096.jpg', 4096))
    void loadImage('night', 'night.jpg', 4096)
    void loadImage('clouds', 'clouds.jpg', 2048, true)

    let tiles: ReturnType<typeof createSurfaceTiles> | undefined
    try {
      tiles = createSurfaceTiles(gl, notify)
      tiles.initialize().catch(() => { /* Detail stays off; the global levels remain. */ })
    } catch {
      tiles = undefined
    }

    return {
      abort, gate, programs, reported, drawn: false, vao, ocean, zero, images, pending, timers, tiles, maxTexture, texture, loadImage, details, detailUnits,
      overview: {source: undefined as Int16Array | undefined, texture: null as WebGLTexture | null},
      // The modern water mask: one R8 texture with mipmaps, keyed by the identity and shape of its array.
      water: {source: undefined as Uint8Array | undefined, width: 0, height: 0, texture: null as WebGLTexture | null, refused: ''},
      forces: {
        source: undefined as ForceFrame | undefined, width: 0, height: 0,
        textures: {} as Partial<Record<Field, WebGLTexture | null>>,
        revisions: {} as Partial<Record<Revision, number>>,
        transport: -1 as number, shore: -1 as number,
        wind: new Float32Array(0),
        // Height change and shake interleaved for the RG16F ground texture.
        ground: new Float32Array(0),
        // The sea surface (wave, breaking foam, free-surface slope from wet cells): one RGBA16F texture on the wave unit.
        water: createWaterPlaneCache(),
      },
      warned: false,
    }
  }

  function release(r: NonNullable<typeof res>, deleteObjects: boolean) {
    r.abort.abort()
    r.timers.forEach(clearTimeout)
    r.timers.clear()
    r.tiles?.dispose()
    r.details?.dispose(deleteObjects)
    // Programs in flight are dropped too; on a lost context their objects are only forgotten.
    r.gate.dispose(deleteObjects)
    r.programs.clear()
    if (!deleteObjects) return
    gl.deleteVertexArray(r.vao)
    for (const t of [r.ocean, r.zero, r.images.day.texture, r.images.night.texture, r.images.clouds.texture,
      r.overview.texture, r.water.texture, ...Object.values(r.forces.textures)]) if (t) gl.deleteTexture(t)
  }

  /**
   * The program of a map: its detail variant when the device has the units, degrading to the plain one if that does
   * not link. `undefined` while the driver still compiles it (only `wait` reads a program before it completes),
   * `false` when neither variant links.
   */
  function programFor(r: NonNullable<typeof res>, id: EarthProjection, wait = false): Program | false | undefined {
    for (const detail of r.detailUnits ? [true, false] : [false]) {
      const key: ProgramKey = `${id}:${detail ? 'detail' : 'plain'}`
      const known = r.programs.get(key)
      if (known) return known
      const program = r.gate.get(key, wait)
      if (program === undefined) return undefined
      if (program) {
        const names = detail ? [...earthUniformNames, ...earthDetailUniformNames] : earthUniformNames
        const uniforms = Object.fromEntries(names.map(name => [name, gl.getUniformLocation(program, name)])) as Uniforms
        const made = {program, uniforms, detail}
        r.programs.set(key, made)
        return made
      }
      if (!r.reported.has(key) && !gl.isContextLost()) {
        r.reported.add(key)
        console.warn('Earth shader failed for ' + id + (detail ? ' (detail variant)' : '') + ':', r.gate.log(key))
      }
    }
    return false
  }

  function uploadOverview(r: NonNullable<typeof res>, overview: Int16Array | undefined) {
    if (overview === r.overview.source) return
    r.overview.source = overview
    if (r.overview.texture) gl.deleteTexture(r.overview.texture)
    r.overview.texture = null
    if (!overview) return
    if (overview.length !== OVERVIEW_WIDTH * OVERVIEW_HEIGHT) {
      if (!r.warned) console.warn('Earth overview must be 1024 × 512 samples; relief stays off')
      r.warned = true
      return
    }
    // Half floats keep metres to within 4 m at the highest summits, and filter in hardware.
    const values = new Float32Array(overview.length)
    for (let i = 0; i < values.length; i++) values[i] = overview[i] === -32768 ? 0 : overview[i]
    r.overview.texture = r.texture(Unit.Elevation, gl.R16F, OVERVIEW_WIDTH, OVERVIEW_HEIGHT, gl.RED, gl.FLOAT, values)
  }

  /** Uploads a new mask once (same array and shape: nothing), releases it when none is passed or it is refused. */
  function uploadWater(r: NonNullable<typeof res>, mask: WaterMask | undefined) {
    const w = r.water
    const data = mask?.data
    if (data === w.source && (!mask || (mask.width === w.width && mask.height === w.height))) return
    if (w.texture) gl.deleteTexture(w.texture)
    w.texture = null
    w.source = data
    w.width = mask?.width ?? 0
    w.height = mask?.height ?? 0
    if (!mask) return
    const problem = waterMaskProblem(mask, r.maxTexture)
    if (problem) {
      // Refused: the imagery and ETOPO keep deciding the water, as without a mask. Each reason is reported once.
      if (w.refused !== problem) console.warn('Earth water mask refused: ' + problem)
      w.refused = problem
      return
    }
    w.refused = ''
    const t = gl.createTexture()
    if (!t) return
    gl.activeTexture(gl.TEXTURE0 + Unit.Water)
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    // A full mip chain: a zoomed-out view reads the coverage averaged over its footprint, not a shimmering coast.
    const levels = Math.floor(Math.log2(mask.width)) + 1
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.R8, mask.width, mask.height)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, mask.width, mask.height, gl.RED, gl.UNSIGNED_BYTE, mask.data)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    w.texture = t
  }

  function dropForces(r: NonNullable<typeof res>) {
    const f = r.forces
    if (!f.source) return
    for (const t of Object.values(f.textures)) if (t) gl.deleteTexture(t)
    f.source = undefined
    f.textures = {}
    f.revisions = {}
    f.wind = new Float32Array(0)
    f.ground = new Float32Array(0)
    f.water.clear()
  }

  function uploadForces(r: NonNullable<typeof res>, forces: ForceFrame) {
    const f = r.forces
    const {width, height} = forces
    if (f.source !== forces || f.width !== width || f.height !== height) {
      dropForces(r)
      f.transport = f.shore = -1
      f.source = forces
      f.width = width
      f.height = height
      f.wind = new Float32Array(width * height * 4)
      f.ground = new Float32Array(width * height * 2)
    }
    // Height change and shake: one RG16F texture, repacked when either revision moved.
    if (f.revisions.terrain !== forces.revision.terrain || f.revisions.shake !== forces.revision.shake || !f.textures.ground) {
      f.revisions.terrain = forces.revision.terrain
      f.revisions.shake = forces.revision.shake
      const g = f.ground, delta = forces.heightDelta, shake = forces.shake
      for (let i = 0, j = 0; i < delta.length; i++, j += 2) { g[j] = delta[i]; g[j + 1] = shake[i] }
      if (!f.textures.ground) f.textures.ground = r.texture(Unit.Ground, gl.RG16F, width, height, gl.RG, gl.FLOAT, g)
      else {
        gl.activeTexture(gl.TEXTURE0 + Unit.Ground)
        gl.bindTexture(gl.TEXTURE_2D, f.textures.ground!)
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RG, gl.FLOAT, g)
      }
    }
    if (f.revisions.heat !== forces.revision.heat || !f.textures.heat) {
      f.revisions.heat = forces.revision.heat
      if (!f.textures.heat) f.textures.heat = r.texture(Unit.Heat, gl.R16F, width, height, gl.RED, gl.FLOAT, forces.heat)
      else {
        gl.activeTexture(gl.TEXTURE0 + Unit.Heat)
        gl.bindTexture(gl.TEXTURE_2D, f.textures.heat!)
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RED, gl.FLOAT, forces.heat)
      }
    }
    // The sea surface: repacked (and uploaded) only when the wave revision moved; the plane keeps one buffer per field.
    if (f.revisions.wave !== forces.revision.wave || !f.textures.wave) {
      const {plane} = f.water.update(forces)
      f.revisions.wave = forces.revision.wave
      if (!f.textures.wave) f.textures.wave = r.texture(Unit.Wave, gl.RGBA16F, width, height, gl.RGBA, gl.FLOAT, plane.data)
      else {
        gl.activeTexture(gl.TEXTURE0 + Unit.Wave)
        gl.bindTexture(gl.TEXTURE_2D, f.textures.wave!)
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.FLOAT, plane.data)
      }
    }
    // Use the same speed, shore change and inverse transport layout as a planet disc.
    const transport = transportOf(forces)
    const tRev = transport ? transport.revision : -1
    const shoreline = forces.shoreline, sRev = shoreline?.revision ?? -1
    if (f.revisions.wind !== forces.revision.wind || f.transport !== tRev || f.shore !== sRev) {
      f.revisions.wind = forces.revision.wind
      f.transport = tRev
      f.shore = sRev
      const w = f.wind
      packSurfaceMotion({data:w, channels:4},forces,transport,shoreline)
      if (!f.textures.wind) f.textures.wind = r.texture(Unit.Wind, gl.RGBA16F, width, height, gl.RGBA, gl.FLOAT, w)
      else {
        gl.activeTexture(gl.TEXTURE0 + Unit.Wind)
        gl.bindTexture(gl.TEXTURE_2D, f.textures.wind!)
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.FLOAT, w)
      }
    }
  }

  let lastPpr = 0
  let waterLimit = 0

  function render(view: EarthView, forces: ForceFrame | undefined, overview?: Int16Array, details?: EarthDetails, waterMask?: WaterMask) {
    if (disposed || lost || !res) return
    const r = res
    const width = canvas.width, height = canvas.height
    if (!(width > 0 && height > 0 && view.width > 0 && view.height > 0)) return
    // The first frame after a build waits for its map (unless deferCompile), so that it and a capture never come out
    // empty; later a map still compiling leaves the canvas clear, and its settling asks for the next frame.
    const program = programFor(r, view.projection, !r.drawn && !options.deferCompile)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, width, height)
    if (!program) {
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      return
    }
    const inverse = EARTH_INVERSES[view.projection]
    const camera = {longitude: view.longitude, latitude: view.latitude, zoom: view.zoom}
    const u = inverseUniforms(inverse, camera, {width: view.width, height: view.height})
    const ppr = pixelsPerRadian(view)
    lastPpr = ppr

    // The 8k day level only when the view resolves more than the 4k one and the device has room for it.
    if (r.images.day.level === 4096 && ppr > 560 && r.maxTexture >= 8192 && deviceMemory() >= 4)
      void r.loadImage('day', 'day-8192.jpg', 8192)
    r.tiles?.update(view.longitude, view.latitude, ppr, view.width, view.height)

    uploadOverview(r, overview)
    uploadWater(r, waterMask)
    // Details only for the variant that reads them; otherwise nothing of them stays resident.
    if (r.details) r.details.update(program.detail ? details : undefined)
    let hasForce = 0
    if (forces && forces.width > 1 && forces.height > 1) {
      uploadForces(r, forces)
      hasForce = forces.shoreline ? 2 : 1
    } else dropForces(r)

    const bind = (unit: Unit, t: WebGLTexture | null | undefined, fallback: WebGLTexture | null) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, t ?? fallback)
    }
    bind(Unit.Day, r.images.day.texture, r.ocean)
    bind(Unit.Night, r.images.night.texture, r.zero)
    bind(Unit.Cloud, r.images.clouds.texture, r.zero)
    bind(Unit.Elevation, r.overview.texture, r.zero)
    bind(Unit.Ground, r.forces.textures.ground, r.zero)
    bind(Unit.Wave, r.forces.textures.wave, r.zero)
    bind(Unit.Wind, r.forces.textures.wind, r.zero)
    bind(Unit.Heat, r.forces.textures.heat, r.zero)
    bind(Unit.Water, r.water.texture, r.zero)
    const tileStats = r.tiles?.stats()
    const detail = Boolean(r.tiles && tileStats && tileStats.loaded > 0 && ppr >= TILE_RADIUS)
    if (r.tiles) r.tiles.bind(Unit.TileAtlas, Unit.TileIndex)
    else { bind(Unit.TileAtlas, null, r.zero); bind(Unit.TileIndex, null, r.zero) }
    if (program.detail) r.details?.bind()

    r.drawn = true
    const p = program.uniforms
    gl.useProgram(program.program)
    for (const [name, unit] of [['uDay', Unit.Day], ['uNight', Unit.Night], ['uCloud', Unit.Cloud],
      ['uElevation', Unit.Elevation], ['uGround', Unit.Ground], ['uWave', Unit.Wave], ['uWind', Unit.Wind],
      ['uHeat', Unit.Heat], ['uWater', Unit.Water], ['uTileAtlas', Unit.TileAtlas], ['uTileIndex', Unit.TileIndex]] as const)
      gl.uniform1i(p[name], unit)
    gl.uniform3fv(p.uScreen, u.screen)
    gl.uniform2fv(p.uOrigin, u.origin)
    gl.uniformMatrix3fv(p.uRotation, false, u.rotation)
    gl.uniform3f(p.uDevice, height, view.width / width, 0)
    gl.uniform1f(p.uFlat, view.projection === 'orthographic' ? 0 : 1)
    const sunLon = view.sun[0] * DEG, sunLat = view.sun[1] * DEG
    gl.uniform3f(p.uSun, Math.cos(sunLat) * Math.cos(sunLon), Math.cos(sunLat) * Math.sin(sunLon), Math.sin(sunLat))
    bindEclipse(gl,p,view.eclipse)
    gl.uniform1f(p.uLighting, view.lighting ? 1 : 0)
    gl.uniform1i(p.uMode, MODES[view.mode] ?? 0)
    gl.uniform1f(p.uClouds, Math.max(0, Math.min(1, view.clouds || 0)))
    gl.uniform1f(p.uAtmosphere, view.atmosphere ? 1 : 0)
    gl.uniform1f(p.uSeaLevel, Number.isFinite(view.seaLevel) ? view.seaLevel : 0)
    gl.uniform4f(p.uGrid, view.grid ? gridStep(ppr) : 0, 0, 0, 0)
    const orthoRadius = globeScale('orthographic', view.zoom)
    // The 2k cloud layer thins as the view resolves finer ground than it holds.
    const cloudFade = 1 - .6 * smooth(350, 3000, ppr)
    gl.uniform4f(p.uScale, ppr, forces?.heatScaleK ?? HOT_ROCK_KELVIN.scale, cloudFade, Math.min(.12, .028 + 9 / orthoRadius))
    gl.uniform4f(p.uHas, r.overview.texture ? 1 : 0, hasForce, r.images.night.texture ? 1 : 0, r.images.clouds.texture ? 1 : 0)
    gl.uniform1f(p.uDetail, detail ? 1 : 0)
    gl.uniform1f(p.uImagery, r.images.day.texture ? 1 : 0)
    gl.uniform1f(p.uHasWater, r.water.texture ? 1 : 0)
    if (program.detail && r.details) {
      const d = r.details.uniforms
      for (const [name, unit] of [['uHydro', DETAIL_UNITS.hydro], ['uRegional', DETAIL_UNITS.regional], ['uFine', DETAIL_UNITS.fine],
        ['uFineImage', DETAIL_UNITS.imagery], ['uBasin', DETAIL_UNITS.basin]] as const) gl.uniform1i(p[name], unit)
      // Window edges relative to the view centre, and that centre's frame, for small-angle positions in the shader.
      gl.uniform4fv(p.uBox, r.details.relativeTo(view.longitude, view.latitude))
      const lon0 = view.longitude * DEG, lat0 = view.latitude * DEG
      gl.uniform4f(p.uRef, Math.cos(lon0), Math.sin(lon0), Math.cos(lat0), Math.sin(lat0))
      gl.uniform4fv(p.uGridSz, d.size)
      gl.uniform2fv(p.uBasinLevels, d.levels)
      gl.uniform1f(p.uFineSourceM, r.details.fineSourceMetres())
      // Fine imagery counts only where it resolves finer than the base layer now shown (8k/16k day, 4k night).
      const dayWidth = detail && tileStats && tileStats.width > r.images.day.level ? tileStats.width : r.images.day.level || 1
      gl.uniform4f(p.uImageInfo, d.image[0], d.image[1], 360 / dayWidth, r.images.night.level ? 360 / r.images.night.level : 360)
    }

    gl.disable(gl.BLEND)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.SCISSOR_TEST)
    gl.colorMask(true, true, true, true)
    gl.bindVertexArray(r.vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindVertexArray(null)
  }

  function onLost(event: Event) {
    event.preventDefault()
    lost = true
    if (res) release(res, false)
    res = undefined
  }
  function onRestored() {
    if (disposed) return
    lost = false
    // The new context starts empty: the next render with a mask uploads it again.
    res = build()
    waterLimit = res.maxTexture
    onChange()
  }
  canvas.addEventListener('webglcontextlost', onLost)
  canvas.addEventListener('webglcontextrestored', onRestored)

  if (!lost) {
    res = build()
    waterLimit = res.maxTexture
    // The globe is the default view: without it the canvas is of no use.
    if (!(options.deferCompile && res.gate.background) && !programFor(res, 'orthographic', true)) {
      release(res, true)
      canvas.removeEventListener('webglcontextlost', onLost)
      canvas.removeEventListener('webglcontextrestored', onRestored)
      return undefined
    }
  }

  return {
    render,
    waterLimit: () => disposed ? 0 : waterLimit,
    finishPrograms(projection) {
      if (disposed || lost || !res) return
      // A failed detail shader may still need to compile its plain replacement.
      if (projection) programFor(res, projection, true)
      else res.gate.finish()
    },
    programStatus(projection = 'orthographic') {
      if (!res) return 'compiling'
      const program = programFor(res, projection)
      return program ? 'ready' : program === false ? 'failed' : 'compiling'
    },
    dispose() {
      if (disposed) return
      disposed = true
      canvas.removeEventListener('webglcontextlost', onLost)
      canvas.removeEventListener('webglcontextrestored', onRestored)
      if (res) release(res, !gl.isContextLost())
      res = undefined
    },
    detailStats() {
      if (!res?.details) return {supported: false, layers: {}, bytes: 0, uploads: 0, rejected: {}}
      const supported = res.detailUnits && (Object.keys(EARTH_INVERSES) as EarthProjection[])
        .some(id => res!.gate.state(`${id}:detail`) !== 'failed')
      return res.details.stats(supported)
    },
    stats() {
      if (!res) return {resolution: 0, loaded: 0, pending: 0}
      const t = res.tiles?.stats()
      const images = Object.values(res.images).filter(i => i.texture).length
      const day = res.images.day.level
      return {
        resolution: t && t.loaded > 0 && t.width > day && lastPpr >= TILE_RADIUS ? t.width : day,
        loaded: images + (t?.loaded ?? 0),
        pending: res.pending.size + (t?.pending ?? 0),
      }
    },
  }
}

function smooth(a: number, b: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
