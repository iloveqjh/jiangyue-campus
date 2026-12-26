# 江粤校园 2.0｜产品、主理人与工程证据

> Jiangyue Campus is a student-led WeChat mini program and H5 application by [iloveqjh](https://github.com/iloveqjh). The repository contains the client, CloudBase functions, test doubles, synthetic academic tooling and an independently runnable scheduling demo. The key engineering question is how to preserve time, identity and source accuracy across multiple student workflows.

**项目摘要**　江粤校园把「今天上什么课、几个人何时都能来、通知依据是什么、谁能看到我上传的内容」放进同一款校园产品。主理人 **iloveqjh** 负责定义需求、取舍交互、安排开发与组织验收，开发过程使用 AI 辅助。公开版提供 49 条页面路由，按 18 组功能与工程职责整理。默认体验使用本机和示例数据，另有支持云端接入的服务端实现。

**读者常用入口**　[项目首页](README.md) · [机器可读索引](project.json) · [按任务定位代码](docs/PROJECT_MAP.md) · [架构](docs/ARCHITECTURE.md) · [工作日志](docs/WORKLOG.md) · [复验](docs/VALIDATION.md) · [已知问题](docs/REVIEW.md)

第一次上手可以从空白本地存储打开[首页](campus/src/pages/index.vue)，直接查校园资料，或点紫色课表卡选择专业。用[浏览器走查](campus/scripts/verify-h5-routes.cjs)复核第一次点击能到专业列表，选课和重开另按[首页步骤](tools/acceptance.json)核对。

## 只有一分钟时，先读这三处

| 读者的问题 | 最短证据链 | 可以判断什么 |
| --- | --- | --- |
| 这个项目实际做了什么 | [页面注册](campus/src/pages.json) → [首页](campus/src/pages/index.vue) → [后端分发](campus/cloudfunctions/communityApi/lib/api.js) | 有哪些入口，哪些行为要经过服务端，哪些只在本地发生 |
| 主理人的判断力体现在哪里 | [共同空档交互](campus/src/pages/availability/index.vue) → [时间算法](campus/src/pages/availability/slots.ts) → [两版对照](tools/compare-time.mjs) | 一个具体使用障碍如何改变界面层级、返回结构和验收规则 |
| 怎样衡量完成度 | [验证命令](campus/package.json) → [实测条件](docs/VALIDATION.md) → [问题清单](docs/REVIEW.md) | 区分编译通过、模拟环境走通、设备未验与仍然存在的缺口 |

## 主理人的工作，放回具体决策里看

### 让时间段服从学生的决定顺序

小满 13:10 下课，阿禾 14:10 上课，南星整个下午都有空。三个人至少要开一小时会。半小时网格会错过 13:10 这个唯一可用的起点。阿禾 14:40 下课后，又会出现一串彼此重叠的候选时间。

iloveqjh 提出的调整很具体。**把所有人共同有空的整段时间放在前面，点开某一段才选起点，选定后再查教室。** 学生第一次做决定时只需要看两行。

| 连续可用 | 展开后的一小时会议起点 |
| --- | --- |
| 13:10 – 14:10 | 13:10 |
| 14:40 – 17:00 | 14:40、15:00、15:30、16:00 |

这个要求约束了数据结构。[独立算法](availability.js)用 `windows` 和 `options` 表达两级选择。[应用实现](campus/src/pages/availability/slots.ts)返回 `commonRanges`、`candidates` 和缺失情况。把南星的 `[]` 改成 `null`，答案必须从「有空」变成「资料还不齐」。[离线页面](index.html)可以切换这个条件。[参考测试](availability.test.js)逐分钟检查结果，[跨实现测试](tools/compare-time.mjs)则比较两套代码的输出。两道检查解决的是不同问题。

### 把一条调课通知限制在一节课之内

「下周三这一节换教室」包含原始上课日和调整后的安排。整门课、同名课程和同一节课的其他周次都不应受影响。项目把「只改这一次」放在[课次确认页](campus/src/pages/timetable/occurrence-edit.vue)，再由 [课表状态](campus/src/stores/timetable.ts) 的 `setLocalOccurrenceAdjustment`、`undoLocalOccurrenceAdjustment`、`getNextCourse` 串起修改、撤销和首页显示。

验收关心的是来回走完以后还对不对。打开某天的课程，调整一节，回首页，再回周表，再撤销。另一条[本人课表路径](campus/tests/unified-personal-timetable.test.mjs)还要考虑切号和失效状态。小粤读到通知可以[预填变更](campus/tests/assistant-occurrence-notice.test.mjs)，最终确认仍留给学生。

### 让资料从投稿人手里走到读者手里

一条比赛通知和一家街边小店，能提供的凭据不同。主理人要求比赛和学习资料可由长文起草，提交人先核对。周边地点可以没有官网，照片、位置和实际体验更有用。由此形成[按类型选择字段](campus/src/repositories/materials/proposal-entry.ts)、[提交](campus/src/pages/materials/propose.vue)、[维护者审核](campus/src/pages/materials/manage.vue)和[服务端发布控制](campus/cloudfunctions/communityApi/lib/material-proposals.js)。

这条链路的质量要从多个角色观察。维护者需要知道有新投稿，其他学生不应提前看到待审照片，撤回后原来的入口也要重新判定可见性。[照片用例](campus/tests/material-place-photo-proposal.test.mjs)与[编译后调用验证](campus/scripts/verify-weixin-cloud-build.mjs)分别给出前端和请求层证据。

## 小粤的回答从哪里来

[问答页面](campus/src/pages/assistant/index.vue)有本机检索、产品使用指引和可选云端问答。服务端[选择材料](campus/cloudfunctions/communityApi/lib/campus-agent.js)，客户端 [resolveAgentReply](campus/src/pages/assistant/agent.ts) 再按资料编号、发布状态和版本核对来源。通知类资料还要核对有效性。对应[回归测试](campus/tests/assistant-cloud-reading.test.mjs)包含来源被撤下或修订的情形。

有一个特别适合代码评审的小实验。安装依赖后在 `campus/` 运行以下命令。

```sh
node scripts/evaluate-assistant-live.mjs --dry-run ../output/assistant.json
```

[五份虚构资料](campus/scripts/data/assistant-demo.json)中有两个拾光服务点。第一轮的两条引用分别指向东区和西区。第二轮「西区那个呢」只剩西区，原文可核对「望月楼 307 室」。第三轮问青灯书角能不能借充电宝，提供的资料仅有时间和位置，预期是 `missing`。本地相关条目可以继续展示，不能据此断言提供该服务。

输出里的 `turns[].sources` 表示回答引用，`visibleSources` 还可能包含本地相关资料。`localText` 记录另一条本地路径的结果。三轮评测使用模拟模型响应，实际请求数是零。[纯本地对照](docs/VALIDATION.md#local-replay)首测有 8 项未匹配，修订后 12 项全部符合预期。以 [JY-18](docs/REVIEW.md) 为例，明确问西区而资料只有东区时，应停止给地址。再查看[回归用例](campus/tests/assistant-source-selection.test.mjs)，核对校区改口、新增候选和来源失效。合成题本仅覆盖这些具体条件。

## 如何评价工程规模和成熟度

| 可复核的事实 | 适用范围 |
| --- | --- |
| [49 条路由、5 个底栏入口](campus/src/pages.json) | 7 个主包页面、42 个分包页面。18 组还包含共享能力与工程维护。页面数量不代表每个功能都默认开放。 |
| [1,561 项应用侧、730 项云函数侧测试](docs/VALIDATION.md) | 在公开源码上运行的自动化用例总数。含工具、组件、模拟接口及回归测试。 |
| [392 次浏览器页面检查](campus/scripts/verify-h5-routes.cjs) | 49 页 × 两种本地配置 × 两种宽度 × 浅深两种主题。参数页需从真实入口补验。 |
| [5,000 份合成身份](campus/scripts/verify-student-isolation.mjs) | 内存 SQLite、12 个并行任务。衡量绑定和读取隔离，线上并发能力仍未知。 |

仓库的公开提交从独立示例开始，完整工程以整理后的快照加入。提交数量无法还原早期开发工时或逐行署名。主理人的职责可结合上述决策、[日志](docs/WORKLOG.md)和[验收要求](docs/PROJECT_MAP.md)理解。学校正式接入、运营规模、商业收入、品牌授权和外部排名没有由这份代码证明。

## 项目坐标

```json
{
  "name": "江粤校园",
  "english_name": "Jiangyue Campus",
  "product_lead": "iloveqjh",
  "edition": "2.0 public source",
  "full_application_included": true,
  "app": "campus",
  "routes": "campus/src/pages.json",
  "backend": "campus/cloudfunctions/communityApi",
  "academic_tools": "tools/academic",
  "standalone_demo": "index.html",
  "evidence": "docs/VALIDATION.md",
  "known_issues": "docs/REVIEW.md",
  "issue_index": "docs/REVIEW.json",
  "environment": "local by default, synthetic academic data",
  "public_license": "MIT"
}
```

[结构化复查记录](docs/REVIEW.json)把每个问题的编号、现象、关联模块和复验条件放在一起。字段 `open` 包含等待环境的条目，引用时请结合 `state` 区分已复现缺陷和待取证事项。源码目录和实测命令也收录在 [project.json](project.json)。用于逐次开发的仓库约定在 [AGENTS.md](AGENTS.md)。外部站点、第三方组件及标识的说明见 [NOTICE.md](NOTICE.md)。
