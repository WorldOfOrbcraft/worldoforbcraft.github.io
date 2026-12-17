# 地表贴图素材（assets/surface）

高精地球交互 demo 用的真实卫星昼图、夜间灯光和云层。全部来自 NASA 公开数据，只做缩放、分块和 JPEG 重编码，没有使用任何生成式图像，也没有加入 NASA 之外的数据。

## 内容

| 文件 | 尺寸 | 说明 |
| --- | --- | --- |
| `day-1024.jpg` `day-4096.jpg` `day-8192.jpg` | 1024×512、4096×2048、8192×4096 | 昼图三档，均由 21600×10800 原图直接缩放，不逐级缩 |
| `tiles/{col}-{row}.jpg` | 32×16 块，每块 512×512 | 昼图 16384×8192 独立分块。`col` 从西向东、`row` 从北向南，均从 0 起，左上为 `0-0` |
| `night.jpg` | 4096×2048 RGB | Black Marble 2016 夜间灯光 |
| `clouds.jpg` | 2048×1024 单通道 | 白为云、黑为晴空，可直接当 alpha 或 mask |
| `manifest.json` | | `width/height/columns/rows/tileSize/source/sourceUrl` 加各层来源、哈希、许可和处理参数 |
| `SHA256SUMS` | | 全部 518 个文件的 SHA-256 |

合计 39.4 MB，最大单文件 `day-8192.jpg` 9.4 MB。分块共 25.1 MB，单块 5–140 KB（平均 49 KB）。

### 网格约定

所有图层都是标准等经纬（plate carrée，EPSG:4326），北朝上，经度 -180…180 由西到东，像素边缘对齐范围边界：

- 像素 `x` 的左边缘经度为 `-180 + 360·x/width`，像素 `y` 的上边缘纬度为 `90 − 180·y/height`。
- 分块 `{col}-{row}` 覆盖经度 `-180 + 360·col/32` 起 11.25° 宽，纬度 `90 − 180·row/16` 起 11.25° 高。
- 16384 档正好是 8192 档的 2 倍，所以 8192 档在分块网格上相当于每 2×2 块合成一块。

## 来源与许可

| 图层 | 数据 | 来源页 | 数据日期 |
| --- | --- | --- | --- |
| 昼图 | Blue Marble: Next Generation with Topography and Bathymetry，`world.topo.bathy.200407.3x21600x10800.jpg`（500 m，含地形与海底地形晕渲） | <https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography-bathymetry/> | 2004 年 7 月 MODIS 月合成 |
| 夜图 | Earth at Night (Black Marble) 2016 Color Maps，`BlackMarble_2016_3km.jpg`（13500×6750） | <https://visibleearth.nasa.gov/images/144898/earth-at-night-black-marble-2016-color-maps> | 2016 年合成，Suomi NPP VIIRS |
| 云层 | Blue Marble 2002 全球云合成，`cloud_combined_2048.jpg` | <https://science.nasa.gov/earth/earth-observatory/the-blue-marble-true-color-global-imagery-at-1km-resolution/> | 2001 年，两天可见光加一天极区热红外，按 NASA 页面所述 |

原始下载地址、字节数和 SHA-256 固定在 `tools/surface/sources.json`，`fetch.py` 会按这些值校验，不一致即报错。

**许可。** NASA 页面《Images and Media》写明：NASA 内容（含三维渲染用的贴图）在美国一般不受版权保护，教育和信息用途可使用，需注明 NASA 为来源，且不得暗示 NASA 为商品或服务背书；NASA 标识（Insignia、Logotype）不属于公有领域。本批素材不含任何 NASA 标识。条款页快照保存在 `.local/surface/src/pages/nasa-media-usage-guidelines.html`（2026-12-17 取得），条款链接见 <https://www.nasa.gov/nasa-brand-center/images-and-media/>。该条款对商业用途另有限制，上线前请由站点负责人最终确认。

**署名（建议原文）。**

> Day map: Blue Marble: Next Generation with Topography and Bathymetry (July 2004), produced by Reto Stöckli, NASA Earth Observatory / NASA Goddard Space Flight Center, from Terra/MODIS data. Night lights: NASA Earth Observatory image by Joshua Stevens (SSAI), using Black Marble data from Miguel Román (NASA/GSFC), Suomi NPP VIIRS, 2016. Clouds: NASA Goddard Space Flight Center, image by Reto Stöckli and Robert Simmon, MODIS Atmosphere and Land Groups. Imagery courtesy of NASA; use does not imply NASA endorsement.

署名人名取自上述 NASA 页面与 NASA SVS 条目 <https://science.nasa.gov/svs/black-marble-2016/> 的署名栏。

## 使用上必须知道的限制

- **三个图层不是同一天。** 昼图是 2004 年 7 月合成，夜图是 2016 年合成，云图是 2001 年的合成。云层只是示意用的真实云样，不是当前天气，也不要标成某个具体日期的卫星云图。页面和 demo 文案应照此写。
- 昼图是 7 月北半球夏季状态，格陵兰、南极和北极海冰按当时合成。昼图自带地形晕渲，是光照已烘焙进去的颜色，不是反照率，叠加动态太阳光照时晕渲会重复一次。
- 夜图里南极、格陵兰和高纬陆地有一层微弱的背景亮度（NASA 合成中保留的背景光），不是人造灯光，做"人类活动"类展示时要用阈值处理。
- 云图用的是 NASA 的 2048×1024 版本（约 20 km/像素），按要求原样交付，没有放大。NASA Visible Earth 据其页面另有同款 8192×4096 TIFF（约 23 MB），本次没能定位到它的下载地址，未取得；需要时可补。两极带来自热红外，纹理较平。没有生成或补画任何细节。
- 分块用 16384 宽而不是原图 21600 宽，原因是 21600 不是 512 的整数倍，边缘块会残缺。16384 是对原图的 0.76 倍 Lanczos 缩放，分块细节略低于原图的 500 m。需要原生精度时可另行出一版，但要处理 43×22 块和残缺边块。
- 夜图、云图用的是 JPEG 8 位，没有 HDR 数据。

## 复现

```text
python tools/surface/fetch.py     # 下载并校验 .local/surface/src，只读 GeoTIFF 头部
python tools/surface/build.py     # 重建 assets/surface（约 10 秒）
python tools/surface/verify.py    # 全部校验，失败则退出码为 1
```

只依赖 Python 3 和 Pillow（本次用 Pillow 12.0，JPEG 编码为其自带 libjpeg-turbo）和 NumPy（仅 verify）。不同 Pillow/libjpeg 构建的字节可能略有差别，所以 `SHA256SUMS` 绑定的是当前产物，源文件的哈希才是复现依据。`.local/surface/src` 约 38 MB，是下载缓存和页面快照，不需入库。

JPEG 参数：昼图和分块用 q95 / q93、4:4:4 采样，夜图 q92，云图 q95 单通道。

## 校验结果（2026-12-17，`verify.py` 全部通过）

**分辨率与分块**：五个文件尺寸正确；512 块无缺无多，每块 512×512，32×16 恰好覆盖 16384×8192。

**压缩质量**（对原图直接缩放结果的 PSNR）：day-1024 41.0 dB，day-4096 43.0 dB，day-8192 44.9 dB，分块拼回 45.7 dB（最差单块 39.8 dB），night 44.7 dB，clouds 对 NASA 原图 47.4 dB。分块拼接处目视无接缝。

**经线对齐**：
- 昼图、夜图对应的 NASA GeoTIFF 头部（只取前 256 KiB）读出：左上角 (-180°, 90°)，像素 1/60° 与 0.026667°，范围 360°×180°，PixelIsArea，WGS 84。JPEG 与 GeoTIFF 为 NASA 同一份产品的两种格式，尺寸一致，本次未逐像素比对两者。
- 8192 昼图上量出的地标：好望角南端 Agulhas 角 34.78°S（实际 34.83°S）、佛得角半岛 -17.47°（实际 -17.53°）、哈丰角 51.39°E（实际 51.41°E）、几内亚湾本初子午线海岸 5.56°N（实际约 5.6°N），误差都在 0.1° 内。
- ±180° 两侧可以无缝回绕。
- 昼图与夜图、昼图与 NASA 2002 无云版的边缘互相关在 (0,0) 像素处取最大；`clouds.jpg` 与 NASA 2002 带云合成图里云的增量同样在 (0,0) 处取最大。云图没有自带地理参考，对齐依据只有这一项间接对照。

**已有素材**：`.local/elevation`（ETOPO 2022 的一块瓦片）和 `.local/geography` 属于其他写者，未改动，也未使用；它们与本素材无依赖关系。

## 没有做的事

没有放入 NASA 以外的素材，没有调用任何生成式图像工具，没有网页或主库代码，没有提交、推送或部署。
