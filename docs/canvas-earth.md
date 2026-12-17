# Canvas 2D 降级渲染（src/canvasEarth.ts）

浏览器没有 WebGL 2 时，地球画布改由 CPU 绘制。行星、相机和三种地图与 WebGL 版相同，只是先画低分辨率栅格再放大，
省掉 CPU 负担不起的部分（见 `CANVAS_EARTH_LIMITS`）。流程和像素预算写在源码开头的注释里，这里只说明逆投影。

## 逆投影：与导航共用 Orbcraft 的内核

每个栅格像素先反算到机体固连的单位向量，再着色。反算不在站点里另写一份，而是调用 Orbcraft 的
`createGlobeInverse`（`@dajiaohuang/orbcraft/view/navigation`，经 `src/navigation.ts` 转出）。
导航的 `unprojectPoint` 用的也是这个内核，只多了视口边界检查。比例 `mapScale` 即 Orbcraft 的 `globeScale`。

`rasterDirections(view, rw, rh, region?, reuse?)` 的签名和返回值 `{dir, mask, covered}` 保持不变：

- `dir` 为 Float32Array，每像素 3 个分量；`mask` 在图上为 1，在球外、世界外或超出墨卡托界限时为 0。
- 传入的 `reuse` 缓冲足够大时原样复用，帧间不再分配。模块持有一个内核实例，每帧 `setView` 后调用 `raster`。
- 视图不可逆（如缩放为 NaN）时 mask 全部为 0，`covered` 为 0。

内核按扫描线工作：每行只解一次纬度或等积地球的参数纬度，然后求出这一行可能在图上的列区间，区间外直接清零，
区间内逐像素精确判定。墨卡托的列三角函数跨行缓存。极点、日界线和无效点的处理见 Orbcraft 的
`docs/globe-navigation.md`“逆投影内核”一节。

## 精度与耗时

2026-12-17 在 Windows 桌面（Bun 1.4.4）上与原站点实现用同一输入对照，取七轮中位数：

| 栅格 | 正射 | 等积地球 | 墨卡托 |
| --- | --- | --- | --- |
| 10 万像素（拖动中） | 0.34–0.38 | 0.40–0.58 | 0.52–0.96 |
| 64 万像素（静止后） | 0.33–0.37 | 0.48–0.59 | 0.58–1.03 |

表中为新耗时与旧耗时之比，覆盖桌面 1280×800 与手机 390×844 视口，包含极点相机和日界线。
Float32 输出逐位相同，mask 无差异。计时噪声约 ±20%，墨卡托全屏的 1.03 在噪声范围内。
实际页面的栅格只覆盖地图外框，所以正射的收益比全视口时小。没有在真机手机上测量。

测试：`tests/canvas-earth.test.ts` 把每个像素与 `unprojectPoint`、d3 正投影的回投和 d3 自身的逆投影对照，
并检查缓冲复用与无效视图；`tests/navigation.test.ts` 检查转出的内核与 `unprojectPoint` 给出相同位置。
