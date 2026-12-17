import {expect, test} from 'bun:test'
import {geoEqualEarth, geoMercator, geoOrthographic} from 'd3-geo'
import {createEffects, impactDelay, type ForceGestureEvent} from '../src/effects'

const KINDS = ['impact', 'volcano', 'storm', 'tsunami', 'rift', 'quake', 'uplift', 'erode', 'cool', 'heat'] as const
const W = 800, H = 600

type Call = [string, ...number[]]

/** A 2D context stand-in that records every drawing call and the state in force when it happened. */
function fakeContext(failOnStroke = false) {
  const calls: Call[] = []
  const dashes: number[] = []
  const strokes: Array<{op: string, alpha: number, width: number}> = []
  const state: Record<string, unknown> = {
    globalAlpha: 1, globalCompositeOperation: 'source-over', lineWidth: 1, strokeStyle: '#000', fillStyle: '#000',
    lineCap: 'butt', lineJoin: 'miter',
  }
  let depth = 0, maxDepth = 0
  const stack: Array<Record<string, unknown>> = []
  const log = (name: string) => (...args: number[]) => { calls.push([name, ...args]) }
  const c = {
    save() { stack.push({...state}); depth++; maxDepth = Math.max(maxDepth, depth); calls.push(['save']) },
    restore() { Object.assign(state, stack.pop()); depth--; calls.push(['restore']) },
    beginPath: log('beginPath'), moveTo: log('moveTo'), lineTo: log('lineTo'), arc: log('arc'), closePath: log('closePath'),
    setLineDash(pattern: number[]) { calls.push(['setLineDash']); dashes.push(pattern.length) },
    stroke() {
      if (failOnStroke) { failOnStroke = false; throw new Error('lost context') }
      calls.push(['stroke']); strokes.push({op: String(state.globalCompositeOperation), alpha: Number(state.globalAlpha), width: Number(state.lineWidth)}) },
    fill() { calls.push(['fill']); strokes.push({op: String(state.globalCompositeOperation), alpha: Number(state.globalAlpha), width: 0}) },
    clearRect: log('clearRect'), fillRect: log('fillRect'), strokeRect: log('strokeRect'), drawImage: log('drawImage'),
    createRadialGradient: log('createRadialGradient'), createLinearGradient: log('createLinearGradient'),
    fillText: log('fillText'), strokeText: log('strokeText'),
  }
  const target = new Proxy(c, {
    set(_t, key: string, value) { state[key] = value; return true },
    get(t, key: string) { return key in t ? (t as Record<string, unknown>)[key] : state[key] },
  }) as unknown as CanvasRenderingContext2D
  return {c: target, calls, strokes, state, get depth() { return depth }, get maxDepth() { return maxDepth }}
}

const globe = (lon = 0, lat = 0, scale = 250) => geoOrthographic().scale(scale).translate([W / 2, H / 2]).rotate([-lon, -lat])
const flat = () => geoEqualEarth().scale(150).translate([W / 2, H / 2])
const event = (kind: ForceGestureEvent['kind'], lon = 0, lat = 0, extra: Partial<ForceGestureEvent> = {}): ForceGestureEvent =>
  ({kind, lon, lat, radiusDeg: 12, strength: .8, bearingDeg: 70, ...extra})
const paints = (calls: Call[]) => calls.filter(([n]) => n === 'stroke' || n === 'fill').length
const SAMPLE = {impact: 1.4, volcano: 1.6, storm: 2, tsunami: 1.4, rift: .9, quake: .8, uplift: 1.2, erode: 1.1, cool: 1.1, heat: 1.1}

function render(effects: ReturnType<typeof createEffects>, projection = globe()) {
  const ctx = fakeContext()
  effects.draw(ctx.c, projection, W, H)
  return ctx
}

function run(events: ForceGestureEvent[], at: number, projection = globe(), dt = 1 / 60) {
  const effects = createEffects()
  for (const e of events) effects.add(e)
  let t = 0
  while (t + dt <= at) { effects.step(dt); t += dt }
  return {effects, ctx: render(effects, projection)}
}

test('the interface is inert until an event arrives and ends with its lifetime', () => {
  const effects = createEffects()
  expect(effects.active).toBe(false)
  const idle = render(effects)
  expect(idle.calls).toEqual([])
  effects.add(event('impact'))
  expect(effects.active).toBe(true)
  for (let i = 0; i < 20; i++) effects.step(.25)
  expect(effects.active).toBe(false)
  effects.add(event('storm'))
  effects.clear()
  expect(effects.active).toBe(false)
  expect(render(effects).calls).toEqual([])
})

test('events the library cannot animate are ignored, and the caller keeps its object', () => {
  const effects = createEffects()
  for (const bad of [
    {...event('impact'), kind: 'comet'}, event('impact', NaN), event('impact', 0, 91), event('storm', 0, 0, {radiusDeg: 0}),
    event('rift', 0, 0, {strength: 0}), event('heat', 0, 0, {strength: Infinity}), null, 3,
  ]) effects.add(bad as unknown as ForceGestureEvent)
  expect(effects.active).toBe(false)
  const given = Object.freeze(event('volcano'))
  effects.add(given)
  expect(effects.active).toBe(true)
  expect(given).toEqual(event('volcano'))
})

test('non-finite or non-positive steps change nothing, and long steps are capped', () => {
  const effects = createEffects()
  effects.add(event('quake'))
  const before = JSON.stringify(render(effects).calls)
  for (const dt of [NaN, -1, 0, Infinity]) effects.step(dt)
  expect(JSON.stringify(render(effects).calls)).toBe(before)
  // A stalled tab returns with one huge dt: the effect advances at most a quarter second, not past its end.
  effects.step(1e6)
  expect(effects.active).toBe(true)
})

test('every kind draws over the visible face, balances the context state and never clears the canvas', () => {
  for (const kind of KINDS) {
    const {ctx} = run([event(kind)], SAMPLE[kind])
    expect(paints(ctx.calls)).toBeGreaterThan(0)
    const names = new Set(ctx.calls.map(([n]) => n))
    for (const forbidden of ['clearRect', 'fillRect', 'strokeRect', 'drawImage', 'fillText', 'strokeText', 'createRadialGradient', 'createLinearGradient']) {
      expect(names.has(forbidden)).toBe(false)
    }
    expect(ctx.calls.filter(([n]) => n === 'save').length).toBe(1)
    expect(ctx.calls.filter(([n]) => n === 'restore').length).toBe(1)
    expect(ctx.depth).toBe(0)
    // Composite mode, alpha and line settings are restored to what the caller had.
    expect(ctx.state.globalCompositeOperation).toBe('source-over')
    expect(ctx.state.globalAlpha).toBe(1)
    expect(ctx.state.lineCap).toBe('butt')
    for (const s of ctx.strokes) expect(s.alpha >= 0 && s.alpha <= 1).toBe(true)
  }
})

test('every kind also draws on flat maps, and all coordinates stay finite', () => {
  for (const projection of [flat(), geoMercator().scale(150).translate([W / 2, H / 2])]) {
    for (const kind of KINDS) {
      const {ctx} = run([event(kind, 10, 20)], SAMPLE[kind], projection)
      expect(paints(ctx.calls)).toBeGreaterThan(0)
      for (const [, ...numbers] of ctx.calls) for (const n of numbers) expect(Number.isFinite(n)).toBe(true)
    }
  }
})

test('the meteor flies for impactDelay seconds, then the ring and ejecta take over', () => {
  const approach = run([event('impact')], impactDelay * .5).ctx
  const after = run([event('impact')], impactDelay + 1).ctx
  expect(approach.strokes.some(s => s.op === 'lighter')).toBe(true)
  expect(paints(approach.calls)).toBeGreaterThan(0)
  // The ember disc and the shock rings exist only after touchdown.
  expect(approach.calls.some(([n]) => n === 'closePath')).toBe(false)
  expect(after.calls.some(([n]) => n === 'closePath')).toBe(true)
  // Only the time since add() matters: the same age through different step sizes draws the same.
  const a = run([event('impact')], .5, globe(), 1 / 16).ctx
  const b = run([event('impact')], .5, globe(), 1 / 32).ctx
  expect(JSON.stringify(a.calls)).toBe(JSON.stringify(b.calls))
})

test('stepping is repeatable and drawing twice gives the same picture', () => {
  const effects = createEffects()
  effects.add(event('storm', 30, 20, {spin: -1}))
  effects.add(event('volcano', -40, 10))
  effects.step(1.2)
  expect(JSON.stringify(render(effects).calls)).toBe(JSON.stringify(render(effects).calls))
})

test('nothing is drawn on the back of a globe, and an effect at the limb never draws across it', () => {
  for (const kind of KINDS) {
    const {ctx} = run([event(kind, 180, 0)], SAMPLE[kind], globe(0, 0))
    expect(paints(ctx.calls)).toBe(0)
  }
  // Centred on the limb (90 degrees away): every line segment must stay on one side of the disc.
  for (const kind of KINDS) {
    const {ctx} = run([event(kind, 88, 0, {radiusDeg: 20})], SAMPLE[kind], globe(0, 0))
    let from: number[] | undefined
    for (const [name, ...a] of ctx.calls) {
      if (name === 'moveTo') from = a
      if (name === 'lineTo' && from) {
        // Short hops only: a segment between two visible points of one smooth curve is never longer than a fraction of the disc.
        expect(Math.hypot(a[0] - from[0], a[1] - from[1])).toBeLessThan(250 * 1.1)
        from = a
      }
    }
    // The projected ground ring of a visible point stays inside the disc (lifted trails may leave it).
  }
})

test('a globe turned around hides and shows the same effect symmetrically', () => {
  const front = run([event('quake', 0, 0)], .8, globe(0, 0)).ctx
  const rear = run([event('quake', 0, 0)], .8, globe(180, 0)).ctx
  expect(paints(front.calls)).toBeGreaterThan(0)
  expect(paints(rear.calls)).toBe(0)
})

test('lines are cut at the antimeridian on flat maps instead of crossing the map', () => {
  const projection = flat()
  const left = projection([-180, 0])![0], right = projection([180, 0])![0]
  const world = right - left
  for (const kind of KINDS) {
    const {ctx} = run([event(kind, 179, 15, {radiusDeg: 25})], SAMPLE[kind], projection)
    let from: number[] | undefined
    for (const [name, ...a] of ctx.calls) {
      if (name === 'moveTo') from = a
      if (name === 'lineTo' && from) {
        expect(Math.hypot(a[0] - from[0], a[1] - from[1])).toBeLessThan(world * .4 + 1e-6)
        from = a
      }
    }
  }
})

test('mercator poles do not produce infinite or runaway coordinates', () => {
  const projection = geoMercator().scale(150).translate([W / 2, H / 2])
  for (const kind of KINDS) {
    const {ctx} = run([event(kind, 20, 89.9, {radiusDeg: 15})], SAMPLE[kind], projection)
    for (const [, ...numbers] of ctx.calls) for (const n of numbers) expect(Math.abs(n)).toBeLessThan(1e6)
  }
})

test('a quick change between a globe and a flat map fades in rather than snapping', () => {
  const effects = createEffects()
  effects.add(event('storm', 0, 0))
  effects.add(event('volcano', 5, 5))
  effects.step(1.5)
  const peak = (ctx: ReturnType<typeof fakeContext>) => Math.max(0, ...ctx.strokes.map(s => s.alpha))
  const globeFrame = render(effects, globe())
  const steady = peak(globeFrame)
  const first = render(effects, flat())
  expect(paints(first.calls)).toBe(0)
  const second = render(effects, flat())
  expect(peak(second)).toBeLessThan(steady)
  for (let i = 0; i < 12; i++) render(effects, flat())
  const settled = render(effects, flat())
  expect(peak(settled)).toBeGreaterThan(peak(second))
  // Going back to the globe repeats it.
  expect(paints(render(effects, globe()).calls)).toBe(0)
})

test('drawing does not modify the projection and survives odd sizes and projections', () => {
  const projection = globe(30, 10)
  const before = JSON.stringify([projection.scale(), projection.translate(), projection.rotate(), projection.clipAngle()])
  const effects = createEffects()
  effects.add(event('impact', 30, 10))
  effects.step(1)
  render(effects, projection)
  expect(JSON.stringify([projection.scale(), projection.translate(), projection.rotate(), projection.clipAngle()])).toBe(before)
  for (const [w, h] of [[0, 0], [-5, 10], [NaN, 100], [Infinity, 3]]) {
    const ctx = fakeContext()
    effects.draw(ctx.c, projection, w, h)
    expect(ctx.calls).toEqual([])
  }
  const tiny = fakeContext()
  effects.draw(tiny.c, projection, 1, 1)
  expect(tiny.depth).toBe(0)
  const broken = fakeContext()
  effects.draw(broken.c, geoOrthographic().scale(0), W, H)
  expect(broken.calls).toEqual([])
})

test('a throwing context still leaves the state stack balanced', () => {
  const effects = createEffects()
  effects.add(event('rift'))
  effects.step(.5)
  const ctx = fakeContext(true)
  expect(() => effects.draw(ctx.c, globe(), W, H)).toThrow('lost context')
  expect(ctx.depth).toBe(0)
  // Batches were reset: the next frame is a normal one.
  expect(paints(render(effects).calls)).toBeGreaterThan(0)
})

test('many overlapping effects stay inside a bounded drawing budget', () => {
  const effects = createEffects()
  for (let i = 0; i < 100; i++) effects.add(event(KINDS[i % KINDS.length], (i * 7) % 60 - 30, (i * 5) % 40 - 20, {radiusDeg: 15}))
  for (let i = 0; i < 6; i++) effects.step(.3)
  expect(effects.active).toBe(true)
  const heavy = render(effects)
  // At most 16 effects survive, and the call count does not grow with the 84 that were dropped.
  const single = run([event('storm')], 1.5).ctx
  expect(heavy.calls.length).toBeLessThan(single.calls.length * 16)
  expect(heavy.calls.length).toBeLessThan(12000)
  const started = performance.now()
  for (let i = 0; i < 20; i++) render(effects)
  expect((performance.now() - started) / 20).toBeLessThan(40)
})

test('dense particle layers are batched into a few paths per style', () => {
  const {ctx} = run([event('storm', 0, 0, {radiusDeg: 25})], 2)
  const arcs = ctx.calls.filter(([n]) => n === 'arc').length
  const fills = ctx.calls.filter(([n]) => n === 'fill').length
  expect(arcs).toBeGreaterThan(40)
  expect(fills).toBeLessThan(arcs / 3)
})
