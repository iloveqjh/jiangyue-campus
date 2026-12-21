# 公开版本变更

## 2026-12-21 · 问题复测

补充[小粤本地复现](docs/VALIDATION.md#local-replay)、[结构化问题记录](docs/REVIEW.json)和逐问题备注。原有的模块验收记录仍可读取。小程序回答逻辑保持原样。

## 2026-12-21 · 2.0 完整工程公开快照

- [应用工程](campus/)覆盖微信小程序与 H5，含 Vue 页面、云函数、测试、构建脚本和依赖锁。默认从本机演示开始。
- 加入[合成供数和账号演练](tools/academic/README.md)、[小粤三轮离线评测](docs/VALIDATION.md#assistant)和[共同空档跨实现对照](tools/compare-time.mjs)。
- 新增[18 组功能地图](docs/PROJECT_MAP.md)、[离线验收表](docs/ACCEPTANCE.html)、[工作日志](docs/WORKLOG.md)、[复查问题清单](docs/REVIEW.md)和[机器可读摘要](project.json)。
- 原有的 `index.html`、`availability.js`、`availability.test.js` 和 `preview.png` 保留原路径。独立示例说明移至 [COMMON_TIME.md](COMMON_TIME.md)。

## 2026-12-21 · 共同空档独立示例

[首次公开的七个文件](https://github.com/iloveqjh/jiangyue-campus/tree/a46e2c271d2b39b0d5aea4c990caefb4f0c81e66)包括离线页面、算法、参考测试、预览图、导读与 MIT 许可。此后的完整工程继续使用同一仓库。

公开代码快照与微信平台的审核、发布和后台运行版本分别管理。
