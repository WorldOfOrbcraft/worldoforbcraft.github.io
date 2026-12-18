# Earth data credits and publication notes

Checked 18 December 2026. The following assets are derived, historical visualizations; they are not live satellite imagery or navigation data. All paths are relative to the site repository root. 中文：这些资料为历史合成与衍生展示，不是实时影像，不能用于导航。

## Surface imagery / 地表影像

* `assets/surface/day-{1024,4096,8192}.jpg` and `assets/surface/tiles/{col}-{row}.jpg`: NASA Earth Observatory's [Blue Marble: Next Generation, topography and bathymetry](https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography-bathymetry/), July 2004 Terra/MODIS composite, produced by Reto Stöckli, NASA Earth Observatory / Goddard Space Flight Center. Local images are resampled and JPEG-encoded; relief shading is already baked into the colour.
* [Static water coverage](../assets/surface/water-source.json) comes from NASA Earth Observatory / Goddard Space Flight Center's Blue Marble Next Generation MODIS land-product mask ([manual §1.5](https://web.archive.org/web/20211123051000id_/https://neo.gsfc.nasa.gov/archive/bluemarble/bmng/readme.pdf#page=3)). Four resampled levels store water fraction, with 255 for water. This layer drives reflectance. The mask predates some shoreline changes. For display, Orbcraft applies a reversible correction for false water near the South Pole and narrow gaps across the polar date line. The correction uses the NASA ocean mask and [NOAA ETOPO 2022](https://doi.org/10.25921/fd45-gt74). It only applies to matching source checksums. The archived bytes, inland waters and simulation terrain stay unchanged. The source record includes credit, usage terms, archive links and checksums.
* `assets/surface/night.jpg`: [NASA Earth at Night / Black Marble 2016](https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/), Suomi NPP VIIRS annual composite. Credit: NASA Earth Observatory image by Joshua Stevens, using Black Marble data from Miguel Román, NASA/GSFC. It is not a current view of night lights.
* `assets/surface/clouds.jpg`: [NASA Blue Marble 2002](https://science.nasa.gov/earth/earth-observatory/the-blue-marble-true-color-global-imagery-at-1km-resolution/) cloud composite, based on 2001 imagery. Credit: NASA GSFC, Reto Stöckli and Robert Simmon, with MODIS Atmosphere and Land Groups. It is not current weather; geographic alignment is an indirect image comparison, not source georeferencing.

[NASA media guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/) allow factual educational/informational use of generally non-copyrighted US government imagery, including texture maps, with NASA acknowledged. Do not imply NASA endorsement; NASA identifiers have separate restrictions, and third-party copyrighted content is not automatically cleared. Review the separate commercial and promotional rules if the site becomes promotional. 中文：署名 NASA，不得暗示其背书；NASA 标志和第三方内容另有规定。

The three downloaded source JPEGs were checked against `tools/surface/sources.json`: day `d225f1f35a6448a4d1d8f6de6e48f3433e470085b70a35800e64f384f269a7b0`, night `230aac448ae68c358be433dd518888cccb3a85ccf66f7b44326441c324ad6725`, clouds `daddaad84d7a33bbbc86cdda3f591099f57cee8607b7bcf3b67eb7e4f7a1c793`. All 518 entries in `assets/surface/SHA256SUMS` matched; 512 of 512 named tiles exist. Full processing and limitations: [surface.md](surface.md).

## Geography / 地理矢量

`assets/geography/{cities.json,countries.geojson,coasts.geojson,rivers.geojson,lakes.geojson}` derive from [Natural Earth 1:10m cultural](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/) and [physical](https://www.naturalearthdata.com/downloads/10m-physical-vectors/) vectors. Credit: Natural Earth. Its [terms](https://www.naturalearthdata.com/about/terms-of-use/) place its raster and vector data in the public domain. The local source archives and their SHA-256 values match [geography.md](geography.md); populated places is documented by Natural Earth as version 5.1.2. The other layers' exact version labels were not independently confirmed in this check.

The cities are sourced points and estimated populations, with Chinese names where supplied; the geometries are simplified for display. Natural Earth's default boundaries reflect de facto control, and this land-boundary layer does not show every disputed boundary. The map is not a position on sovereignty. 中文：边界采用数据源默认事实控制表达，并非政治立场；争议线不完整。

Output SHA-256:

```text
cities.json       940a2e964ee6962de92f9c910fab92582061d29108b073d7ef481561b3e4532d
countries.geojson 51871431517927f51a81012bbd4103fccaca1ff55e94535d1e5276759d80e47e
coasts.geojson    bb3965e6bdd94d088aa3f127bf83f485c471cec26d53b395bee4015a276d1bcf
rivers.geojson    ac3b5c91408b13c342e85e10a6591b9414b36ade87e975972b3e7f5af3d9ffc8
lakes.geojson     6ad0d709f1a409a836858b6b25091b20626b29a778a73cd9a3f4f2e81e369d53
```

## Elevation / 地形

`assets/elevation/overview.i16` and local comparison grids derive from NOAA NCEI's [ETOPO 2022 v1 global relief model](https://doi.org/10.25921/fd45-gt74), 60-arcsecond ice-surface source. Cite NOAA National Centers for Environmental Information (2022), *ETOPO 2022 15 Arc-Second Global Relief Model*, accessed 2026-12-17. NOAA's [metadata](https://www.ncei.noaa.gov/access/metadata/landing-page/bin/iso?id=gov.noaa.ngdc.mgg.dem%3Aetopo_2022%3Bview%3Diso) states CC0-1.0. See also [MacFerrin et al. 2025](https://doi.org/10.5194/essd-17-1835-2025). The local source TIFF matches SHA-256 `9d27d4b8ea8e76977e2988bca667d7c8fa68b927355feffcddd6b4875a7fd08e`; output overview SHA-256 is `bc21d3ba39b9bc04dfd41988637b839d11d373aa922f55d3a08f904efabe3677`.

The [interactive surface](physical-forces.md) starts with connected marine basins and selected lake levels. The initial Caspian level rounds [Kazhydromet’s January–March 2024 observations](https://www.kazhydromet.kz/en/post/2603). The Great Lakes levels use [NOAA’s IGLD 1985 low-water datums](https://www.co-ops.nos.noaa.gov/publications/Establishment_of_International_Great_Lakes_Datum_1985.pdf#page=45). These values are approximate on EGM2008 terrain. There is no precision vertical datum conversion.

Only the 1024 × 512 preview is published from this intermediate build. The 288 resampled tiles are local comparison fixtures. The deployed [hydro pack](hydro.md) contains the independent full 60″ height grid and the minimum ocean access levels as compressed differences. Its [checksums](../assets/hydro/SHA256SUMS) cover stored files. The height preview and lighting file are checked by SHA-256 in the browser.

## Further source records

The [bilingual data page](../credits.html) includes source credits and limits for the astronomy, GSHHG, optional remote layers, historical grids and vector reconstructions. The Earth time controls change the illumination independently of the archived image dates.

- [Regional imagery](fine-image.md), [elevation](fine-elevation.md), [GSHHG coasts](fine-coasts.md) and [scheduling](detail-controller.md).
- [Sun and Moon directions](lighting.md) and [ephemeris data](../assets/lighting/earth.bin).
- [PALEOMAP and PaleoMIST](../packs/paleo/epochs/README.md), [Messinian geometry](../packs/paleo/messinian/README.md), [Paratethys extents](../packs/paleo/paratethys/README.md).
- [Two-basin experiment on the modern seabed](../packs/paleo/mediterranean/manifest.json) with separate west and east water levels.
- [Agassiz](../packs/paleo/agassiz/README.md), [Bonneville](../packs/paleo/bonneville/README.md), [Mega-Chad](../packs/paleo/megachad/README.md) and [Aral Sea](../packs/paleo/aral/README.md) use different source methods. The optional [modern locator](../packs/paleo/reference/README.md) carries no elevation measurements.
- [East Juyan Lake](../packs/paleo/juye/README.md) preserves class boundaries on the source grid, including unobserved areas and 14 sub-threshold water pixels in 1992. Source: EC JRC/Google. [Global Surface Water 1.4](https://global-surface-water.appspot.com/download), © European Union 1995–2021, CC BY 4.0. [Pekel et al. 2016](https://doi.org/10.1038/nature20584).
- [Continental shelves](../packs/paleo/shelves/README.md) preserve the original categorical grid and mark longitude columns outside source coverage.
- [Software notices](../app/NOTICES.txt) generated from the browser and worker bundles.
