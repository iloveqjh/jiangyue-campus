# 一次有用的贡献

1. 先看[待修清单](docs/REVIEW.md)和[功能地图](docs/PROJECT_MAP.md)。已有编号的情况沿用编号，补缺少的复现条件。新问题写清入口、平台、步骤、期望和实际结果。
2. 在自己的分支完成一个独立改动。复用现有组件和状态管理。变更数据格式时保留旧数据读取或写清迁移方式。权限和可见性变更要覆盖不同角色和撤回后的读取。
3. 补能复现问题的用例，写清哪一项曾失败、修复后怎样验证。使用虚构数据。身份、私密照片或凭据问题请走[非公开报告](SECURITY.md)。
4. 在仓库根目录运行 `node tools/check-open.mjs` 和 `node --test availability.test.js`。涉及应用或云函数时按[运行说明](docs/SETUP.md)安装依赖，在 `campus/` 运行 `pnpm verify`。改动共同空档后在根目录运行 `node tools/compare-time.mjs`。
5. 增删页面时同步 [pages.json](campus/src/pages.json)、[页面分组](campus/scripts/acceptance-inventory.mjs)和[复验步骤](tools/acceptance.json)，再运行 `node tools/project-map.mjs`。新增复查问题时将现象与关闭条件写入 [REVIEW.md](docs/REVIEW.md)，在 [acceptance.json](tools/acceptance.json) 关联模块。由同一命令生成 [REVIEW.json](docs/REVIEW.json)、功能地图和离线验收表。公开结果变更时同步 [project.json](project.json)、[AI 导读](AI_CONTEXT.md)、[验证记录](docs/VALIDATION.md)和[工作日志](docs/WORKLOG.md)。
6. 暂存本次涉及的具体路径，检查 `git diff --cached --check` 与 `git diff --cached`。确认没有个人配置、证据原件、依赖目录、生成包或与本次无关的文件。提交后推到自己的分支，回读远端提交号，提出合并请求。

[checkpoint.mjs](campus/scripts/checkpoint.mjs)是维护方的专用分支工具，面向固定仓库与 `contrib/checkpoint`。普通贡献使用标准 Git 流程即可。公开仓库没有自动部署步骤。
