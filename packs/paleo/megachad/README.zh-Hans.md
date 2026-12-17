# 全新世巨乍得湖（Mega-Chad）

[English](README.md) · [索引](index.json) · [校验报告](verification.json)

**性质：现代高程约束实验。** 本包不是古 DEM，也不是描绘或实测的古岸线。每个阶段把原作者发表的湖面高度施加到今天的 NOAA ETOPO 2022 60″ 地表上（CC0，EGM2008，未重采样），水域为低于该高度、与现今乍得湖四邻连通的格元。未找到原作者以开放许可发布的矢量岸线，因此没有描绘任何已发表的地图。

## 阶段

| id | 水位 levelM | 年代 ageMa | 面积 | 盆地 | 依据 |
| --- | --- | --- | --- | --- | --- |
| `highstand-325m`（默认首帧，最大） | 325 | null | 345,746 km² | 南北连通 | Leblanc 2006 摘要：最高古岸线 325 ± 5 m（SRTM30），约 34 万 km²。Armitage 2015 “Fluctuations” 节：329 m 岸线主要受 Mayo Kebbi 325 m 溢口控制 |
| `brief-fall-308m` | 308 | 0.006 | 284,276 km² | 南北连通 | Armitage 2015 “Period 11.5–5.0 ka” 节：CH46 岸线 308 m，OSL 6.0 ± 0.3 ka，作者解释为短暂回落 |
| `chad-alone-286m` | 286（上限） | null | 27,337 km² | 仅南盆 | Armitage 2015 引 Maley 2004：近千年乍得湖在约 280–286 m 间反复波动 |

高水位年代不能归到单一日期。Armitage 2015 给出的高水位区间为 11.5–5.0 ka，海滩脊年龄分三簇：11.5–10.4、9.4–8.1、6.6–5.4 ka，所以 ageMa 记为 null。“近千年”是一个区间，也记为 null。

## 南北盆地、Bodélé 退水分离与基准

- **BEG 鞍部。** 文献高程为 287 m（Armitage 2015 引言）和 288 m（图 1 图注）。本网格的最小最大路径算得 290 m，位于 15.94°E、13.23°N。这个值是计算结果，没有写入构建，差值约 2–3 m。
- **外泄口。** 本网格在 325 m 处向 Benue 外泄，临界格元位于 15.31°E、10.28°N（Logone 至 Toubouri、Mayo Kebbi 分水处），与文献的 325 m 一致。所以 329 m 岸线和 Bristow 2018 摘要中的 339 m 高水位在现代地形上无法构成封闭静水面，本包不提供。
- **分离。** 水位低于鞍部时两盆各自成湖，脚本用 `src/terrain/basins.ts` 的 `basinZones` 断言确实分离。286 m 时北盆（Bodélé）内低于 286 m 的连通区约 97,740 km²，但文献没有给出北盆该时的水位，而且 Bodélé 约 1 ka 后最终干涸，所以不绘制北盆。
- **基准。** 文献高程为“现今海平面以上”，基于 SRTM（EGM96）。ETOPO 2022 使用 EGM2008，本包未做两者的换算。

## 交叉验证与不确定性

- **面积对比。** 高水位面积比 Leblanc 2006 的约 340,000 km² 大 1.7%，比 Armitage 2015 引用的 361,000 km² 小 4.2%。
- **敏感性。** 320 m 时面积为 328,712 km²。高于 325 m 时水流外泄到 Benue，不再能构成封闭湖面。308 m ± 5 m 对应 260,436–303,081 km²。286 m 时，+5 m 即超过本网格的鞍部（291 m 时为 173,421 km²），所以南盆单独成湖这一结论只在鞍部以下成立。
- **未校正的地表变化。** 全新世以来的沉积、Bodélé 风蚀（可达数十米）、沙丘、构造和均衡调整都没有校正。60″ 格元边长约 1.8 km，会平滑窄鞍部和海滩脊。高程取整到米，误差 ±0.5 m。
- **巨湖规模的争议。** Quade 等 2018 的综述质疑撒哈拉“巨湖”，但认为乍得盆地是有证据的例外。

## 复现

在仓库根目录运行：

```sh
rtk proxy bun tools/paleo/megachad/build.ts [../worldoforbcraft.github.io/assets/hydro] [输出目录]
rtk proxy python -I tools/paleo/megachad/verify.py [hydro目录]
```

`build.ts` 复用 `createHydroTiles`、`spillLevelsI16`、`basinZones` 和 `contourAreas`，不复制通用算法。阶段参数与出处在 `tools/paleo/megachad/stages.json`。重建两次的哈希一致。`verify.py` 只用 numpy、scipy 和 shapely 独立重算，检查内容包括：

- 瓦片 SHA-256、两个临界水位
- RFC 7946 环向、几何有效性、文件哈希和 4 MB 上限
- 逐格元中心比对，不一致数为 0

## 许可

几何只由 NOAA ETOPO 2022（CC0 1.0）和引用的数值水位计算得到，按 CC0-1.0 提供。数值水位和年代按事实引用并注明出处，没有复制论文的图或文字。
