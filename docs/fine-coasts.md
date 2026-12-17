# 近景高精岸线（fineCoasts）

近景时按请求窗口加载 GSHHG 2.3.7 的高（high）和全（full）分辨率海岸线、湖岸线、湖中岛和岛中池塘。数据按块切分，经过 gzip 压缩，每块都能自行校验。现有的 Natural Earth 1:10m 图层（`src/geography.ts`、`assets/geography/`）保持不变，仍是底图。只有当前视图整个落在已就绪的窗口内时，`draw()` 才绘制细节并返回 `true`，否则不画任何内容并返回 `false`，此时由调用方绘制粗图。本模块只画线，不填充陆地。

## 接口

```ts
import { createFineCoasts } from './src/fineCoasts';

const fine = createFineCoasts(onChange);            // 可选第二参数：{ baseUrl, fetch, cacheBytes, concurrency, tolerancePx }
fine.request([west, south, east, north]);           // 度；east 可以大于 180，每个方向最多 16°
const complete = fine.draw(ctx, projection, { coasts: true, lakes: true });
fine.stats();   // { ready, credit, sourceUrl, status, level, bounds, tiles, points, cacheBytes, error? }
fine.dispose();
```

- `request` 同步校验参数：四个有限数、`east > west`、`north > south`、纬度在 ±90 以内、每个方向不超过 16°（`FINE_COAST_LIMITS.degrees`），不满足时抛 `RangeError`。经度先平移到 `west ∈ [-180, 180)`。重复请求同一窗口不会重新加载。新请求会取消旧请求，旧请求的结果不会发布；旧请求仍在下载、新请求用不到的瓦片在下一个任务中止，新请求也要的下载则交给新请求继续。
- 加载完成后调用一次 `onChange()`。失败时同样调用一次，此时 `stats().status === 'error'`，`error` 中有原因，下次请求同一窗口会重试。
- `draw` 先用 `projection.invert` 在画布上取 9×9 个采样点，检查可见部分是否都在已就绪窗口内（天空、地图外的像素跳过）。超出窗口、尚无就绪窗口或已 `dispose` 时返回 `false`，不画任何内容。通过检查后按 `options` 分层描边，各用一次 `stroke()`：湖用 `rgba(143,221,236,.45)`、0.55 宽，海岸用 `rgba(237,250,255,.42)`、0.8 宽，与 `geography.ts` 相同。`ctx` 的状态先 `save` 后 `restore`。两层都关闭时只返回覆盖检查的结果。
- 新窗口加载期间，`draw` 仍可绘制上一个已就绪且覆盖视图的窗口，`stats().ready` 只反映最新请求。
- 线经过 `projection.stream` 绘制，裁剪使用投影自身的设置，包括正射投影的 `clipAngle`、非方位投影的日界线切割和 `clipExtent`。画法与 `geoPath` 一致。
- 路径按投影参数、画布尺寸和就绪窗口缓存（有 `Path2D` 时用 `Path2D`），静止画面不会重复投影。
- `stats().credit` 是署名，`sourceUrl` 是 <https://www.soest.hawaii.edu/pwessel/gshhg/>，页面应显示署名并附该链接。

### 分辨率选择

| 窗口（按最接近赤道的纬度折算经度后的较大边） | 级别 | 瓦片 | 一次最多 |
| --- | --- | --- | --- |
| ≤ 4°，且 full 瓦片 ≤ 12 块 | `f`（full，GSHHG 标称约 0.1 km） | 2°×2° | 12 块 |
| 其余（≤ 16°） | `h`（high，约 0.2 km） | 8°×8° | 9 块 |

窗口只按度数选级，不看像素。调用方应传入略大于可见范围的窗口，否则 `draw` 会返回 `false`。

## 数据与许可

- **数据集**：GSHHG（Global Self-consistent, Hierarchical, High-resolution Geography Database）2.3.7，2017-06-15，作者 Paul Wessel（夏威夷大学）和 Walter H. F. Smith（NOAA）。来源：<https://www.soest.hawaii.edu/pwessel/gshhg/>。NOAA NCEI 镜像 `https://www.ngdc.noaa.gov/mgg/shorelines/data/gshhg/latest/` 在 2026-12-17 对 2.3.7 的 zip 返回 404，因此使用作者站点。
- **引用**：Wessel, P., and W. H. F. Smith (1996), A global, self-consistent, hierarchical, high-resolution shoreline database, *J. Geophys. Res.*, 101(B4), 8741–8743, doi:10.1029/96JB00104。
- **组成**（来自 README.TXT）：海陆岸线来自 WVS（World Vector Shoreline，Soluri and Woodson 1990）；湖、湖中岛、池塘来自 CIA World Data Bank II（Gorny 1977），README 称它“更老、质量更低”；南极冰前线来自 Bohlander and Scambos (2007)（经 Atlas of the Cryosphere / NSIDC MOA）。
- **许可**：存档中的 LICENSE.TXT 写明，自 2.2.2 起 GSHHG 以 GNU LGPL 第 3 版或更新版本发布，并附一段宽松的再分发许可（保留版权和许可声明；未经书面许可不得在广告中使用 GSHHG 的名字；UH 和 NOAA 不作任何担保）。本站瓦片是修改后的版本，按同一许可发布。`assets/coasts/` 包含：
  - `LICENSE.TXT`、`COPYING.LESSERv3`：从存档原样复制；
  - `COPYINGv3`：GPL-3.0 全文，LGPL-3.0 以它为基础，但 bin 存档没有附带，取自 <https://www.gnu.org/licenses/gpl-3.0.txt>，SHA-256 `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986`；
  - `README.txt`：署名、修改说明和对应源码的位置。
- **修改**：把多边形切成各瓦片内的折线。每条线段放进其经纬包围盒触及的每块瓦片，跨瓦片的线段会在两块中各出现一次，同层只描边一次，所以不会叠色。经度归一到 [-180, 180]。去掉了 level 6（南极接地线），南极海岸用 level 5 冰前线（GSHHG README 对不用 GMT 的使用者的建议是二选一）。没有插值、简化或移动任何顶点，坐标就是源文件的整数微度。
- **没有使用的数据**：WDBII 河流和国界（站点已有 Natural Earth）；OSM 岸线（ODbL 有相同方式共享要求，本任务优先 GSHHG，未引入）。
- 不得把这些线当作航海或法律边界使用。

## 再现

```text
mkdir -p .local/coasts/src && cd .local/coasts/src
curl -fLO https://www.soest.hawaii.edu/pwessel/gshhg/gshhg-bin-2.3.7.zip   # 118617033 字节
sha256sum gshhg-bin-2.3.7.zip   # 28600e8f7a08645aab43079326df6504212ec5ccb2b4bcf3b5f4f12ed60e82bc
unzip -o gshhg-bin-2.3.7.zip README.TXT LICENSE.TXT COPYING.LESSERv3 gshhs_f.b gshhs_h.b -d bin
curl -fL -o COPYINGv3 https://www.gnu.org/licenses/gpl-3.0.txt
cd ../../..
rtk proxy bun tools/coasts/build.ts      # 写 assets/coasts（manifest.json、README.txt、许可、h/、f/）
rtk proxy bun tools/coasts/verify.ts     # 哈希、尺寸、可解码，逐段对照源文件
rtk proxy bun tools/coasts/evidence.ts   # 与 Natural Earth 的对照，写 .local/coasts/evidence.json
```

- 构建结果是确定的：同一台机器重复构建，全部瓦片的字节完全相同（2026-12-17，Bun 1.4.4，Windows）。不同 zlib 版本可能产生不同的 gzip 字节，但载荷和载荷 SHA-256 不变，此时 manifest 和 index 中的 gzip 字节数会随之更新。
- 原始存档只放在 `.local/coasts/`（git 忽略）。
- 工具：`tools/coasts/gshhg.ts` 读取 GSHHG 原生二进制（大端），头结构依据 README.TXT；`common.ts` 是编码器；`build.ts`、`verify.ts`、`evidence.ts` 的用途见上。解码器和瓦片规划在 `src/fineCoasts.ts`，工具直接引用这一份。

## 文件格式与自校验

- `manifest.json`：格式名 `orbcraft-coast-tiles` v1，包含来源、许可、修改说明、类别，以及两级各自的瓦片尺寸、模板、`index` 文件的字节数和 SHA-256。
- `{h,f}/index.json`：`"col-row": [gzip 字节, 载荷字节, 载荷 SHA-256, 点数]`。列从 180°W 起向东，行从 90°N 起向南。8° 的行数不能整除 180，最后一行（22）从 86°S 起，夹到南极。
- `{h,f}/{col}-{row}.bin.gz`：一个 gzip 流。载荷为 24 字节头（`OCCT`、版本、级别、列、行、瓦片度数、段数、点数），每段的类别、GSHHG 多边形 id 和点数（varint），然后是所有经度差值，再是所有纬度差值（zigzag LEB128，微度，从瓦片西北角起算）。类别值：1 海岸，2 湖（+16 为河湖），3 湖中岛，4 池塘，5 南极冰前线。
- 浏览器端校验链：manifest → index（字节数和 SHA-256）→ 瓦片（gzip 字节数 → `DecompressionStream` 解压，gzip CRC 也在此校验，上限为载荷字节数 → 载荷字节数和 SHA-256 → 头部的级别、列、行必须与请求一致，结构逐项检查，不能有多余字节）。服务器若已按 `Content-Encoding` 解压，跳过 gzip 字节检查，载荷检查照常进行。任何一项不符都整窗失败，不会画出半张图。
- SHA-256 使用 `crypto.subtle`，需要安全上下文（https 或 localhost）。没有时 `status: 'error'`，由调用方画粗图。

## 尺寸（2026-12-17 构建）

| | 瓦片数 | 字节（含 index） | 最大单文件 | 点数 | 单块最多点数 |
| --- | --- | --- | --- | --- | --- |
| high `h/` | 570 | 8,171,111 | 295,682 | 1,929,381 | 79,218 |
| full `f/` | 4,018 | 27,033,417 | 201,808（瓦片），368,637（index） | 10,603,280 | 84,442 |
| 合计 `assets/coasts/` | 4,594 个文件 | 35,252,201 字节，33.6 MiB（另有许可和 README 约 48 KB） | 368,637 | | |

均在 55 MiB 总量和单文件 5 MiB 的限制内，`verify.ts` 和测试都会检查这两个上限。在 4 KiB 簇的 NTFS 上占用约 44 MiB 磁盘空间，这来自文件系统的簇分配，不计入传输量。点数比源文件略多（h 多 5,276 个，f 多 15,426 个），因为跨瓦片的线段在两块中各存一次。

## 误差与精度

- **编码**：无损。顶点就是源文件的整数微度（1e-6°，约 0.11 m）。`verify.ts` 用源文件逐段核对：h 有 1,770,987 段，f 有 10,399,586 段，每一段至少出现在一块瓦片中；瓦片中没有一段不在源文件中；每一段都落在其所在瓦片内。南极的日界线接缝段经核对为 0，构建时不需要删除。
- **绘制**：在离上一个已绘顶点不足 `tolerancePx`（默认 0.5 设备像素）的位置跳过顶点，每条线的首尾始终保留。逐窗口按投影导数取最大值来估算，偏差不超过约 0.5 设备像素。绘制时投影临时设为 `precision(0)`，即不做自适应大圆重采样，建好 stream 后立即恢复调用方的值。线段相对像素足够短时，直线与大圆的差别在亚像素级。南极长段等长线段在大比例尺下会有轻微的弦线误差。
- **数据本身**（来自 README，未独立测量）：WVS 的标称比例尺为 1:250,000。README 说明，与 Google Earth、GPS 等近期数据比较时可能有错位。湖泊来自 WDBII，“更老、质量更低”，坐标系可能是 WGS72，差别小于数据本身的不确定度。
- **high 相对 full**（`evidence.ts`）：high 的顶点是 full 顶点的子集。用 full 顶点到 high 折线的距离衡量 high 的概括误差，8 个区域的中位数为 19–43 m，p90 为 107–141 m，p99 为 177–353 m。最大值 0.2–5.7 km 来自 high 中删掉的小岛。
- **Natural Earth 10m 相对 GSHHG full**（站点现有粗图的顶点到 full 折线的距离，两者都不是真值）：

| 区域 | full 点 | NE 点 | 中位数 | p90 | 最大 |
| --- | --- | --- | --- | --- | --- |
| 奥斯陆峡湾 | 7,020 | 86 | 278 m | 1,137 m | 16.1 km |
| 香港 | 6,462 | 102 | 188 m | 649 m | 1.6 km |
| 旧金山湾 | 2,654 | 66 | 178 m | 2,398 m | 22.0 km |
| 悉尼 | 2,354 | 21 | 242 m | 701 m | 1.5 km |
| 切萨皮克湾口 | 5,852 | 71 | 353 m | 1,101 m | 1.6 km |
| 斐济维提岛（跨日界线瓦片） | 6,478 | 106 | 549 m | 1,396 m | 3.7 km |
| 日内瓦湖（湖） | 396 | 17 | 195 m | 727 m | 0.75 km |
| 维多利亚湖北岸（湖） | 2,001 | 189 | 236 m | 548 m | 0.86 km |

同一视窗中 full 的顶点数是 NE 的 20–80 倍，full 中位顶点间距为 118–133 m（海岸）和 376–575 m（湖）。NE 的数值包括站点对它做的 0.01° 简化。奥斯陆和旧金山的十几千米最大值是 NE 在峡湾和湾内与 GSHHG 走向不同的个别顶点，不是配准偏移。这些数字只说明两份公开数据之间的差别，不代表绝对精度。

## 性能（Bun 1.4.4，Windows，未在浏览器或真机测量）

| 窗口 | 点数 | 首次加载（磁盘，含校验和解码） | 绘制一次（正射投影，1600×1200 设备像素） |
| --- | --- | --- | --- |
| 奥斯陆峡湾 2°（f，2 块） | 28,238 | 42 ms | 约 8–13 ms |
| 波的尼亚湾 4°（f，6 块） | 166,018 | 约 0.4 s | 约 50–80 ms |
| 波罗的海/挪威 16°（h，9 块，最密的 h 窗口） | 215,950 | 约 0.3 s | 约 120–240 ms |

最密的 3×3 窗口，h 为 215,950 点（4–28°E、50–74°N），f 为 265,790 点（18–24°E、58–64°N）。缓存的路径让静止画面不再付出这份成本，但拖动时每帧都要重新投影。若交互期间帧时间不够，调用方可以在拖动时改用粗图，停稳后再请求细节；也可以调大 `tolerancePx`（为 2 时最密窗口的绘制顶点约少一半）。

## 内存与网络上限

- 已解码瓦片放在 LRU 缓存中，默认 32 MiB，通过 Orbcraft `data/cache` 的 `ByteCache` 管理，按类型化数组的实际字节计。当前就绪窗口的瓦片另外强引用，最多约 12 块，最密时约 2 MB 点数据。`stats().cacheBytes` 给出缓存用量。
- 同时最多 4 个下载，同一瓦片的多个请求共享一个下载。每个文件的读取上限是 index 中登记的字节数，解压输出上限是载荷字节数，解码点数上限为 400 万。manifest 上限 256 KiB，index 上限 2 MiB。
- 取消和过期使用 Orbcraft 根入口的 `LatestRequest`，旧请求的结果不会发布。`dispose()` 中止全部下载并清空缓存，之后 `draw` 返回 `false`，`request` 不再生效。
- 请求使用 `credentials: 'same-origin'`，从页面同源的 `assets/coasts/` 读取，不访问外部网络。

## 复用与边界

- 校验和限长读取由 Orbcraft `data/verified` 处理。并发上限由 `data/concurrency` 的 `Admission` 控制，`raceAbort` 让单个窗口能退出正在共用的请求。缓存的 `abandon: 'defer'` 给替换窗口一次接手机会，仍然无人使用的下载随即中止。
- 地理裁剪交给 d3 投影，没有另写裁剪算法。显示简化只用一个半像素的半径阈值。Orbcraft 的 `mapDisplayDetail` 需要 GeoJSON 坐标数组，每个顶点还要多存一份权重，对每块几万点的瓦片内存代价太高，所以没有采用。

## 测试

```text
rtk bun test tests/fine-coasts.test.ts    # 离线，读取 assets/coasts，约 1 秒
rtk bun run check
```

覆盖范围：编解码无损和截断、尾部多余字节、错块的拒绝；跨日界线和极区的瓦片覆盖；分级阈值；16° 和参数校验；奥斯陆峡湾 full 级的加载、校验和绘制（分层、样式、点数）；视图超出窗口时返回 `false` 且不绘制；`Content-Encoding` 已解压的响应；篡改瓦片载荷（同尺寸、gzip 合法、只改一个差值）和篡改 index 都被拒绝；新请求取消旧下载且只发布一次；替换请求接手共享下载；缓存上限；斐济在正射投影上跨日界线两侧都有线；产出总量和单文件上限。

## 已知限制

- 只在 Bun 中测过，没有在真实浏览器、手机或 GitHub Pages 上验证：缺 `DecompressionStream`、`crypto.subtle` 时的实际表现，以及 Pages 对 `.gz` 返回的 `Content-Type` 和 `Content-Encoding`。代码两种情况都能处理。
- 覆盖检查只取 9×9 个采样点，采样点之间很窄的超出部分可能漏检。
- GSHHG 2.3.7 是 2017 年的数据，更新的填海和人工岸线没有收录（如部分港口和人工岛）。湖泊质量明显低于海岸。
- 窗口大于 16° 时没有细节，调用方继续用粗图。
- 河流、国界和陆地填色不在本模块范围内。
