# 博纳维尔湖水域变迁

博纳维尔盆地（美国犹他、内华达、爱达荷）的三个水域范围，采用 `src/paleo/shorelines.ts` 的 `WaterHistory` 格式，布局与 `paratethys/` 相同。坐标为现代 WGS 84 经度（东为正）与纬度（北为正），单位度；水位单位米；面积按 R = 6371008.8 m 计算。

| 阶段 | 年代 | 水位 | 面积 | 性质 |
| --- | --- | --- | --- | --- |
| `bonneville-highstand`（首帧） | 约 1.8 万年前（`ageMa` 0.018） | 1551 m | 51,493 km² | 实测高岸线轮廓，保持今日变形后的位置 |
| `provo-stage` | 约 1.5 万年前（0.015） | 1452 m | 37,882 km² | 博纳维尔洪水后的冰川均衡模型重建 |
| `great-salt-lake-2016` | 现代（0） | 无单一水位（南 1278.66 / 北 1277.65 m） | 2,472 km² | **现代对照**，2016 年秋 LiDAR；不是古阶段 |

建议视图：中心 `[-112.943, 40.511]`（最高湖面轮廓质心），范围 `[-114.5, 37.76, -111.31, 42.7]`（亦见 `index.json` 的 `view`），默认阶段 `bonneville-highstand`。

## 地壳回弹：为何没有任何阶段取自现代等高线

湖水退去后盆地底部不均匀回弹，同一湖面形成的岸线今天高低不一：Chen & Maloof 与 Currey 测得的最高岸线特征点跨 1551–1626 m（274 个），普罗沃岸线跨 1441–1502 m（112 个）。只有 7 % 的最高岸线点和 13 % 的普罗沃点落在同一高程 5 m 以内，因此在现代 DEM 上取等高线，盆地中部会偏差数十米。

- **最高湖面**：多边形沿今日仍可测的实测岸线折线绘制，轮廓本身不涉及回弹。
- **普罗沃**：范围 = 湖面高程减古地形，古地形 = 现代地表减模型回弹（`RSL_lake`，15 ka）。模型水位加回弹复现 274 + 112 个实测高程，RMS 分别为 3.8 m 与 5.1 m（常数水位为 35.7 m 与 22.9 m）。
- 同一流程用于 18 ka 时复现实测最高湖面轮廓：IoU 0.955，面积 51,074 对 51,490 km²，模型湖容 10,187 km³ 对 Chen & Maloof（2017，经 Austermann 等引用）的 10,300 km³。

## 证据与许可

| 来源 | 用途 | 精确定位 | 许可 |
| --- | --- | --- | --- |
| [UGRC Utah Historic Lake Bonneville](https://gis.utah.gov/products/sgid/water/historic-lake-bonneville/)，源自 [Chen & Maloof 2017](https://doi.org/10.1016/j.quascirev.2016.12.019) | 最高湖面几何 | ArcGIS 条目 `fb95503ddf904428af3f308eca0eff6e`，图层 0，一个多边形、329 个洞、1,215,582 个顶点 | CC BY 4.0（条目许可）；数据按现状提供 |
| [Austermann 等 2019 数据集，Zenodo 10.5281/zenodo.3576251](https://doi.org/10.5281/zenodo.3576251)（[论文](https://doi.org/10.1016/j.epsl.2019.116006)） | 普罗沃几何、水位、回弹核对 | `LakeBonneville_NAICE_l20.ump02p25.lmp5VM5.mat`（`topo_lake`、`lake`、`RSL_lake`、`lake_level`；15.0 ka 切片）与岸线高程 `.xlsx` | CC BY 4.0 |
| [UGRC Utah Great Salt Lake Water Level 2016](https://gis.utah.gov/products/sgid/elevation/lidar/) | 现代对照 | ArcGIS 条目 `015723bdb92447f788471450c8fcab16`，两个多边形（South、North） | CC BY 4.0（条目许可）；数据按现状提供 |
| [Oviatt 2015](https://doi.org/10.1016/j.quascirev.2014.12.016)（经 Austermann 等转引） | 约 18 ka 最高湖面、约 15 ka 普罗沃结束 | 仅引用 | 不再分发 |

三个 GeoJSON 是 CC BY 4.0 数据的改编（改动：简化、等值线追踪、RFC 7946 绕向）。请署名 UGRC、C. Y. Chen 与 A. C. Maloof、J. Austermann 等；完整署名见 `index.json`。

未随包分发：Utah DNR ArcGIS Online 上的 Adams & Bills（2016）回弹校正多边形。其许可文字只写“引用作者”，章节版权属 Elsevier，转发权利不明；仅在本地作独立核对（见下）。

## 精度

- 最高湖面：UGRC 未给水平精度，原始顶点间距约 7 m。文件为 Douglas-Peucker 简化（容差 10 m，保持拓扑，保留所有洞），顶点由 1,215,582 减到 83,279；离已发布轮廓最远的源顶点为 11.9 m，面积变化 0.006 %，与源 IoU 0.9996。源数据外环与一个洞在顶点处自相接触，发布文件有效。
- 普罗沃：模型网格 0.0167°（约 1.9 km × 1.4 km），岸线按亚格点追踪；边界在此尺度上呈块状，窄于约 2 km 的地物未解析。小于 10 km² 的分量已丢弃（4 块，共 8.8 km²）。水位不确定度数米（RMS 约 5 m），缓坡处会使岸线移动数公里。
- 大盐湖 2016：LiDAR QL1/QL2，垂直 RMSE 10 cm；5 m 简化。

## 复现与核验

```
python -I tools/paleo/bonneville/fetch.py --crosscheck   # 原始输入与 SHA-256 回执写入 .local/paleo/bonneville/raw（模型文件 385 MB）
python -I tools/paleo/bonneville/extract.py              # stages/*.geojson
python -I tools/paleo/bonneville/index.py                # index.json
python -I tools/paleo/bonneville/verify.py               # 离线运行；写 verification.json
```

`verify.py` 仅凭本包与原始文件离线运行。检查：格式（RFC 7946、环绕向、有效性、< 4 MiB、各文件 SHA-256）、回执与许可、最高湖面对未改动 UGRC 多边形、上述回弹残差、18 ka 方法验证、阶段嵌套（普罗沃与 2016 年湖均在最高湖面内）、文中引用的数字。作为独立第三来源，它把各阶段与 Adams & Bills 回弹校正多边形比较：IoU 0.992（最高湖面，其面积 51,576 km²）与 0.960（普罗沃，其面积 38,149 km²）。详见 `verification.json`。

## 局限

- 只有最高湖面是实测轮廓；普罗沃是模型重建，不是测绘岸线。
- 源中的年代已取整：约 18 ka 与约 15 ka；15 ka 是普罗沃约 15.6–14.5 ka 平台内的代表时刻。
- 未绘制：22–19 ka 海侵、洪水谷底（17.9 ka 约 1437 m）、普罗沃后退缩及之后阶段。2016 年多边形是历史低位时的带日期现代对照，不含两臂以外的小池塘。
- 水位按各来源基准（实测岸线数据为 NAVD 88）以米计；湖面曲线基准未说明。未恢复构造或水平位移。

[English](README.md)
