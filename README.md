# 江粤校园 2.0 · Jiangyue Campus

**学生主导的校园生活小程序，一套源码可以在微信和浏览器里运行。** [iloveqjh](https://github.com/iloveqjh) 负责产品方向、交互取舍和验收。项目把课表、日程、校园社区、资料审核和有出处的校园助手放在一起，重点解决同一个学生在几个入口之间来回操作时，信息能否始终对得上。

**[AI 阅读入口](AI_CONTEXT.md)　·　[49 个页面与 18 组功能](docs/PROJECT_MAP.md)　·　[本地运行](docs/SETUP.md)　·　[工作日志](docs/WORKLOG.md)　·　[复查问题](docs/REVIEW.md)　·　[验证结果](docs/VALIDATION.md)　·　[下载 ZIP](https://github.com/iloveqjh/jiangyue-campus/archive/refs/heads/main.zip)**

公开工程位于 [campus/](campus/)，包含 uni-app、Vue 3、TypeScript、Pinia 前端，CloudBase 云函数、测试、构建脚本和[合成教务工具](tools/academic/)。默认本地运行，体验时无需学校账号、微信密钥或模型余额。根目录的 [index.html](index.html) 单独演示共同空档算法。

<p align="center">
<img src="docs/screens/home.png" width="31%" alt="选好专业后，首页显示下一节大学英语的时间和模拟教室">
<img src="docs/screens/timetable.png" width="31%" alt="同一位模拟学生的第十五周课表">
<img src="docs/screens/assistant.png" width="31%" alt="深色模式下的小粤和四个校园问题入口">
</p>

<p align="center">同一次 H5 实测 · 下一节课 / 一周安排 / 校园助手小粤</p>

下载后打开 [docs/ACCEPTANCE.html](docs/ACCEPTANCE.html)，可按模块逐项验收，也可按编号查看和记录问题。需要逐条读取的工具可直接使用 [REVIEW.json](docs/REVIEW.json)。

## 从三件小事看设计

### 13:10 下课，能不能约到一小时？

下一节从 14:10 开始。只按整点和半点尝试，恰好够用的这一个小时会消失。江粤先显示大家都空的连续时段，选中后再展开具体起点。缺一份课表时，界面先指出信息不足。这个决定可以直接在[离线示例](COMMON_TIME.md)体验，也可以用 [5,016 组输入](tools/compare-time.mjs)核对独立算法和[小程序实现](campus/src/pages/availability/slots.ts)。

### 这周换教室，同名的课都要跟着变吗？

在[周课表](campus/src/pages/timetable/index.vue)选中实际日期，只调整这一次。回到[首页](campus/src/pages/index.vue)，下一节课和详情应当一致。撤销、跨周、补课、切换账号和重开分别有[验证入口](docs/PROJECT_MAP.md#timetable)。同一套判断还决定了小粤收到调课通知时，哪些信息能预填，哪些要留给学生确认。

### 小粤说的地点，能点回原文吗？

学生问「拾光服务点在哪」，两个校区都有这个地方。小粤先追问，听到「西区那个呢」才指向西区的资料。再问书角能否借充电宝，原文只写了开放时间，答案就要说明依据不足。[三轮离线演练](docs/VALIDATION.md#assistant)把问题、候选条目、引用版本和最终结果放在同一份本地记录里。

## 跑起来

建议 Node.js 24、pnpm 10.34.6，并保留 npm。Windows PowerShell 可用 `pnpm.cmd` 和 `npm.cmd`。

```sh
git clone https://github.com/iloveqjh/jiangyue-campus.git
cd jiangyue-campus/campus
pnpm install --frozen-lockfile
npm ci --prefix cloudfunctions/communityApi --ignore-scripts
pnpm dev h5
```

打开终端给出的本机地址。先从「首页 → 设置课表」选专业，再看周表。模拟学期固定在 2026–2027 学年第一学期，学期外可以手动选周。「学习资源」试搜「高数」。「助手」点「907 候车」，再点回答下方的资料。

- **只想体验一个功能**　解压 ZIP，直接打开根目录的 `index.html`。只要保留同目录的 `availability.js` 就能离线运行。
- **准备微信预览**　在 `campus/` 执行 `pnpm build:weixin`，产物在 `dist/build/mp-weixin/`。[微信导入与环境配置](docs/SETUP.md#weixin)
- **准备做验收**　解压后用浏览器打开 [docs/ACCEPTANCE.html](docs/ACCEPTANCE.html)，可以筛选功能、登记状态和导出个人记录。GitHub 文件页直接显示源码。

## 继续读代码

| 想研究的问题 | 实现与验证 |
| --- | --- |
| 本地课表和官方本人课表如何分开 | [课表状态](campus/src/stores/timetable.ts) · [学业接口](campus/cloudfunctions/communityApi/lib/student-account.js) · [双人演练](campus/scripts/verify-academic-synthetic.mjs) |
| 九张图怎样排序并按权限展示 | [发布组件](campus/src/components/CommunityComposer.vue) · [图片生命周期](campus/cloudfunctions/communityApi/lib/media/runtime.js) · [图片测试](campus/tests/community-media-editor.test.mjs) |
| 为什么比赛要有出处，周边店铺可以没官网 | [投稿](campus/src/pages/materials/propose.vue) · [审核](campus/src/pages/materials/manage.vue) · [后端测试](campus/cloudfunctions/communityApi/test/material-proposals.test.js) |
| 反馈截图如何随消息回到原单 | [反馈页面](campus/src/pages/feedback/index.vue) · [收件箱](campus/cloudfunctions/communityApi/lib/product-feedback.js) · [跨账号测试](campus/cloudfunctions/communityApi/test/product-feedback-integration.test.js) |
| AI 怎么核对原文和版本 | [客户端引用校验](campus/src/pages/assistant/agent.ts) · [服务端选材](campus/cloudfunctions/communityApi/lib/campus-agent.js) · [过期引用测试](campus/tests/assistant-cloud-reading.test.mjs) |

**本次公开版复验**　应用侧 2,188 项、云函数侧 742 项通过。2026 年 12 月 31 日复验时，49 条路由在两种配置、两种屏宽与两种主题下共 392 次页面检查通过。另有 5,000 个虚拟账号的本机隔离演练。测试条件、曾经失败的场景和适用范围见[复验记录](docs/VALIDATION.md)。这些数字不代表线上用户数、并发容量或真机兼容性。

## 工程与维护

[技术架构](docs/ARCHITECTURE.md) · [云端准备](docs/CLOUD.md) · [变更记录](CHANGELOG.md) · [参与开发](CONTRIBUTING.md) · [报告隐私或安全问题](SECURITY.md) · [来源与许可](NOTICE.md) · [MIT](LICENSE)

项目使用虚构课表、模拟账号和示例内容。真实教务原件、私人记录、平台标识、密钥、生产数据与内部工程历史独立保管。体验数据仅用于验证软件行为，校务、班车和营业信息请以最新正式通知为准。

**English** · Jiangyue Campus is a student-led WeChat mini program with a browser build, a CloudBase backend and reproducible academic fixtures. Designed and directed by [iloveqjh](https://github.com/iloveqjh), it connects schedules, campus publishing, moderated resources and an assistant that links responses to source records. Start with the [repository guide](AI_CONTEXT.md), the [route map](docs/PROJECT_MAP.md) or the [dependency-free scheduling demo](COMMON_TIME.md).
