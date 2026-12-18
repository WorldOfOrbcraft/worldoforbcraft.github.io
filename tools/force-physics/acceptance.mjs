// Check physical and playback invariants. Timings and the amount of visible open-ocean
// shading depend on the renderer. The exact same field and view must still be repeatable.
export function checkResults({mode, gpuInfo, fixture, app}) {
  const failures = []
  function check(ok, message) { if (!ok) failures.push(message) }
  function usable(data, label) {
    if (!data) return false
    if (data.error) { failures.push(label + ' ' + data.error); return false }
    check(!data.log.errors.length, label + ' page errors ' + data.log.errors.join(', '))
    check(!data.log.external.length, label + ' requested remote assets')
    return true
  }
  const gl = mode !== 'canvas'
  check(gl === (gpuInfo !== 'no webgl2'), 'Incorrect renderer ' + gpuInfo)
  if (mode === 'gpu') check(!/swiftshader|llvmpipe/i.test(gpuInfo), 'Hardware path unavailable')
  if (mode === 'swift') check(/swiftshader/i.test(gpuInfo), 'Software GL path unavailable')
  if (usable(fixture, 'fixture')) {
    check(fixture.info.canvas && gl === fixture.info.webgl, 'Missing renderer')
    if (gl) check(fixture.glError === 0, 'WebGL error ' + fixture.glError)
    // Known bed, known water level, unlit: references are natural imagery (open sea, dry ground), not the flood palette.
    // Δ(blue−red) is kept in the report as a diagnostic only; at an icy coast it is inconclusive.
    for (const b of gl ? ['G','C'] : ['C']) {
      const t = fixture.info.thermal[b]
      check(t.cool[2] > t.base[2] && t.base[2] > t.warm[2], b + ' missing signed 3 K anomaly')
      for (const key of ['cool','warm']) {
        check(t[key].every((channel, i) => channel === t[key + 'Half'][i]), b + ' ignored the material heat scale')
      }
      const bank = fixture.info.bank[b]
      for (const site of ['sahara', 'ice']) {
        const {banks} = bank[site]
        check(banks[11].contrast > .02, `${b} ${site} land/sea references indistinguishable`)
        check(banks[11].progress > .2, `${b} ${site} did not flood the lower bank toward open water (progress ${banks[11].progress})`)
        for (const h of [12,20]) {
          const {before, after} = banks[h]
          check(before.every((v,i) => v === after[i]), `${b} ${site} flooded a bank at or above the 12 m water level`)
        }
      }
      check(bank.exposure.progress > .2, `${b} failed to expose the newly dry ocean bed toward dry ground (progress ${bank.exposure.progress})`)
    }
    check(fixture.scenarios.length > 0, 'No force applied')
    for (const scenario of fixture.scenarios) {
      const {name, views, warmup} = scenario
      check(Object.values(warmup).every(n => n < 60), name + ' failed to settle before input')
      check(!scenario.refused && !scenario.activeAfterReset, name + ' input or reset failed')
      for (const b of gl ? ['G','C'] : ['C']) {
        const tag = name + ' ' + b
        check(scenario.undo[b].max === 0, tag + ' undo changed the baseline')
        check(scenario.reset[b].max === 0, tag + ' reset changed the baseline')
        check(views['ortho+1.5'][b].stillDiff.max === 0, tag + ' animated without advancing the field')
        const all = Object.values(views).map(v => v[b])
        check(all.every(x => x.unexplained === 0), tag + ' changed pixels outside the measured field')
        if (name.includes('fiji')) {
          check(all.every(x => x.white === 0), tag + ' generated false whitecaps')
        } else {
          check(all.some(x => x.changed > 0), tag + ' no response')
        }
        // Same-place, same-light ablation of the shoreline flag (harness.ts shoreControl). Every adjudicable wet/dry cell in
        // every scenario, view and backend must move toward its neighbouring sea (flooded) or land (exposed); with and without
        // the site's water mask. Cells under breaking foam, at the glint point, or without references are reported, not judged.
        const judged = all.flatMap(x => [x.shore, x.shoreWithMask]).filter(Boolean)
        const wrong = judged.reduce((n, x) => n + x.wrong, 0), agree = judged.reduce((n, x) => n + x.agree, 0)
        check(!wrong, `${tag} reversed shoreline in ${wrong} adjudicable cells (${agree} agree)`)
        if (scenario.shore?.count) check(!judged.length || agree >= wrong, tag + ' shoreline response mostly opposite')
        if (name === 'tsunami-bengal') {
          check(all.some(x => x.shore?.agree > 0), tag + ' no measurable flooding')
          const masked = all.find(x => x.shoreWithMask)?.shoreWithMask
          check(!fixture.info.mask || masked?.agree > 0, tag + ' no measurable flooding with the water mask')
        }
      }
      if (gl && /^(storm|volcano|impact)/.test(name)) {
        const same = views['ortho+1.5'].cross
        check(same.iou > 0.5, name + ' responses disagree on more than half their footprint')
      }
    }
  }
  if (usable(app, 'app')) {
    check(app.idleBefore.diff.max === 0, 'Idle app changed pixels')
    check(app.undo.enabled && app.undo.vsBase.max === 0, 'Undo did not restore the map')
    check(app.reset.vsBase.max === 0, 'Reset did not restore the map')
    check(app.storm.vsBase.pixels > 0, 'Storm did not displace clouds')
  }
  return failures
}
