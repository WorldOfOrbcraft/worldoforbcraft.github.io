# 墨西拿盐度危机·地中海水域

`index.json` 列出 5 个阶段。每个阶段指向 `stages/` 下的 GeoJSON FeatureCollection。坐标为东经正、北纬正的度数，水位单位为米，基准是重建所用的现今海平面。东西两盆水位不同时，`levelM` 为 `null`，水位见 `levelWestM` 和 `levelEastM`，各要素也带自己的 `levelM`。

| id | 模型时间 (Ma) | 水位 (m) | 面积 (km²) |
| --- | --- | --- | --- |
| `msc-initial-full` | 5.552 | 0（基准满盆） | 2 402 862 |
| `msc-first-lowstand` | 5.546 | 西 −1795，第勒尼安 −1771，东 −1664 | 784 523 |
| `msc-last-highstand` | 5.352 | −222（东西连通） | 2 190 490 |
| `msc-last-lowstand` | 5.338 | 西 −864，东 −489 | 1 825 839 |
| `msc-post-reflooding` | 5.328 | 0（再灌后基准） | 2 425 686 |

## 来源与性质

几何追踪自 García-Castellanos 等（2025，Science Advances 11:eads9752，CC BY 4.0）的图 1 和影片 S1，对应景观演化模型 TISC 的参考运行 M0。它是模型重建，不是测绘的古岸线。作者也说明这套古地理重建只是近似。本包的几何沿用 CC BY 4.0，使用时须署名原作者。我们对原图做了颜色分割、矢量化、经纬度配准和简化。

`constraints` 收录无几何的定量证据。Aloisi 等（2024，Nature Communications 15:9671）根据岩盐氯同位素推断，岩盐第二期在 10 kyr 内发生蒸发性水位下降，东盆降 1.7–2.1 km，西盆降约 0.85 km。降幅从卤水满盆时的水位起算，作者未给出该期的绝对年龄。第三阶段的深浅水位标志之间存在争议，相关条目已标注。

`grids/initial-depth-classes.png` 是模型 5.55 Ma 初始地形的分级水深，600×300 个 10 km 模型格。像素值是 500 m 一档的类别码，含义见 `index.json` 的 `grids[0].classes`，255 表示不在地中海基准面以下范围内。它不是实测古 DEM。

## 误差

- 一个模型格为 10 km。图 1 约 8.7 km/像素，影片约 2.8 km/像素。简化容差为 4 km。
- 模型网格投影未公开。本包把它拟合为线性经纬网格，现今海岸线只用作定位控制，不进入数据。截尾中位误差约 12 km，块自助法域内最大位移 P50 为 11 km，P95 为 42 km。
- 模型复原了非洲的逆时针旋转，东盆南北最多展宽 105 km，所以南岸可能偏离现今位置约 100 km。
- 图 1 与同时刻影片帧的交叉 IoU 为 0.92–0.95。末次低水位时，影片东盆标为 −455 m，与图 1 的 −489 m 不同。
- 水位对侵蚀率、降水和弹性厚度敏感，见 `uncertainty.levelModelSensitivity`。

## 复现

原始文件放在 `.local/paleo/messinian/raw`，不随包分发。

```sh
rtk proxy python -I tools/paleo/messinian/fetch.py
rtk proxy python -I tools/paleo/messinian/georef.py
rtk proxy python -I tools/paleo/messinian/extract.py
rtk proxy python -I tools/paleo/messinian/verify.py
```

`verify.py` 离线检查以下内容：结构与哈希、RFC 7946 环向、几何有效性、面积顺序，以及湖泊是否落在初始地形较深的分级上。
