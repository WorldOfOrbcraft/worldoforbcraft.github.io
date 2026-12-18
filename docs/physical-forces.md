# Forces shown through physical fields

Hold `Q` or open the force panel to apply impacts, rifts, waves, storms, volcanoes and quakes. Each gesture changes the
fields of Orbcraft's planet forces (`createAdvectedForces`, `@dajiaohuang/orbcraft/simulation/forces`). Nothing is
drawn over the planet. The site has no meteor flight, flash, ring, vortex decal, lightning decal or gesture trail, in
WebGL or in the Canvas compatibility renderer. The renderers read the fields as numbers and change only the
quantities listed below.

| Field | Unit | What the renderer changes |
| --- | --- | --- |
| `heightDelta` | m, added to the ETOPO overview | Ground normal (110 × display exaggeration), flooding and exposure against the sea level, rock and snow albedo by height |
| `wave` with `water` | m of sea-surface displacement; m of water column | The sea surface plane (below): shading normal from the bounded tilt of the free-surface slope, sun glint on the actual slope, breaking foam |
| `waterSpeedMps` and `waterJumpMps` | m/s | The probe reports the local current. Converging flow controls foam. A stationary uplift leaves the surface clear. |
| `windEast`, `windNorth` and `transport` | m/s; radians | Clouds: each pixel reads the archived cloud image at the point its air came from |
| `heat` | signed excess over the reference temperature, in units of `heatScaleK` | Retained ground colour, visible emission from exposed rock and the signed temperature change in the thermal palette |
| `shake` | normalised 0 … 1 | Ground normal, as a displacement of 800 display metres per unit (`SHAKE_M`) with the same 110 × exaggeration |

The 2 × 2 block mean of the 1024 × 512 ETOPO overview gives the 512 × 256 bed. Voids are excluded from the mean
(`reduceForceBed`). The input array is not modified. The supported overview is identified
by the reduced bed fingerprint. Orbcraft's `earthForceWaters` seeds 50 marine components
after averaging. Closed depressions stay dry unless assigned a lake. The Caspian starts
at −29 m, Superior at 183.2 m and Michigan–Huron at 176 m. These are approximate
[model references](credits.md). The level is an initial condition. Opening a sill can
change the volume in a basin, and a lake that drains receives no automatic refill.

The static NASA water coverage is independent. It controls glints and materials at a finer
resolution. A wet-looking pixel cannot add water to the force solver.

## The sea surface

`src/waterPlane.ts` packs the sea surface with Orbcraft's `packWaterPlane` (`@dajiaohuang/orbcraft/gpu`), the same
function the planet discs of the Orbcraft game use. One RGBA texel per force cell holds:

| Channel | Content |
| --- | --- |
| R | absolute free surface in metres, from `packWaterPlane(..., 'level')` |
| G | Estimated breaking-foam coverage 0 … 1 from the inward velocity drop across the cell relative to the local wave speed |
| B, A | east and north slope of the free surface × `WATER_SLOPE_SCALE` (1000), so 1e-6 slopes stay above the half-float subnormal range |

The slope is differenced only between wet cells (`water > WET_DEPTH_M`, currently 1 cm). A coast is not read as a water slope, so the shoreline
has no ring of tilted water and no step in shading. Dry cells pack zero. On land, both renderers compare the absolute level to the local elevation, including any bed change. Water 2 m deep on a bed averaging 10 m covers an 11 m beach and leaves a 12 m bank dry. The plane is repacked only when the wave revision
moves, into one buffer per field identity. Nothing is allocated per frame, and the forces are never written.

Both renderers rebuild the plane with the same bounded cubic B-spline: `ocCubicGrid` (`cubicGridGLSL`) from four
bilinear taps in the shader, and `sampleCubicGrid` on the CPU. The weights are non-negative, so a step does not overshoot
or ring, and the cell steps of the 512 × 256 grid disappear. The slope tilts the normal through Orbcraft's `waterTilt` /
`ocWaterTilt`. The tilt grows with the logarithm of the slope, is continuous, is 0 for a flat sea and stops at 0.45 at a
slope of 0.1. The tilt shades the sea against the light. The sun glint reflects about the normal of the actual slope,
so a long wave does not move the mirror reflection into lines along the coast. The fixed 30 000 × gain that took a 1e-4
slope past a 3:1 normal is gone. Foam is the only albedo change
(about 0.55 linear, Whitlock et al. 1982), and it removes the specular share it covers. A deep-ocean tsunami crest is
usually broad enough to tilt the surface without a white cap. A compact incoming front can show foam.

Orbcraft measures net convergence across a north–south cell width. The spherical calculation
accounts for the narrowing of the north and south faces and the wider longitude stride near
a pole, so a rigid rotation gives no white ring. Dividing the inward drop by `sqrt(g h)`
uses the local gravity and **current** water depth. Coverage rises across 0.367–0.549,
the values for a simple wave of relative height 0.5–0.9 spanning one cell.
A newly raised cone under motionless water and a uniform eastward current both give zero.
Newly flooded ground uses the same calculation. Both renderers receive the same plane.

The WebGL renderer uploads the plane as one RGBA16F texture on the wave unit. It uses no additional texture unit, so
the detail layers keep units 11 … 15 on 16-unit devices. Four bilinear taps replace the earlier five taps (centre and
four neighbours).

`heightDelta` and `shake` share one RG16F ground texture (unit 4), repacked when either revision moves. The relief
slope reads both at the same four taps, so its eight samples became four, and the half-float values are those the two
R16F textures held. The base renderer now takes units 0 … 10 with unit 8 free for the modern water mask (R8 with
mipmaps), and a 16-unit device still links the detail variant. Four simulation textures (ground, wave, wind, heat)
are uploaded and released together.

The same cubic basis reconstructs temperature before the radiance calculation. With solar
lighting off, both backends resolve the fixed fill direction relative to the camera and the
north pole. With solar lighting on, the CPU and GPU project the half vector onto the physical
surface normal, including on flat maps. The Canvas test fixes the raster at 192 × 144 and
checks two grazing directions as well as the unlit fill and a head-on sun. This separates
shading changes from resizing by the interactive pixel budget.

## Layering

In both renderers, the ground retains its measured texture. Excavation and heat reduce reflected light using
Orbcraft's `rockAlbedoFactor`. The two display weights, 0.27 and 0.39, leave at least 34% of the encoded colour.
An exposed hot surface emits according to the shared blackbody approximation. Water coverage suppresses the
rock response. The lunar shadow reduces direct sunlight on the surface and clouds. Night lights and thermal
emission keep their intensity under the shadow. Clouds cover the underlying layers, including incandescent rock.

The temperature palette adds `heat × heatScaleK` in kelvins to an illustrative baseline derived from latitude,
elevation and sunlight. A change of one kelvin shifts the palette by one degree Celsius. The test fixture checks
both signs of a 3 K change and repeats the same change with the material scale halved. The probe reads the
original signed grid value even when the palette saturates or the anomaly is too small to see.

## Clouds and the wind

The transport stores, for every force cell, the back-traced angular displacement of the air in radians east and north.
A west wind makes `east` negative. `earth.ts` packs the wind and this displacement into one RGBA16F texture: wind in
`xy` and displacement in `zw`. It uploads the texture again when the wind revision or `transport.revision` moves. In the
shader, `ocAdvectedRay(n, east, north, back)` (`surfaceResponseGLSL` in `@dajiaohuang/orbcraft/gpu`) turns each surface
normal to the source of its air, and the cloud image is sampled there. The cloud shadow is offset from that point
towards the sun. A field without transport, such as a plain `createPlanetForces`, uploads zero displacement, and the
clouds stay where the image puts them. The Canvas renderer reads the same transport (`src/canvasCloud.ts`).

## Background integration

`src/main.ts` drives the [editable history](disturbance-history.md) over Orbcraft's `createForceChannel`.
One request can be outstanding. Changed arrays arrive in transferable buffers while the camera and HUD remain
interactive. Rendering and point readouts use the same complete frame. The active globe can move between
simulation updates. Each simulation step receives at most 0.1 s of animation time.

After building, run `rtk proxy node tools/verify-force-channel.mjs` to check the shipped module worker against
the in-page solver, then time a 3.2-second pan during an impact with each backend. `--parity` runs only the
field comparison. The comparison skips any intermediate view still replaying earlier steps and requires both
histories to have caught up by the end.

## Stillness, undo and reset

No shading term reads the animation clock. A field that has stopped evolving gives the same frame at any `view.time`.
The view and its [history](disturbance-history.md) step the same solver while `changing` holds, including the
decay of cloud displacement. Motion with a remaining coastal signal below 1 cm can rest in memory until another
gesture arrives. The physical `active` flag may still be true.
Undo returns to the start of the most recent stroke using a checkpoint or the original step log. Clear resets the
fields and transport. A refused deep undo leaves the current state intact and shows a message.

## Reading a point

Release Q or exit force mode and select the surface. The probe reports the simulated changes
in the containing cell at its angular resolution, including water-level departure, flood depth,
current speed, wind speed, temperature change and ground speed. A dry cell never borrows its neighbour's water.
A saturated ground-speed sample is a lower bound. The regular elevation and connectivity readouts
still use the original data. The field can distinguish a small wave that makes no visible whitecap.
Values that round to zero have no label.

## Limits

- The forces remain an illustrative simulation. The exaggerations (110 ×, the bounded water tilt, `SHAKE_M`) are display
  choices. The thermal palette shows modelled heat.
- The foam estimate depends on resolution. It can miss a front spread across several cells or
  pick up a shallow converging sheet. The force grid cannot resolve individual waves breaking on a beach.
- The force grid is 512 × 256 cells, about 78 km per cell at the equator. Forces do not change the near-shore detail or the
  finer DEMs and imagery.
- The Canvas renderer shows the height change, the sea surface (same packed plane, same cubic reconstruction and tilt),
  breaking foam, ground motion and heat emission through the same formulas on the CPU.

## Acceptance

Run these commands from the site checkout with the neighbouring Orbcraft sources and Playwright installed.

```sh
rtk bun run build
rtk proxy node tools/verify-force-physics.mjs
```

Use `--fixture` for source-level tests alone or `--app` for the built app. The fixture bundles in memory
and intercepts local resource requests. The comparison canvas requests frequent readback from its first frame.
This avoids changing the antialiasing of the map edge during the run. The app uses the browser default. Select hardware ANGLE D3D11 (`--gpu`), software WebGL (`--swift`)
or the 2D fallback (`--canvas`). Reports and PNGs go under `.local/verify-force-physics/runs/`.

Compare the three projections and three orthographic scales on ETOPO, including a wave crossing the date
line. The checks hold the physics still while changing the animation time, isolate shoreline changes by
holding every other field fixed, and compare each undo and reset with the initial pixels. A controlled
11, 12 and 20 m bank and a newly exposed ocean bed test the two directions separately.
See the [shoreline controls and exclusions](shore-verification.md). The colour of real
shore pixels may change in either direction. At an icy coast a low-resolution source photograph can be
bluer than the flooded ground.
