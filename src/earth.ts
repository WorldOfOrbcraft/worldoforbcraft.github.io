// The Earth canvas: a WebGL 2 renderer that owns its canvas and draws the planet in one full-screen pass, through the
// GPU inverse of Orbcraft's orthographic, Equal Earth or Mercator map for the same camera d3 uses for the vectors.
// Imagery loads progressively (1k, 4k, then 8k only when the view needs it and the device can hold it, plus 16k tiles
// via surfaceTiles); every layer degrades to the next coarser one, or to a plain ocean, while it is missing. The
// interactive forces (illustrative) upload only the fields whose revision moved. A lost context is rebuilt in place.
// Optional details (earthDetail.ts) add hydro connectivity, a fine DEM, fine imagery and basin zones the caller loads;
// they are uploaded once per identity and released as soon as they are no longer passed.
import {globeScale,globeLatitudeLimit} from '@dajiaohuang/orbcraft/view/navigation'
import {bindEclipse,inverseUniforms,type EclipseField} from '@dajiaohuang/orbcraft/gpu'
import type {GlslInverse} from '@dajiaohuang/orbcraft/gpu'
import {inverse as orthographic} from '@dajiaohuang/orbcraft/gpu/orthographic'
import {inverse as equalEarth} from '@dajiaohuang/orbcraft/gpu/equal-earth'
import {inverse as mercator} from '@dajiaohuang/orbcraft/gpu/mercator'
import type {PlanetForces} from '@dajiaohuang/orbcraft/simulation/forces'
import {MAX_STORMS, earthFragment, earthUniformNames, earthVertex} from './earthShader'
import {createSurfaceTiles} from './surfaceTiles'
import {createDetailTextures, DETAIL_UNITS, DETAIL_UNITS_REQUIRED, type EarthDetails, type EarthDetailStats} from './earthDetail'
import {earthDetailUniformNames} from './earthDetailShader'

export type {EarthDetails, EarthDetailStats} from './earthDetail'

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
  /** Animation seconds. */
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
  render(view: EarthView, forces: PlanetForces, overview?: Int16Array, details?: EarthDetails): void
  dispose(): void
  stats(): {resolution: number, loaded: number, pending: number}
  /** What the detail layers hold on the GPU, how often they were uploaded, and what was refused (WebGL 2 renderer only). */
  detailStats?(): EarthDetailStats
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

const enum Unit { Day, Night, Cloud, Elevation, Delta, Wave, Wind, Heat, Shake, TileAtlas, TileIndex }

type Uniforms = Record<typeof earthUniformNames[number] | typeof earthDetailUniformNames[number], WebGLUniformLocation | null>
interface Program { program: WebGLProgram, uniforms?: Uniforms, failed?: boolean, detail: boolean }
type Field = 'terrain' | 'wave' | 'wind' | 'heat' | 'shake'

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

export function createEarth(canvas: HTMLCanvasElement, onChange: () => void): Earth | undefined {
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

  function compile(type: number, source: string): WebGLShader | null {
    const shader = gl.createShader(type)
    if (!shader) return null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    return shader
  }

  function build() {
    const abort = new AbortController()
    // Lets the driver compile the maps not yet shown in the background.
    gl.getExtension('KHR_parallel_shader_compile')
    const anisotropy = gl.getExtension('EXT_texture_filter_anisotropic')
    const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    // The detail layers take units 11–15; WebGL 2 guarantees 16, but a device reporting fewer keeps the plain shader.
    const units = Math.min(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number, gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) as number)
    const detailUnits = units >= DETAIL_UNITS_REQUIRED
    const vertex = compile(gl.VERTEX_SHADER, earthVertex)
    const programs = new Map<EarthProjection, Program>()
    const shaders: WebGLShader[] = vertex ? [vertex] : []
    function link(id: EarthProjection, detail: boolean): Program {
      const program = gl.createProgram()
      const fragment = compile(gl.FRAGMENT_SHADER, earthFragment(EARTH_INVERSES[id], {detail}))
      if (!program || !fragment || !vertex) return {program: program!, failed: true, detail}
      shaders.push(fragment)
      gl.attachShader(program, vertex)
      gl.attachShader(program, fragment)
      gl.linkProgram(program)
      return {program, detail}
    }
    // Start all three; with KHR_parallel_shader_compile the driver finishes the other two in the background.
    for (const id of Object.keys(EARTH_INVERSES) as EarthProjection[]) programs.set(id, link(id, detailUnits))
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
      abort, programs, shaders, vao, ocean, zero, images, pending, timers, tiles, maxTexture, texture, loadImage, link, details, detailUnits,
      overview: {source: undefined as Int16Array | undefined, texture: null as WebGLTexture | null},
      forces: {
        source: undefined as PlanetForces | undefined, width: 0, height: 0,
        textures: {} as Partial<Record<Field, WebGLTexture | null>>,
        revisions: {} as Partial<Record<Field, number>>,
        wind: new Float32Array(0),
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
    if (!deleteObjects) return
    for (const {program} of r.programs.values()) if (program) gl.deleteProgram(program)
    r.shaders.forEach(s => gl.deleteShader(s))
    gl.deleteVertexArray(r.vao)
    for (const t of [r.ocean, r.zero, r.images.day.texture, r.images.night.texture, r.images.clouds.texture,
      r.overview.texture, ...Object.values(r.forces.textures)]) if (t) gl.deleteTexture(t)
  }

  function programFor(r: NonNullable<typeof res>, id: EarthProjection): Program | undefined {
    let p = r.programs.get(id)
    if (!p) return undefined
    if (!p.failed && !p.uniforms && !gl.getProgramParameter(p.program, gl.LINK_STATUS)) {
      p.failed = true
      if (!gl.isContextLost()) console.warn('Earth shader failed for ' + id + (p.detail ? ' (detail variant)' : '') + ':', gl.getProgramInfoLog(p.program))
    }
    // The detail variant degrades to the plain shader rather than to no globe at all.
    if (p.failed && p.detail && !gl.isContextLost()) {
      if (p.program) gl.deleteProgram(p.program)
      p = r.link(id, false)
      r.programs.set(id, p)
      if (!p.failed && !gl.getProgramParameter(p.program, gl.LINK_STATUS)) {
        p.failed = true
        console.warn('Earth shader failed for ' + id + ':', gl.getProgramInfoLog(p.program))
      }
    }
    if (p.failed) return undefined
    if (!p.uniforms) {
      const names = p.detail ? [...earthUniformNames, ...earthDetailUniformNames] : earthUniformNames
      p.uniforms = Object.fromEntries(names.map(name => [name, gl.getUniformLocation(p!.program, name)])) as Uniforms
    }
    return p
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

  function uploadForces(r: NonNullable<typeof res>, forces: PlanetForces) {
    const f = r.forces
    const {width, height} = forces
    if (f.source !== forces || f.width !== width || f.height !== height) {
      for (const t of Object.values(f.textures)) if (t) gl.deleteTexture(t)
      f.textures = {}
      f.revisions = {}
      f.source = forces
      f.width = width
      f.height = height
      f.wind = new Float32Array(width * height * 2)
    }
    const fields: Array<[Field, Unit, ArrayBufferView]> = [
      ['terrain', Unit.Delta, forces.heightDelta], ['wave', Unit.Wave, forces.wave],
      ['heat', Unit.Heat, forces.heat], ['shake', Unit.Shake, forces.shake],
    ]
    for (const [field, unit, data] of fields) {
      if (f.revisions[field] === forces.revision[field]) continue
      f.revisions[field] = forces.revision[field]
      if (!f.textures[field]) f.textures[field] = r.texture(unit, gl.R16F, width, height, gl.RED, gl.FLOAT, data)
      else {
        gl.activeTexture(gl.TEXTURE0 + unit)
        gl.bindTexture(gl.TEXTURE_2D, f.textures[field]!)
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RED, gl.FLOAT, data)
      }
    }
    if (f.revisions.wind !== forces.revision.wind) {
      f.revisions.wind = forces.revision.wind
      const e = forces.windEast, n = forces.windNorth, w = f.wind
      for (let i = 0, j = 0; i < e.length; i++, j += 2) { w[j] = e[i]; w[j + 1] = n[i] }
      if (!f.textures.wind) f.textures.wind = r.texture(Unit.Wind, gl.RG16F, width, height, gl.RG, gl.FLOAT, w)
      else {
        gl.activeTexture(gl.TEXTURE0 + Unit.Wind)
        gl.bindTexture(gl.TEXTURE_2D, f.textures.wind!)
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RG, gl.FLOAT, w)
      }
    }
  }

  const centre = new Float32Array(MAX_STORMS * 4), shape = new Float32Array(MAX_STORMS * 4)
  let lastPpr = 0

  function render(view: EarthView, forces: PlanetForces, overview?: Int16Array, details?: EarthDetails) {
    if (disposed || lost || !res) return
    const r = res
    const width = canvas.width, height = canvas.height
    if (!(width > 0 && height > 0 && view.width > 0 && view.height > 0)) return
    const program = programFor(r, view.projection)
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
    // Details only for the variant that reads them; otherwise nothing of them stays resident.
    if (r.details) r.details.update(program.detail ? details : undefined)
    let hasForce = 0
    if (forces && forces.width > 1 && forces.height > 1) {
      uploadForces(r, forces)
      hasForce = 1
    }

    const storms = hasForce ? forces.storms() : []
    const count = Math.min(MAX_STORMS, storms.length)
    for (let i = 0; i < count; i++) {
      const s = storms[i], lon = s.lon * DEG, lat = s.lat * DEG
      centre.set([Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat), 0], i * 4)
      shape.set([Math.max(.2, s.radiusDeg) * DEG, s.windMs, s.spin >= 0 ? 1 : -1, 0], i * 4)
    }

    const bind = (unit: Unit, t: WebGLTexture | null | undefined, fallback: WebGLTexture | null) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, t ?? fallback)
    }
    bind(Unit.Day, r.images.day.texture, r.ocean)
    bind(Unit.Night, r.images.night.texture, r.zero)
    bind(Unit.Cloud, r.images.clouds.texture, r.zero)
    bind(Unit.Elevation, r.overview.texture, r.zero)
    bind(Unit.Delta, r.forces.textures.terrain, r.zero)
    bind(Unit.Wave, r.forces.textures.wave, r.zero)
    bind(Unit.Wind, r.forces.textures.wind, r.zero)
    bind(Unit.Heat, r.forces.textures.heat, r.zero)
    bind(Unit.Shake, r.forces.textures.shake, r.zero)
    const tileStats = r.tiles?.stats()
    const detail = Boolean(r.tiles && tileStats && tileStats.loaded > 0 && ppr >= TILE_RADIUS)
    if (r.tiles) r.tiles.bind(Unit.TileAtlas, Unit.TileIndex)
    else { bind(Unit.TileAtlas, null, r.zero); bind(Unit.TileIndex, null, r.zero) }
    if (program.detail) r.details?.bind()

    const p = program.uniforms!
    gl.useProgram(program.program)
    for (const [name, unit] of [['uDay', Unit.Day], ['uNight', Unit.Night], ['uCloud', Unit.Cloud],
      ['uElevation', Unit.Elevation], ['uDelta', Unit.Delta], ['uWave', Unit.Wave], ['uWind', Unit.Wind],
      ['uHeat', Unit.Heat], ['uShake', Unit.Shake], ['uTileAtlas', Unit.TileAtlas], ['uTileIndex', Unit.TileIndex]] as const)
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
    // Kept small so float precision holds over long sessions; every animated term is periodic or slow.
    gl.uniform1f(p.uTime, view.time % 3600)
    gl.uniform1i(p.uMode, MODES[view.mode] ?? 0)
    gl.uniform1f(p.uClouds, Math.max(0, Math.min(1, view.clouds || 0)))
    gl.uniform1f(p.uAtmosphere, view.atmosphere ? 1 : 0)
    gl.uniform1f(p.uSeaLevel, Number.isFinite(view.seaLevel) ? view.seaLevel : 0)
    gl.uniform4f(p.uGrid, view.grid ? gridStep(ppr) : 0, 0, 0, 0)
    const orthoRadius = globeScale('orthographic', view.zoom)
    // The 2k cloud layer thins as the view resolves finer ground than it holds.
    const cloudFade = 1 - .6 * smooth(350, 3000, ppr)
    gl.uniform4f(p.uScale, ppr, 1, cloudFade, Math.min(.12, .028 + 9 / orthoRadius))
    gl.uniform4f(p.uHas, r.overview.texture ? 1 : 0, hasForce, r.images.night.texture ? 1 : 0, r.images.clouds.texture ? 1 : 0)
    gl.uniform1f(p.uDetail, detail ? 1 : 0)
    gl.uniform1f(p.uImagery, r.images.day.texture ? 1 : 0)
    gl.uniform1i(p.uStormCount, count)
    gl.uniform4fv(p.uStormCentre, centre)
    gl.uniform4fv(p.uStormShape, shape)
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
    res = build()
    onChange()
  }
  canvas.addEventListener('webglcontextlost', onLost)
  canvas.addEventListener('webglcontextrestored', onRestored)

  if (!lost) {
    res = build()
    // The globe is the default view: without it the canvas is of no use.
    if (!programFor(res, 'orthographic')) {
      release(res, true)
      canvas.removeEventListener('webglcontextlost', onLost)
      canvas.removeEventListener('webglcontextrestored', onRestored)
      return undefined
    }
  }

  return {
    render,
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
      const supported = res.detailUnits && [...res.programs.values()].some(p => p.detail && !p.failed)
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
