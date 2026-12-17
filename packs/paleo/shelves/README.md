# Exposed continental shelves · 大陆架变迁

[De Groeve et al., SLW140 2021 v1](https://doi.org/10.21942/uva.20029220.v1), University of Amsterdam, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See the [methods article](https://doi.org/10.1111/geb.13573). Orbcraft clips 20 regional windows and losslessly repacks the published classes. Each window contains 53 model ages from 26,000 years BP to the modern baseline, 500 years apart. These are categorical reconstructions at 120 arcseconds. A line joining cells carries no subcell accuracy.

按清单中的边界从西北格开始，先向东再向南。白令陆桥窗口的东经可以超过 180°。格值 0 表示陆地，1 表示 0 至 140 米浅海，2 表示更深海域，3 表示源网格范围外。原 TIFF 的深海代码与日期线以西缺少的 3 列严格区分。统计时排除范围外格子。不要把水陆分类当作米制海拔或海峡实际通行证据。

After gzip decoding, read width × height little-endian unsigned 16-bit indices, followed by 53 rows of one-byte classes, each row containing `patterns` entries. A cell at flat index i in frame t has class `classes[t * patterns + indices[i]]`. Check the stored and decoded digests in [manifest.json](manifest.json). Areas and shorelines end at the window boundary. The boundary itself is never promoted to a coastline.
