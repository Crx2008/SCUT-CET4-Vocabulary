# SCUT-CET4-Vocabulary

SCUT专用本科4级词汇备战，面向华南理工大学本科生的词汇检索、盲测与错题复盘工具。当前词库收录 6,664 个词条，包含 348 个搭配。

[打开四级词汇校准](https://crx.ink/cet4/)

## 使用

- 在词库中按英文、中文释义或搭配检索，按难度、真题卷数、字母或答错次数排序。
- 盲测可选全部、高频、重难或搭配范围。选择「不会」会记入错题，随后显示答案和解析。
- 收藏、错题和作答进度保存在当前浏览器，可在收藏和错题页批量管理。

## 本地运行

在仓库根目录启动静态服务，再用浏览器打开 [本地预览](http://127.0.0.1:8761/)。

```sh
python -m http.server 8761 --bind 127.0.0.1 --directory dist
```

`dist/` 包含可直接部署的网页和词库，`scripts/` 包含词表生成器与配套学习内容。

## 重建词库

更新词库时，把源数据保存到 `inputs/`，再运行生成器。学习解析和例句使用仓库中的 `scripts/lecture-entries.json`。

| 文件 | 来源 |
| --- | --- |
| `cet_full_list.json` | [CETVocabulary 四六级词表](https://raw.githubusercontent.com/exam-data/CETVocabulary/1d8547ce8042380b41759f53a63d1beb6bfd72c1/cet_full_list.json) |
| `high_freq_lemma_df.csv` | [四级真题词形词频](https://raw.githubusercontent.com/yiyisheh/CET4-vocabulary/554387c984718cbc504171ad65d694e8c7a6a870/output/high_freq_lemma_df.csv) |
| `high_freq_cet4_df.txt` | [真题词义补充](https://raw.githubusercontent.com/yiyisheh/CET4-vocabulary/554387c984718cbc504171ad65d694e8c7a6a870/output/high_freq_cet4_df.txt) |
| `cet4-corpus.zip` | [真题语料项目的 ZIP](https://codeload.github.com/yiyisheh/CET4-vocabulary/zip/554387c984718cbc504171ad65d694e8c7a6a870) |
| `ecdict.csv` | [ECDICT 英汉词表](https://raw.githubusercontent.com/skywind3000/ECDICT/39cfb9672c0906b63569e0453c2e6abfb9ab182a/ecdict.csv) |
| `oxford-core.pdf` | 下载 American Oxford 3000 by CEFR level。[Oxford Learner's Dictionaries](https://www.oxfordlearnersdictionaries.com/wordlists/oxford3000-5000) |
| `oxford-b2-c1.pdf` | 下载 American Oxford 5000。[Oxford Learner's Dictionaries](https://www.oxfordlearnersdictionaries.com/wordlists/oxford3000-5000) |

```sh
python -m pip install pdfplumber==0.11.9 wordfreq==3.1.1
python scripts/build-vocabulary.py --outline inputs/cet_full_list.json --frequency inputs/high_freq_lemma_df.csv --supplement inputs/high_freq_cet4_df.txt --corpus inputs/cet4-corpus.zip --dictionary inputs/ecdict.csv --oxford-core inputs/oxford-core.pdf --advanced inputs/oxford-b2-c1.pdf
```

## 许可

项目代码采用 [MIT 许可证](LICENSE)。词库及配套词表按各自的数据许可使用，署名与授权说明见 [词库数据许可](dist/LICENSE.txt)。
