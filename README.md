# Earth · Orbcraft

[Open Earth](https://worldoforbcraft.github.io/) · [打开地球](https://worldoforbcraft.github.io/#lang=zh) · [Data and credits / 资料与署名](https://worldoforbcraft.github.io/credits.html)

Turn the globe, change the light, inspect the seafloor and compare ancient coastlines. The page opens without a login. The default view requests files only from this site. The optional close-up setting sends requests for the visible region to NASA, NOAA and OpenTopography.

拖动转动，滚轮或双指缩放。点地面读高程和通海水位，按 `/` 搜地点或输入纬度、经度。按住 `Q` 施力，轻点撞击地表，慢拖撕裂地表，快甩掀浪，画圈搅动大气。也可以点「施力」选择工具。右键和双指始终控制相机。施力改变地形、水柱、热量与风，云图随风输运。全球视角下会加速过程、放大坡度以便观察，不能用于灾害预测。`Esc` 退出施力，点选落点或波前，探针将实测高程与模拟网格中的水位、风速、温差等分开显示。图层面板可切换投影、调整海平面或启用联网细节。

## Try a comparison

| View | What to try |
| --- | --- |
| [Dead Sea / 死海](https://worldoforbcraft.github.io/#lat=31.5&lon=35.48&z=7&pin=31.5,35.48&mode=relief) | Compare the relief at a point with the height of its lowest passage to the ocean on the grid. |
| [Ice sheets / 冰期](https://worldoforbcraft.github.io/#atlas=paleomist) | Move through the last 80,000 years and examine changes at the edge of grounded ice. |
| [Continental drift / 大陆漂移](https://worldoforbcraft.github.io/#atlas=scotese) | Pick one of 109 PALEOMAP snapshots and inspect its source age. |
| [Messinian / 地中海退缩](https://worldoforbcraft.github.io/#atlas=messinian) | Compare five model stages, then run a separate [drawdown experiment](https://worldoforbcraft.github.io/#atlas=mediterranean) on the modern seabed. |
| [Paratethys / 副特提斯巨湖](https://worldoforbcraft.github.io/#atlas=paratethys) | Compare two georeferenced water extents and download their geometry with attribution. |
| [Lake Agassiz / 阿加西冰湖](https://worldoforbcraft.github.io/#atlas=agassiz) | Follow 13 stages of ice retreat and the merging of Agassiz and Ojibway. |
| [Bonneville / 博纳维尔湖](https://worldoforbcraft.github.io/#atlas=bonneville) | Compare the high shoreline with the modelled Provo stage and the 2016 Great Salt Lake. Open the [Provo stage](https://worldoforbcraft.github.io/#atlas=bonneville&stage=provo-stage). |
| [Mega-Chad / 巨乍得湖](https://worldoforbcraft.github.io/#atlas=megachad) | Compare a connected northern basin with the southern remnant at three published water levels on modern relief. |
| [Aral Sea / 咸海](https://worldoforbcraft.github.io/#atlas=aral) | Inspect annual permanent water in 2014 against 1989. Look for water returning in 2018. |
| [East Juyan Lake / 东居延海](https://worldoforbcraft.github.io/#lang=zh&atlas=juye&stage=y2002) | Compare seasonal refilling with [1992](https://worldoforbcraft.github.io/#atlas=juye&stage=y1992) and [2019](https://worldoforbcraft.github.io/#atlas=juye&stage=y2019). Gray areas lack observations. |
| [Beringia / 白令陆桥](https://worldoforbcraft.github.io/#atlas=shelves&region=beringia&bp=20000) | Compare the shelf at 20,000 years BP with the modern coastline or explore one of 19 other regions. |

Drag to turn, pinch or scroll to zoom, click to probe. Hold `Q` and tap, drag, flick or circle to experiment with forces. Use `Esc` and tap the affected surface to read the simulated changes separately from measured elevations. Right-drag always moves the camera. Share copies the view, including the selected location and date. Transient effects and permission to fetch external layers stay local. Save a PNG of the Earth or export a layered SVG or a GeoJSON shoreline from Deep time.

## Reading the map

- [Surface](docs/surface.md) and [lighting](docs/lighting.md) use archived imagery and a separate astronomical clock. The temperature palette, force responses and star field are illustrative.
- [Surface dynamics](docs/physical-forces.md) uses a separate 512 × 256 ETOPO bed with marine connectivity and three lake groups. A worker runs the solver and [replays recorded steps](docs/disturbance-history.md) after undo or a late bed. The display reads a [static NASA water mask](assets/surface/water-source.json) for reflections. The [shoreline tests](docs/shore-verification.md) check flooding and exposure over ice and sand.
- [Hydro](docs/hydro.md) provides 60″ relief and ocean thresholds. The overview is coarser. Gates, levees and narrow straits can be missed. [Fine elevation](docs/fine-elevation.md) can reach 1″ on land. That does not improve the global connectivity grid.
- [Fine imagery](docs/fine-image.md) and [shorelines](docs/fine-coasts.md) load for a close view. Point samples show their actual spacing. [Canvas compatibility mode](docs/canvas-earth.md) retains probes with lower visual detail.
- [Ancient grids](packs/paleo/epochs/README.md) preserve model snapshots and ice. The [Messinian record](packs/paleo/messinian/README.md) and [Paratethys record](packs/paleo/paratethys/README.md) include uncertainties. Global frames are reconstructions, and the separate two-basin experiment uses modern ETOPO terrain.

The maps are for exploration. Do not use them for navigation or hazard assessment.

## Run or rebuild

The root is the static site, including the compiled `app/`. Serve the checkout on localhost or HTTPS with no build step. Preserve the exact data bytes. No database, server-side keys or third-party tile proxy is required.

Source builds use Bun and a sibling [Orbcraft](https://github.com/WorldOfOrbcraft/orbcraft) development checkout with the 0.28 interfaces. The library and this project both require their own dependencies. See `tsconfig.json` for the source mappings. From this directory, run:

```sh
rtk bun install --frozen-lockfile
rtk bun run check
rtk bun test tests
rtk bun run build
rtk proxy node tools/check-earth.mjs
```

The interaction test uses Chromium from the sibling development checkout. Add `--canvas` for the compatibility renderer or `--live` for the deployed site. Use `--water` for water levels, zoom and context restoration. `rtk proxy bun tools/stage-water.ts` verifies the local levels against the pack. `--remote` explicitly enables external data requests. To refresh the ancient data, run `rtk proxy node tools/packs/stage-atlas.mjs ../worldoforbcraft.github.io/packs paleo` from the Orbcraft checkout containing the source packs.

See [software notices](app/NOTICES.txt), [data credits](credits.html) and [provenance](docs/credits.md). Each source retains its own terms.
