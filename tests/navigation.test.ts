import {expect, test} from 'bun:test'
import {createProjection, invertPoint} from '@dajiaohuang/orbcraft'
import type {EarthProjection, EarthView} from '../src/earth'
import {
  anchorCamera, createGlobeInverse, createNavigation, globeScale, POLE_LIMIT, projectionFor, screenPoint, unprojectPoint, ZOOM_MAX, ZOOM_MIN,
  type ForceGestureEvent, type NavigationTool,
} from '../src/navigation'

const PROJECTIONS: EarthProjection[] = ['orthographic', 'equal-earth', 'mercator']
const W = 800, H = 600

function seeded(seed: number) {
  let s = seed >>> 0
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32 }
}

function makeView(over: Partial<EarthView> = {}): EarthView {
  return {
    width: W, height: H, longitude: 10, latitude: 20, zoom: 3, projection: 'orthographic', time: 0, sun: [0, 0], clouds: 0,
    atmosphere: false, mode: 'natural', seaLevel: 0, grid: false, lighting: false, ...over,
  }
}

type Listener = (event: any) => void
function fakeCanvas() {
  const listeners = new Map<string, Set<Listener>>()
  const captured = new Set<number>()
  const canvas = {
    style: {touchAction: 'auto'},
    addEventListener(type: string, fn: Listener) { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn) },
    removeEventListener(type: string, fn: Listener) { listeners.get(type)?.delete(fn) },
    getBoundingClientRect: () => ({left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0}),
    setPointerCapture: (id: number) => { captured.add(id) },
    releasePointerCapture: (id: number) => { captured.delete(id) },
    hasPointerCapture: (id: number) => captured.has(id),
    captured,
    count: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
    dispatch(type: string, init: Record<string, unknown>) {
      const event = {type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...init}
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event)
      return event
    },
  }
  return canvas
}

function rig(over: Partial<EarthView> = {}, tool: NavigationTool = 'pan') {
  const view = makeView(over)
  const state = {tool, strength: 1, radius: 5}
  const log = {
    changed: 0, casts: [] as ForceGestureEvent[], taps: [] as Array<[number[], number[]]>,
    hovers: [] as Array<[number[] | null, number[]]>, busy: [] as boolean[],
  }
  const canvas = fakeCanvas()
  const nav = createNavigation(canvas as unknown as HTMLCanvasElement, {
    view: () => view, changed: () => { log.changed++ }, tool: () => state.tool, strength: () => state.strength,
    radius: () => state.radius, hover: (ll, p) => { log.hovers.push([ll, p]) }, tap: (ll, p) => { log.taps.push([ll, p]) },
    cast: e => { log.casts.push(e) }, interacting: b => { log.busy.push(b) },
  })
  let clock = 1000
  const pointer = (type: string, id: number, x: number, y: number, extra: Record<string, unknown> = {}) =>
    canvas.dispatch(type, {pointerId: id, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: y, timeStamp: clock, ...extra})
  return {
    view, state, log, canvas, nav,
    wait(ms: number) { clock += ms },
    down(x: number, y: number, extra: Record<string, unknown> = {}, id = 1) { return pointer('pointerdown', id, x, y, extra) },
    move(x: number, y: number, extra: Record<string, unknown> = {}, id = 1) { return pointer('pointermove', id, x, y, extra) },
    up(x: number, y: number, extra: Record<string, unknown> = {}, id = 1) { return pointer('pointerup', id, x, y, {buttons: 0, ...extra}) },
    hover(x: number, y: number) { return pointer('pointermove', 99, x, y, {buttons: 0}) },
    wheel(x: number, y: number, deltaY: number, extra: Record<string, unknown> = {}) {
      return canvas.dispatch('wheel', {clientX: x, clientY: y, deltaY, deltaMode: 0, ctrlKey: false, ...extra})
    },
    /** Runs frames until nothing glides; returns the frame count. */
    settle(limit = 600) {
      let frames = 0
      while (nav.step(1 / 60) && frames < limit) frames++
      return frames
    },
  }
}

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol
const angularGap = (a: number[], b: number[]) => {
  const r = Math.PI / 180
  const c = Math.sin(a[1] * r) * Math.sin(b[1] * r) + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.cos((a[0] - b[0]) * r)
  return Math.acos(Math.min(1, c)) / r
}

// ── the maps ───────────────────────────────────────────────────────────────────────────────────────────────────────
test('screenPoint, unprojectPoint and projectionFor agree with Orbcraft createProjection', () => {
  const rand = seeded(7)
  let compared = 0
  for (const projection of PROJECTIONS) {
    for (let i = 0; i < 12; i++) {
      const view = makeView({
        projection, longitude: rand() * 360 - 180, latitude: rand() * 150 - 75, zoom: 1 + rand() * 6,
      })
      if (i === 0) Object.assign(view, {longitude: 179.9, latitude: 10})
      if (i === 1) Object.assign(view, {longitude: -179.9, latitude: 78})
      const reference = createProjection(projection, view, view)
      const mine = projectionFor(view)
      for (let j = 0; j < 40; j++) {
        const lon = rand() * 360 - 180, lat = rand() * 160 - 80
        const a = screenPoint(view, lon, lat), b = reference([lon, lat]), c = mine([lon, lat])
        // d3 does not clip a direct call: the far side of the globe projects to its mirror image.
        if (!a.visible) continue
        if (!b) continue
        compared++
        expect(near(a.x, b[0], 1e-6 * Math.max(1, Math.abs(b[0])) + 1e-4)).toBe(true)
        expect(near(a.y, b[1], 1e-6 * Math.max(1, Math.abs(b[1])) + 1e-4)).toBe(true)
        expect(c).not.toBeNull()
        expect(near(c![0], b[0], 1e-6)).toBe(true)
        expect(near(c![1], b[1], 1e-6)).toBe(true)
      }
      expect(mine.clipExtent()).toEqual(reference.clipExtent())
      expect(mine.scale()).toBeCloseTo(reference.scale(), 6)
      expect(mine.translate()).toEqual(reference.translate())
    }
  }
  expect(compared).toBeGreaterThan(500)
})

test('unprojectPoint inverts the map as invertPoint does, including the date line and the poles', () => {
  const views = [
    makeView(), makeView({longitude: 179.8, latitude: 5, zoom: 2}), makeView({longitude: -170, latitude: 86, zoom: 4}),
    ...PROJECTIONS.slice(1).flatMap(projection => [
      makeView({projection, zoom: 1.5, longitude: 150, latitude: 30}), makeView({projection, zoom: 6, longitude: 179.99, latitude: 10}),
      makeView({projection, zoom: 2.2, longitude: -20, latitude: 70}),
    ]),
  ]
  let compared = 0, blank = 0
  for (const view of views) {
    const reference = createProjection(view.projection, view, view)
    for (let y = 3; y < H; y += 41) for (let x = 3; x < W; x += 37) {
      const a = unprojectPoint(view, x, y), b = invertPoint(reference, view.projection, [x, y])
      // Pixels within a hair of the limb or the world's edge may fall either way.
      if (!!a !== !!b) {
        const back = b ? screenPoint(view, b[0], b[1]) : undefined
        const edge = back ? !back.visible : true
        expect(edge || Math.abs(a?.[1] ?? 0) > 85).toBe(true)
        continue
      }
      if (!a || !b) { blank++; continue }
      compared++
      expect(angularGap(a, b)).toBeLessThan(1e-4)
      const round = screenPoint(view, a[0], a[1])
      expect(Math.hypot(round.x - x, round.y - y)).toBeLessThan(1e-3)
    }
  }
  expect(compared).toBeGreaterThan(400)
  expect(blank).toBeGreaterThan(0)
})

test('projectionFor leaves the view untouched and clamps like the renderer', () => {
  const view = makeView({projection: 'mercator', latitude: 89, longitude: 200, zoom: 20})
  const copy = {...view}
  const projection = projectionFor(view)
  expect(view).toEqual(copy)
  const reference = createProjection('mercator', view, view)
  expect(projection.scale()).toBeCloseTo(reference.scale(), 6)
  expect(projection([0, 0])![0]).toBeCloseTo(reference([0, 0])![0], 6)
})

// ── dragging ───────────────────────────────────────────────────────────────────────────────────────────────────────
const dragCases: Array<[string, Partial<EarthView>, [number, number], [number, number]]> = [
  ['orthographic', {longitude: 10, latitude: 20, zoom: 3}, [300, 250], [450, 340]],
  ['orthographic at the limb', {longitude: 10, latitude: 20, zoom: 3}, [540, 250], [470, 300]],
  ['orthographic high latitude', {longitude: -75, latitude: 70, zoom: 3.2}, [330, 200], [470, 260]],
  ['orthographic across the date line', {longitude: 178, latitude: 5, zoom: 4}, [380, 300], [250, 300]],
  ['equal-earth', {projection: 'equal-earth', longitude: 10, latitude: 20, zoom: 2}, [300, 250], [450, 340]],
  ['equal-earth across the date line', {projection: 'equal-earth', longitude: 175, latitude: -20, zoom: 3}, [420, 280], [300, 360]],
  ['equal-earth high zoom', {projection: 'equal-earth', longitude: 2, latitude: 48, zoom: 9}, [300, 250], [350, 320]],
  ['mercator', {projection: 'mercator', longitude: 10, latitude: 20, zoom: 3}, [300, 250], [450, 340]],
  ['mercator across the date line', {projection: 'mercator', longitude: -179, latitude: 40, zoom: 5}, [350, 300], [520, 280]],
]
for (const [name, over, from, to] of dragCases) {
  test(`dragging holds the grabbed point under the pointer: ${name}`, () => {
    const t = rig(over)
    const grab = unprojectPoint(t.view, from[0], from[1])!
    expect(grab).not.toBeNull()
    t.down(from[0], from[1])
    for (let i = 1; i <= 12; i++) {
      t.wait(40)
      const x = from[0] + (to[0] - from[0]) * i / 12, y = from[1] + (to[1] - from[1]) * i / 12
      t.move(x, y)
      const p = screenPoint(t.view, grab[0], grab[1])
      if (i > 3) expect(Math.hypot(p.x - x, p.y - y)).toBeLessThan(.6)
    }
    t.wait(200)
    t.up(to[0], to[1])
    expect(Number.isFinite(t.view.longitude) && Number.isFinite(t.view.latitude)).toBe(true)
    expect(t.view.longitude).toBeGreaterThanOrEqual(-180)
    expect(t.view.longitude).toBeLessThan(180)
    expect(t.log.changed).toBeGreaterThan(0)
    // A drag that stopped before it ended does not coast.
    expect(t.nav.step(1 / 60)).toBe(false)
  })
}

test('drags stay finite and inside the latitude range near the poles in every projection', () => {
  const rand = seeded(11)
  for (const projection of PROJECTIONS) {
    for (const latitude of [89.99, 88, -88, 60]) {
      const t = rig({projection, latitude, longitude: rand() * 360 - 180, zoom: 2 + rand() * 4})
      const limit = projection === 'mercator' ? 85.0511287798066 : POLE_LIMIT
      for (let k = 0; k < 6; k++) {
        const x0 = 150 + rand() * 500, y0 = 100 + rand() * 400
        t.down(x0, y0)
        for (let i = 1; i <= 10; i++) { t.wait(30); t.move(x0 + (rand() - .5) * 400, y0 + (rand() - .5) * 400) }
        t.wait(200); t.up(400, 300)
        expect(Number.isFinite(t.view.longitude)).toBe(true)
        expect(Math.abs(t.view.latitude)).toBeLessThanOrEqual(limit + 1e-9)
        t.settle()
      }
    }
  }
})

test('anchorCamera is exact where one exists and null where the point cannot be held', () => {
  const view = makeView({zoom: 4, latitude: 45, longitude: 30})
  const grab = unprojectPoint(view, 350, 260)!
  const camera = anchorCamera(view, grab, 420, 330)!
  const p = screenPoint({...view, longitude: camera[0], latitude: camera[1]}, grab[0], grab[1])
  expect(Math.hypot(p.x - 420, p.y - 330)).toBeLessThan(1e-6)
  expect(anchorCamera(view, [Number.NaN, 0], 400, 300)).toBeNull()
})

// ── tools ──────────────────────────────────────────────────────────────────────────────────────────────────────────
test('pan tool: a click taps with the surface point, a drag does not, right and middle buttons never tap', () => {
  const t = rig()
  const ll = unprojectPoint(t.view, 380, 310)!
  t.down(380, 310); t.wait(90); t.up(380, 310)
  expect(t.log.taps.length).toBe(1)
  expect(angularGap(t.log.taps[0][0], ll)).toBeLessThan(1e-9)
  expect(t.log.taps[0][1]).toEqual([380, 310])
  expect(t.log.casts.length).toBe(0)
  expect(t.log.changed).toBe(0)
  // A jitter inside the slop still taps and does not move the globe.
  t.down(380, 310); t.wait(30); t.move(382, 311); t.wait(30); t.up(382, 311)
  expect(t.log.taps.length).toBe(2)
  expect(t.log.changed).toBe(0)
  // A drag pans.
  t.down(380, 310); t.wait(30); t.move(420, 330); t.wait(300); t.up(420, 330)
  expect(t.log.taps.length).toBe(2)
  expect(t.log.changed).toBeGreaterThan(0)
  // Other buttons pan and never tap.
  for (const button of [1, 2]) {
    const before = t.log.changed
    t.down(380, 310, {button}); t.wait(30); t.move(390, 310, {button}); t.wait(300); t.up(390, 310, {button})
    expect(t.log.taps.length).toBe(2)
    expect(t.log.changed).toBeGreaterThan(before)
  }
  // A tap off the globe is not a tap.
  const off = rig({zoom: 1.5})
  off.down(30, 30); off.up(30, 30)
  expect(off.log.taps.length).toBe(0)
})

test('hover reports the surface point for mouse and pen, null off the globe, and nothing for touch', () => {
  const t = rig({zoom: 1.5})
  t.hover(400, 300)
  expect(t.log.hovers.at(-1)![0]).not.toBeNull()
  expect(t.log.hovers.at(-1)![1]).toEqual([400, 300])
  t.hover(5, 5)
  expect(t.log.hovers.at(-1)![0]).toBeNull()
  const n = t.log.hovers.length
  t.canvas.dispatch('pointermove', {pointerId: 5, pointerType: 'touch', button: 0, buttons: 0, clientX: 400, clientY: 300, timeStamp: 1})
  expect(t.log.hovers.length).toBe(n)
  t.canvas.dispatch('pointerleave', {pointerId: 99, pointerType: 'mouse', clientX: 810, clientY: 300, timeStamp: 1})
  expect(t.log.hovers.at(-1)![0]).toBeNull()
})

test('auto tool: a tap is an impact, a slow stroke a rift, a fast swipe a tsunami, a circle a storm', () => {
  const t = rig({zoom: 3.4}, 'auto')
  t.state.radius = 6; t.state.strength = 1.5
  const at = unprojectPoint(t.view, 400, 300)!
  t.down(400, 300); t.wait(60); t.up(400, 300)
  expect(t.log.casts.length).toBe(1)
  expect(t.log.casts[0].kind).toBe('impact')
  expect(angularGap([t.log.casts[0].lon, t.log.casts[0].lat], at)).toBeLessThan(1e-9)
  expect(t.log.casts[0].radiusDeg).toBe(6)
  expect(t.log.casts[0].strength).toBe(1.5)
  expect(t.log.changed).toBe(0)

  t.log.casts.length = 0
  t.down(250, 300)
  for (let i = 1; i <= 20; i++) { t.wait(60); t.move(250 + i * 10, 300 + Math.sin(i / 3) * 12) }
  t.up(450, 300)
  expect(t.log.casts.length).toBeGreaterThan(1)
  expect(t.log.casts.every(e => e.kind === 'rift' && Number.isFinite(e.bearingDeg))).toBe(true)

  t.log.casts.length = 0
  t.down(250, 300)
  for (let i = 1; i <= 6; i++) { t.wait(15); t.move(250 + i * 35, 300) }
  t.up(460, 300)
  expect(t.log.casts.map(e => e.kind)).toEqual(['tsunami'])
  expect(t.log.casts[0].bearingDeg).toBeGreaterThan(80)
  expect(t.log.casts[0].bearingDeg).toBeLessThan(100)

  t.log.casts.length = 0
  t.down(460, 300)
  for (let i = 1; i <= 40; i++) {
    t.wait(25)
    const a = i / 40 * Math.PI * 2.3
    t.move(400 + Math.cos(a) * 60, 300 + Math.sin(a) * 60)
  }
  t.up(400 + Math.cos(Math.PI * 2.3) * 60, 300 + Math.sin(Math.PI * 2.3) * 60)
  expect(t.log.casts.filter(e => e.kind === 'storm').length).toBe(1)
  expect(Math.abs(t.log.casts.find(e => e.kind === 'storm')!.spin!)).toBe(1)
  expect(angularGap([t.log.casts[0].lon, t.log.casts[0].lat], at)).toBeLessThan(3)
})

test('explicit tools cast on press and along the drag, with their own kind', () => {
  const kinds = ['impact', 'rift', 'tsunami', 'storm', 'volcano', 'uplift', 'erode', 'cool', 'heat', 'quake'] as const
  for (const kind of kinds) {
    const t = rig({}, kind)
    t.down(380, 300)
    expect(t.log.casts.map(e => e.kind)).toEqual([kind])
    for (let i = 1; i <= 8; i++) { t.wait(30); t.move(380 + i * 12, 300) }
    t.up(476, 300)
    expect(t.log.casts.length).toBeGreaterThan(2)
    expect(t.log.casts.every(e => e.kind === kind && Number.isFinite(e.lon) && Number.isFinite(e.lat))).toBe(true)
    expect(t.log.taps.length).toBe(0)
  }
})

test('cast tools: right and middle drags pan temporarily, a press off the globe does nothing', () => {
  const t = rig({zoom: 2}, 'volcano')
  for (const button of [1, 2]) {
    const before = {lon: t.view.longitude, changed: t.log.changed}
    t.down(400, 300, {button}); t.wait(30); t.move(430, 300, {button}); t.wait(300); t.up(430, 300, {button})
    expect(t.log.casts.length).toBe(0)
    expect(t.view.longitude).not.toBe(before.lon)
    expect(t.log.changed).toBeGreaterThan(before.changed)
  }
  const changed = t.log.changed
  t.down(10, 10); t.move(60, 60); t.up(60, 60)
  expect(t.log.casts.length).toBe(0)
  expect(t.log.changed).toBe(changed)
})

test('a bad radius or strength falls back instead of throwing', () => {
  const t = rig({}, 'volcano')
  t.state.radius = 0; t.state.strength = Number.NaN
  expect(() => { t.down(400, 300); t.up(400, 300) }).not.toThrow()
  expect(t.log.casts[0].radiusDeg).toBe(5)
  expect(t.log.casts[0].strength).toBe(1)
})

// ── touch ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const touch = {pointerType: 'touch'}
test('touch: one finger casts, a second cancels the cast and pinches about its centre', () => {
  const t = rig({zoom: 3}, 'volcano')
  t.down(300, 250, touch, 1)
  expect(t.log.casts.length).toBe(1)
  t.wait(30); t.move(310, 250, touch, 1)
  const casts = t.log.casts.length
  t.down(400, 250, touch, 2)
  const grab = unprojectPoint(t.view, 355, 250)!
  const zoom0 = t.view.zoom
  for (let i = 1; i <= 10; i++) {
    t.wait(20)
    t.move(310 - i * 5, 250, touch, 1)
    t.move(400 + i * 5, 250, touch, 2)
  }
  expect(t.log.casts.length).toBe(casts)
  // The fingers went 90 → 190 px apart.
  expect(t.view.zoom).toBeCloseTo(zoom0 + Math.log2(190 / 90), 6)
  const p = screenPoint(t.view, grab[0], grab[1])
  expect(Math.hypot(p.x - 355, p.y - 250)).toBeLessThan(.6)
  t.up(260, 250, touch, 1)
  t.wait(20); t.move(450, 260, touch, 2); t.up(450, 260, touch, 2)
  expect(t.log.casts.length).toBe(casts)
  expect(t.log.taps.length).toBe(0)
})

test('touch: two fingers moving together rotate the globe, and zoom stays inside the limits', () => {
  const t = rig({zoom: 13.5, projection: 'equal-earth', latitude: 30})
  const lon = t.view.longitude
  t.down(300, 300, touch, 1); t.down(400, 300, touch, 2)
  for (let i = 1; i <= 8; i++) { t.wait(25); t.move(300 + i * 10, 300, touch, 1); t.move(400 + i * 10, 300, touch, 2) }
  expect(t.view.longitude).not.toBe(lon)
  for (let i = 1; i <= 8; i++) { t.wait(25); t.move(380, 300, touch, 1); t.move(380 + 100 + i * 120, 300, touch, 2) }
  expect(t.view.zoom).toBeLessThanOrEqual(ZOOM_MAX)
  t.move(380, 300, touch, 1); t.move(381, 300, touch, 2)
  expect(t.view.zoom).toBeGreaterThanOrEqual(ZOOM_MIN)
  t.up(380, 300, touch, 1); t.up(381, 300, touch, 2)
})

test('touch: lifting one finger of a pinch carries on as a pan that never taps', () => {
  const t = rig({zoom: 3})
  t.down(300, 300, touch, 1); t.down(400, 300, touch, 2)
  t.wait(30); t.move(310, 300, touch, 1); t.move(410, 300, touch, 2)
  t.up(310, 300, touch, 1)
  const before = t.view.longitude
  t.wait(30); t.move(430, 300, touch, 2); t.wait(30); t.move(470, 300, touch, 2)
  expect(t.view.longitude).not.toBe(before)
  t.wait(300); t.up(470, 300, touch, 2)
  expect(t.log.taps.length).toBe(0)
})

test('touch tap in the pan tool taps and a third finger is ignored', () => {
  const t = rig()
  t.down(400, 300, touch, 1); t.wait(80); t.up(401, 300, touch, 1)
  expect(t.log.taps.length).toBe(1)
  t.down(300, 300, touch, 1); t.down(500, 300, touch, 2)
  const zoom = t.view.zoom
  t.down(400, 400, touch, 3)
  t.move(400, 500, touch, 3)
  expect(t.view.zoom).toBe(zoom)
  t.up(400, 500, touch, 3)
  t.up(300, 300, touch, 1); t.up(500, 300, touch, 2)
})

test('a lost pointer cancels the stroke without effect and settles interacting', () => {
  const t = rig({}, 'auto')
  t.down(400, 300)
  t.canvas.dispatch('pointercancel', {pointerId: 1, pointerType: 'mouse', clientX: 400, clientY: 300, timeStamp: 1})
  t.up(400, 300)
  expect(t.log.casts.length).toBe(0)
  expect(t.log.busy).toEqual([true, false])
})

// ── wheel, zoom, inertia ───────────────────────────────────────────────────────────────────────────────────────────
for (const projection of PROJECTIONS) {
  test(`wheel zoom glides and keeps the point under the pointer: ${projection}`, () => {
    const t = rig({projection, longitude: 20, latitude: 35, zoom: 3})
    const x = 520, y = 220, ll = unprojectPoint(t.view, x, y)!
    const event = t.wheel(x, y, -300)
    expect(event.defaultPrevented).toBe(true)
    expect(t.view.zoom).toBe(3)
    expect(t.nav.step(1 / 60)).toBe(true)
    t.settle()
    expect(t.view.zoom).toBeCloseTo(3 + 300 * .0028, 6)
    const p = screenPoint(t.view, ll[0], ll[1])
    expect(Math.hypot(p.x - x, p.y - y)).toBeLessThan(1)
    t.wheel(x, y, 120)
    t.wheel(x, y, 120)
    t.settle()
    expect(t.view.zoom).toBeCloseTo(3 + 300 * .0028 - 240 * .0028, 6)
    expect(t.log.busy.at(-1)).toBe(false)
  })
}

test('wheel units, ctrl pinch and the zoom limits', () => {
  const t = rig({zoom: 5})
  t.wheel(400, 300, -3, {deltaMode: 1}); t.settle()
  expect(t.view.zoom).toBeCloseTo(5 + 48 * .0028, 6)
  t.wheel(400, 300, -10, {ctrlKey: true}); t.settle()
  expect(t.view.zoom).toBeCloseTo(5 + 48 * .0028 + 10 * .011, 6)
  for (let i = 0; i < 40; i++) t.wheel(400, 300, -2000)
  t.settle()
  expect(t.view.zoom).toBe(ZOOM_MAX)
  for (let i = 0; i < 40; i++) t.wheel(400, 300, 2000)
  t.settle()
  expect(t.view.zoom).toBe(ZOOM_MIN)
  t.wheel(400, 300, 0)
  expect(t.nav.step(1 / 60)).toBe(false)
})

test('wheel off the globe zooms about the centre', () => {
  const t = rig({zoom: 2})
  const {longitude, latitude} = t.view
  t.wheel(20, 20, -200); t.settle()
  expect(t.view.zoom).toBeGreaterThan(2)
  expect(t.view.longitude).toBe(longitude)
  expect(t.view.latitude).toBe(latitude)
})

test('zoom(factor) glides about the centre and ignores nonsense', () => {
  const t = rig({zoom: 4})
  const {longitude, latitude} = t.view
  t.nav.zoom(4)
  expect(t.nav.step(1 / 60)).toBe(true)
  t.settle()
  expect(t.view.zoom).toBeCloseTo(6, 6)
  expect(t.view.longitude).toBe(longitude)
  expect(t.view.latitude).toBe(latitude)
  t.nav.zoom(.5); t.nav.zoom(.5); t.settle()
  expect(t.view.zoom).toBeCloseTo(4, 6)
  for (const bad of [0, -2, Number.NaN, Infinity]) { t.nav.zoom(bad); expect(t.nav.step(1 / 60)).toBe(false) }
  t.nav.zoom(1e9); t.settle()
  expect(t.view.zoom).toBe(ZOOM_MAX)
  t.nav.zoom(1e-9); t.settle()
  expect(t.view.zoom).toBe(ZOOM_MIN)
})

test('a fast drag coasts, decays and stops; a pause before release does not coast', () => {
  const t = rig({zoom: 3})
  t.down(200, 300)
  for (let i = 1; i <= 8; i++) { t.wait(16); t.move(200 + i * 30, 300) }
  const released = t.view.longitude
  t.wait(16); t.up(440, 300)
  expect(t.log.busy.at(-1)).toBe(true)
  expect(t.nav.step(1 / 60)).toBe(true)
  const frames = t.settle()
  expect(frames).toBeGreaterThan(10)
  expect(frames).toBeLessThan(400)
  expect(t.view.longitude).not.toBe(released)
  // Dragging right turns the globe westward, and the coast continues that way.
  expect(wrapDiff(t.view.longitude, released)).toBeLessThan(0)
  expect(t.log.busy.at(-1)).toBe(false)

  const still = rig({zoom: 3})
  still.down(200, 300)
  for (let i = 1; i <= 8; i++) { still.wait(16); still.move(200 + i * 30, 300) }
  still.wait(250); still.up(440, 300)
  expect(still.nav.step(1 / 60)).toBe(false)
})
const wrapDiff = (a: number, b: number) => ((a - b + 540) % 360) - 180

test('a new press stops a coast and a flight', () => {
  const t = rig({zoom: 3})
  t.down(200, 300)
  for (let i = 1; i <= 8; i++) { t.wait(16); t.move(200 + i * 30, 300) }
  t.wait(16); t.up(440, 300)
  expect(t.nav.step(1 / 60)).toBe(true)
  t.down(300, 300)
  expect(t.nav.step(1 / 60)).toBe(false)
  t.up(300, 300)
  t.nav.fly(100, 0, 3)
  expect(t.nav.step(1 / 60)).toBe(true)
  t.down(300, 300)
  expect(t.nav.step(1 / 60)).toBe(false)
  t.up(300, 300)
})

// ── flights ────────────────────────────────────────────────────────────────────────────────────────────────────────
for (const projection of PROJECTIONS) {
  test(`fly crosses the date line the short way and lands exactly: ${projection}`, () => {
    const t = rig({projection, longitude: 170, latitude: 10, zoom: 3})
    const start = t.log.changed
    t.nav.fly(-170, 10, 5)
    expect(t.nav.step(0)).toBe(true)
    let frames = 0, minAbs = 180
    while (t.nav.step(1 / 60)) {
      frames++
      minAbs = Math.min(minAbs, Math.abs(t.view.longitude))
      expect(Number.isFinite(t.view.latitude)).toBe(true)
      if (frames > 1000) break
    }
    expect(frames).toBeGreaterThan(10)
    expect(minAbs).toBeGreaterThan(165)
    expect(t.view.longitude).toBeCloseTo(-170, 9)
    expect(t.view.latitude).toBeCloseTo(10, 9)
    expect(t.view.zoom).toBe(5)
    expect(t.log.changed).toBeGreaterThan(start + 10)
    expect(t.log.busy.at(-1)).toBe(false)
    expect(t.nav.step(1 / 60)).toBe(false)
  })
}

test('a long flight dips out and comes back; short ones do not', () => {
  const far = rig({longitude: 0, latitude: 0, zoom: 4})
  far.nav.fly(120, 40, 4)
  let minZoom = Infinity
  while (far.nav.step(1 / 60)) minZoom = Math.min(minZoom, far.view.zoom)
  expect(minZoom).toBeLessThan(3.2)
  expect(far.view.zoom).toBe(4)

  const near = rig({longitude: 0, latitude: 0, zoom: 6})
  near.nav.fly(.2, .1)
  let lowest = Infinity
  while (near.nav.step(1 / 60)) lowest = Math.min(lowest, near.view.zoom)
  expect(lowest).toBeGreaterThan(5.98)
  expect(near.view.zoom).toBe(6)
})

test('fly handles the poles, antipodes, bad input and a projection switch mid-flight', () => {
  for (const projection of PROJECTIONS) {
    for (const [lon, lat] of [[0, 90], [30, -90], [180, 0], [0, 89.5], [-179.99, 50]]) {
      const t = rig({projection, longitude: 0, latitude: 0, zoom: 3})
      t.nav.fly(lon, lat, 6)
      let frames = 0
      while (t.nav.step(1 / 60) && frames++ < 1000) {
        expect(Number.isFinite(t.view.longitude) && Number.isFinite(t.view.latitude) && Number.isFinite(t.view.zoom)).toBe(true)
      }
      const limit = projection === 'mercator' ? 85.0511287798066 : POLE_LIMIT
      expect(Math.abs(t.view.latitude)).toBeLessThanOrEqual(limit + 1e-9)
      expect(t.view.zoom).toBe(6)
    }
  }
  const t = rig()
  const before = {...t.view}
  t.nav.fly(Number.NaN, 3); t.nav.fly(3, Infinity)
  expect(t.nav.step(1 / 60)).toBe(false)
  expect(t.view).toEqual(before)
  t.nav.fly(t.view.longitude, t.view.latitude)
  expect(t.nav.step(1 / 60)).toBe(false)
  t.nav.fly(60, 30, 99)
  t.view.projection = 'mercator'
  t.settle()
  expect(t.view.zoom).toBe(ZOOM_MAX)
  expect(t.view.longitude).toBeCloseTo(60, 9)
})

test('a projection switch clamps the latitude and large frame gaps are bounded', () => {
  const t = rig({latitude: 88})
  t.view.projection = 'mercator'
  const before = t.log.changed
  t.nav.step(1 / 60)
  expect(t.view.latitude).toBeCloseTo(85.0511287798066, 9)
  expect(t.log.changed).toBe(before + 1)
  const g = rig({zoom: 3})
  g.nav.fly(90, 0)
  g.nav.step(60)
  expect(g.view.longitude).not.toBeCloseTo(90, 1)
  expect(g.nav.step(Number.NaN)).toBe(true)
})

// ── lifecycle ──────────────────────────────────────────────────────────────────────────────────────────────────────
test('the canvas gets touch-action none, wheel and context menu are blocked, and dispose undoes everything', () => {
  const t = rig({}, 'auto')
  expect(t.canvas.style.touchAction).toBe('none')
  expect(t.canvas.dispatch('contextmenu', {}).defaultPrevented).toBe(true)
  expect(t.canvas.dispatch('mousedown', {button: 1}).defaultPrevented).toBe(true)
  expect(t.canvas.dispatch('mousedown', {button: 0}).defaultPrevented).toBe(false)
  t.down(400, 300)
  expect(t.canvas.captured.size).toBe(1)
  t.nav.zoom(2)
  expect(t.log.busy.at(-1)).toBe(true)
  t.nav.dispose()
  expect(t.canvas.style.touchAction).toBe('auto')
  expect(t.canvas.count()).toBe(0)
  expect(t.canvas.captured.size).toBe(0)
  expect(t.log.busy.at(-1)).toBe(false)
  const calls = t.log.changed
  t.nav.zoom(2); t.nav.fly(10, 10); t.down(400, 300); t.up(400, 300)
  expect(t.nav.step(1 / 60)).toBe(false)
  expect(t.log.changed).toBe(calls)
  expect(t.log.casts.length).toBe(0)
  expect(() => t.nav.dispose()).not.toThrow()
})

test('the view object is read afresh and written in place', () => {
  const view = makeView()
  const canvas = fakeCanvas()
  let reads = 0
  const nav = createNavigation(canvas as unknown as HTMLCanvasElement, {
    view: () => { reads++; return view }, changed() {}, tool: () => 'pan', strength: () => 1, radius: () => 5,
    hover() {}, tap() {}, cast() {}, interacting() {},
  })
  nav.fly(50, 10, 4)
  while (nav.step(1 / 60));
  expect(reads).toBeGreaterThan(5)
  expect(view.longitude).toBeCloseTo(50, 9)
  expect(view.zoom).toBe(4)
  expect(view.width).toBe(W)
  nav.dispose()
})

test('the globe inverse behind unprojectPoint is shared: same positions, and the scale of projectionFor', () => {
  const inverse = createGlobeInverse(), out = [0, 0]
  for (const projection of PROJECTIONS) {
    const v = makeView({projection, longitude: 179, latitude: -30, zoom: 1.5})
    expect(globeScale(projection, v.zoom)).toBeCloseTo(projectionFor(v).scale(), 6)
    inverse.setView(v)
    for (let y = 5; y < H; y += 53) for (let x = 5; x < W; x += 61) {
      const ll = unprojectPoint(v, x, y)
      expect(inverse.position(x, y, out)).toBe(ll !== null)
      if (ll) expect(out).toEqual(ll)
    }
  }
})
