# 近景高精影像（fineImage）

地球近景时，按视口向 NASA GIBS 取一小块昼图或夜灯，拼成一张 canvas，叠在本地 16K 昼图和 4K 夜图上。只取当前视口，不取全图。数据都来自 NASA，没有生成或补画任何内容。

## 接口

```ts
import { createFineImage } from './src/fineImage';

const fine = createFineImage();
const r = await fine.load([west, south, east, north], width, height, 'day' | 'night', signal);
// r = { image: HTMLCanvasElement, credit, sourceUrl, metres, date, coverage }
fine.dispose();
```

- `bounds` 单位为度，`east` 可以大于 180（`west` 可以小于 -180），跨日界线时自动回绕。每个方向最多 16°，`width`、`height` 最多 1024，超出抛 `RangeError`。
- 返回的 canvas 是等经纬格心采样：像素 `(i, j)` 的经度为 `west + (i + .5) / width · (east − west)`，纬度为 `north − (j + .5) / height · (north − south)`，北向上。
- 没有数据的像素完全透明（`alpha = 0`），不会填黑或填白。`coverage` 是有数据像素所占比例，0 表示这里 GIBS 没有数据（海洋、极区），此时 canvas 全透明，调用方应当继续用本地图。
- `metres` 是所用瓦片层级的南北向采样间距，不是 canvas 像素大小。可视窗口较大时会取更粗的层级（16° 窗口 1024 像素约为 978 m），所以不要把它当成固定的 30 m 或 500 m。
- `date` 取服务端 `Layer-Time-Actual` 返回的日期，缺失时用名义日期。昼图是年合成，日期是合成的 GIBS 日期，不是"今天"。
- 联网失败、全部请求失败、浏览器离线时 `load` 以 `ImageWindowError`（`code: 'unavailable'`）拒绝，站点应退回本地图。取消（`signal`）时以 `AbortError` 拒绝。`dispose()` 取消所有进行中的请求，之后 `load` 以 `code: 'disposed'` 拒绝。
- 通用逻辑在 `@dajiaohuang/orbcraft/data/image-window`（`createImageWindowLoader`、`planImageWindow`、`resampleImageWindow`），站点文件只含 GIBS 层的常量。

## 数据源（2026-12-17 核对，无需密钥）

| 模式 | GIBS 层 | 矩阵 | 最细层级 | 日期 | 格式 |
| --- | --- | --- | --- | --- | --- |
| `day` | `Landsat_WELD_CorrectedReflectance_TrueColor_Global_Annual`（NASA GWELDYR V031，Landsat WELD 年合成，30 m，真彩色） | `31.25m` | 11，约 30.6 m | `2000-12-01` | JPEG |
| `night` | `VIIRS_Night_Lights`（Black Marble 仅灯光，Suomi NPP VIIRS，经 NASA Earth Observatory） | `500m` | 7，约 489 m | `2016-01-01` | PNG（带 alpha） |

- 瓦片地址：`https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/{层}/default/{日期}/{矩阵}/{级}/{行}/{列}.{jpeg|png}`。
- EPSG:4326 布局（来自 WMTS GetCapabilities 和实测）：原点 180°W/90°N，行向南、列向东，瓦片 512×512，第 0 级每块 288°，每级减半（第 11 级为 0.140625°）。第 0、1 级不能恰好铺满 360°，通用代码只用第 2 级及以上，窗口最多 16° 时实际用到第 6–11 级。
- 层的标题、数据集名和日期来自 `https://gibs.earthdata.nasa.gov/layer-metadata/v1.0/{层}.json`，`sourceUrl` 即该文件。
- 昼图 2000 年是 GIBS 上该层最新的一期（GIBS 声明的时间范围为 1983–85、1988–90、1998–2000 三段）。它**不是当前影像**，也比本地的 2004 年蓝色弹珠更早；价值在于 30 m 的细节。需要更新的影像时，可考虑 GIBS 的 HLS（Landsat/Sentinel-2，31.25 m，逐日但有云、有缺口）或每日 MODIS/VIIRS 真彩（250 m，有云）。它们是逐日的瞬时影像，不是无云合成，本模块没有接入。
- 夜灯层 GIBS 声明只有 2012 和 2016 两期，默认 2016。它是 NASA 色调映射后的显示图层，不是校准过的辐亮度；背景是透明的，亮度只在有灯光处出现。
- GIBS 没有 10 m 级的公开昼图。未接入第三方源（例如 Sentinel-2 无云马赛克），因为本任务要求优先 NASA，且那些源的许可需要单独确认。

## 缺片与无数据

GIBS 对没有数据的瓦片仍返回 200：

- 昼图：全黑的 512×512 JPEG（4723 字节，海洋，实测 0°N 30°W 的 6–11 级）或全白的同尺寸 JPEG（如格陵兰内陆）。JPEG 没有 alpha，每个像素的三个通道均 ≤ 2 才判为暗色缺测。白色只在整块都是纯白时视为缺测，混合瓦片保留积雪和高光。代价是真实场景中极少数近乎纯黑的像素也会变透明（浏览器实测 8192 个像素里 1 个）。格陵兰的纯白无法区分是无数据还是饱和的积雪，它均匀无细节，按无数据处理。
- 夜灯：透明 PNG（约 1.1 KB）。
- HTTP 400/404 同样按"这里没有瓦片"处理。
- 5xx、网络错误、超时算失败：该瓦片区域透明，下次请求会重试；全部失败时整个 `load` 拒绝。

## 访问节制

- 每次窗口 ≤ 25 块瓦片（超出时先取更粗的层级，仍超出则拒绝）。16°、1024² 的窗口实测昼夜各 20 块。
- 同时 ≤ 4 个请求；每块 15 秒超时；每个层每滚动 60 秒最多 100 次网络请求，超出时 `load` 在发出任何请求之前拒绝（`code: 'budget'`）。
- 已解码瓦片在内存里按 LRU 缓存（每层 48 MiB），相同窗口再次取用不发请求；同一瓦片多个窗口同时需要时共用一个请求。GIBS 对瓦片返回 `Cache-Control: no-store`，浏览器自己不会缓存，所以内存缓存是唯一的复用。
- 请求使用 `mode: cors`、`credentials: omit`，不带自定义头。
- 调用方应在视图稳定后再调用，并在视图再动时 `abort()` 上一次的 `signal`；站点文件不做防抖，也不会自行预取。

## 许可与署名

GIBS 文档推荐的致谢语（原文）："We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS)."，来自 <https://nasa-gibs.github.io/gibs-api-docs/>。该文档称 GIBS 是公开的标准 Web 服务，并说 NASA 倡导完整开放的数据共享；其中没有找到关于 API 密钥、请求频率限制或 CORS 的说明（`earthdata.nasa.gov` 的对应页面对抓取返回 403，未能读取）。实测瓦片和 GetCapabilities 都返回 `Access-Control-Allow-Origin: *`，无需密钥。商业使用前请由站点负责人对照 NASA 的《Images and Media》条款再确认一次，同 `docs/surface.md`。

`credit` 字段已包含致谢语、层名、年合成日期，以及"Imagery courtesy of NASA; use does not imply NASA endorsement."。夜灯的 `credit` 还注明"色调映射显示图层，不是校准辐亮度"。

## 验证

```text
rtk bun test tests/fine-image.test.ts                      # 离线，约 3 秒
FINE_IMAGE_NETWORK=1 rtk bun test tests/fine-image.test.ts   # 另外访问 GIBS 4 次，核对头部和层元数据
```

测试覆盖：瓦片地址、层/日期/矩阵、东经大于 180 的格心配准、极区行列范围、缺片/黑白填充透明、离线与 5xx、取消、dispose、缓存复用、请求数和并发上限、无凭据请求。

配准检查（固定值）：

- 巴黎（2.35°E, 48.85°N）在第 11 级落在行 292、列 1296，测试里写死，2026-12-17 取到后目视确认是巴黎。
- 瓦片像素中心对窗口像素中心：窗口对齐到源像素格时，输出像素必须逐个等于该像素的全局列号、行号（含跨 180° 的列回绕），差一个像素就失败。

真实浏览器（Chromium，页面来源为本机 127.0.0.1，与 GIBS 跨域，2026-12-17），记录在 `.local/fine-image/browser-run-2026-12-17.json`，脚本在 `.local/fine-image/browser-check.js`：

- 跨域 fetch（cors，无凭据）成功，`Layer-Time-Actual` 可读。
- 对齐窗口与直接解码的同一块 JPEG 比较：8192 个像素中只有 1 个通道值不同（差 2，是近黑像素被判为无数据）；平移一个源像素后 7618/8128 个像素不同，说明检查对一个像素的偏移敏感。
- 迈阿密大西洋海岸线（约 80.12°W）：7 条固定纬线中 5 条的最强亮度边缘在 −80.119…−80.121，其余被 Haulover 水道和建筑干扰。这只是约 0.3 km 的合理性检查，不是大地测量。
- 0°N 30°W 的海洋昼图、格陵兰昼图覆盖率为 0；斐济跨日界线窗口两侧都有数据（覆盖率 0.998）；16°、1024² 窗口各 20 个请求，重复调用 0 个请求。

## 已知限制

- 昼图是 2000 年的年合成，色调与本地 2004 年昼图不同；叠加时在接缝处会看到差别。海洋和无数据区透明，由本地图填充。
- 昼图 30 m 只在窗口足够小时取到（1024 像素时约 ≤ 0.28°）。16° 窗口只有约 978 m，不会比本地 16K 昼图（赤道约 2.4 km）细太多。
- 夜灯 500 m 是 GIBS 的最高级，窗口大时同样更粗。
- 未测：移动网络、GIBS 限流时的行为（文档未给出限流规则，也没有触发过）、长时间多次访问后的行为。
