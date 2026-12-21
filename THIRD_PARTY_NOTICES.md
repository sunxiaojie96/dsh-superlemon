# 第三方素材说明

本项目的原创代码与文档按 [MIT License](LICENSE) 发布。下表中由第三方提供的素材不因被本仓库收录而自动改为 MIT 许可，其权利仍归原作者。

## 中文停用词表

中文分词与检索使用以下四份停用词表，用于在建立索引和查询时过滤常见虚词：

| 本地文件 | 来源表 |
| --- | --- |
| `assets/stopwords/baidu_stopwords.txt` | 百度停用词表 |
| `assets/stopwords/cn_stopwords.txt` | 通用中文停用词表 |
| `assets/stopwords/hit_stopwords.txt` | 哈尔滨工业大学停用词表 |
| `assets/stopwords/scu_stopwords.txt` | 四川大学机器智能实验室停用词表 |

- **上游仓库**：[goto456/stopwords](https://github.com/goto456/stopwords)
- **使用位置**：[analyze.ts](src/host/retrieval/analyze.ts) 引用的词表并集，用于 `src/host/retrieval` 的本地分词与检索；构建时会随宿主产物一起打包。
- **文件状态**：四份文本文件原样保留在 `assets/stopwords/` 中。
- **许可证状态**：截至 2026-12-18，上游仓库中未找到许可证文件，GitHub 仓库页面也未识别出许可证。因此这里只记录真实来源，不声称这些词表已按 MIT 或其他许可证授权；MIT 许可证仅适用于本项目原创部分。

这些词表在项目中仅作为停用词过滤数据使用。若原作者或权利人希望补充署名、许可信息或调整使用方式，请通过本仓库 issue 联系维护者，我们会及时核对并更新说明。

## npm 依赖

运行时和开发依赖的许可证由各自的 npm 包声明，具体版本锁定在 `package-lock.json`，许可证信息可查看各依赖包及其 `node_modules` 目录中的 `LICENSE` 文件。构建时部分依赖会被打包进 `dist/`；再分发构建产物时，请保留对应依赖要求的版权和许可声明。本文件不替代完整依赖许可证清单，正式发布前应随锁文件核对。
