# 晚中新世副特提斯巨湖（Paratethys）

[English](README.md) · [机器可读索引](index.json) · [验证报告](verification.json)

本包给出两个阶段的水域多边形（GeoJSON FeatureCollection，现今地理坐标，东经、北纬为正，单位为度）：

| 阶段 | 水位 | 年龄 | 面积（球面） | 与 Table S2 比较 |
| --- | --- | --- | --- | --- |
| `transgression-maximum` 海侵最大 | +80 m | null | 2,666,570 km²，其中潘诺湖 210,726 | 含潘诺湖为 ~12 Ma 值 2,839,545 的 0.94 倍；不含潘诺湖为 ~10 Ma 值 2,573,633 的 0.95 倍 |
| `regression-maximum` 海退最大 | −200 m（仅中央盆地） | 7.9 Ma | 765,032 km²：黑海盐湖 291,166，库班—捷列克—里海 446,111，达契亚 27,755 | 为“剩余湖泊” 807,709 的 0.95 倍；黑海为 354,898 的 0.82 倍 |

## 来源与许可

依据 Palcu 等 2021，《Late Miocene megalake regressions in Eurasia》，*Scientific Reports* 11, 11471，[doi:10.1038/s41598-021-91001-z](https://www.nature.com/articles/s41598-021-91001-z)，CC BY 4.0。多边形取自作者在 ArcGIS Pro 中绘制的图 1，按图例颜色分类，没有手绘。作者的 ANUDEM 古地形模型没有公开。数据声明称数据见正文和补充材料，但两份补充材料只有剖面、古地磁和 Table S2 面积体积，没有网格，所以本包不附 DEM，也没有用现代高程代替。Natural Earth 海岸线只用来检验配准，不进入产物。

## 配准与误差

- 图 1 用原图经纬网（0°/20°/40°/60°E 与 40°N）拟合，结果是切点约 (0°, 0°) 的球面立体投影加图像相似变换。经纬网残差 RMS 0.35 px，任意去掉一条经线后预测该线 RMS ≤ 0.45 px。
- 独立检验：把现代海岸线投到图上，67% 的采样点落在图中现代岸线 1 px 内；整体平移 3 px 后只有 22–29%。500 km 比例尺与切点名义比例相差 +0.15%。
- 源图每像素约 2.7–3.3 km。边界取在图例轮廓线中心：外边界到青绿轮廓线的距离中位数 1.4 px，p90 2 px；低水位边界到轮廓线的距离中位数 1.0 px，p90 3.2 px，即约 3–10 km。多边形回投到源图后与提取掩膜的 IoU 为 0.994 和 0.999。简化容差 0.25 px。
- 这些误差只描述配准和描图本身，不包括原作者重建的不确定性。原文没有给出其分辨率和误差。

## 限制

- 图 1 未标年代。+80 m 在 Table S2 中同时对应 ~12 Ma 和 ~10 Ma，所以 `ageMa` 为 null。7.9 Ma 来自 Table S2 对 280 m 降幅模拟的标注。
- 只有中央盆地给出 −200 m，外围低水位湖没有水位。潘诺湖浅色内区没有海退轮廓线，未算作低水位湖。海侵阶段按原图包含经马尔马拉连通的爱琴湖。
- 9.75、9.5、9.0 Ma 的海退和 9.6、9.3、8.7、7.65 Ma 的部分回升只见于示意图 5。该图没有经纬网，所以没有收入。
- 坐标为现今位置，没有做板块复原。小于约 30 像素（约 300 km²）的小岛无法分辨。

## 复现

```
python tools/paleo/paratethys/fetch.py     # 原始文件下到 .local/paleo/paratethys/src，写入 SHA-256 回执
python tools/paleo/paratethys/georef.py    # 描经纬网、拟合投影、交叉验证、海岸线和比例尺检验
python tools/paleo/paratethys/extract.py   # 分类、矢量化，写 index.json 与 stages/*.geojson
python tools/paleo/paratethys/verify.py    # 独立检查，写 verification.json，失败时返回非零
```

依赖 numpy、scipy、opencv-python 和 shapely。
