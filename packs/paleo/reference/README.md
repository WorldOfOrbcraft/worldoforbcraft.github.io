# Modern relief for orientation · 现代地形参照

These images locate the lake histories against [NOAA NCEI ETOPO 2022 v1, Ice Surface](https://doi.org/10.25921/fd45-gt74), 60″, EGM2008, CC0. Orbcraft shades the modern height grid and averages square blocks at the sampling step listed for each region. Only brightness is stored, one unsigned byte per cell after gzip decoding. Row zero is north, column zero is west. [The manifest](manifest.json) records bounds, scale and digests.

灰色山影只用来辨认今天的地形。地壳变形、冰盖、沉积与侵蚀会改变地表。切换底图不改变阶段岸线、湖面高度、面积或导出结果。不要从亮度推断古水深。

Rebuild with `rtk proxy bun tools/paleo/reference.ts` using the verified 60″ hydro pack. The images are independent of the outlines.
