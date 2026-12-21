# 工程结构与设计取舍

[读者导览](../AI_CONTEXT.md) · [页面与测试索引](PROJECT_MAP.md) · [运行配置](SETUP.md) · [待办清单](REVIEW.md)

## 一张图看清边界

```mermaid
flowchart TB
  UI["微信小程序 / H5"] --> Views["页面与可复用组件"]
  Views --> State["Pinia 状态 · 页面会话"]
  Views --> Services["日程 · 图片 · 订阅等服务"]
  State --> Data["业务数据接口"]
  Services --> Data
  Data --> Local["本机存储及演示数据"]
  Data --> Transport["微信请求适配"]
  Transport --> Entry["communityApi · 平台身份"]
  Entry --> Api["动作分发 · 校验"]
  Api --> Domain["教务 · 内容 · 审核 · 反馈 · 助手"]
  Domain --> Store["数据库及对象存储适配"]
  Domain --> Optional["可选模型与平台能力"]
  Fixtures["合成教务工具"] --> Sim["临时数据库 / 内存替身"]
  Sim -. "相同业务入口" .-> Api
```

[App.vue](../campus/src/App.vue)负责应用生命周期。[pages.json](../campus/src/pages.json)列出页面、分包和首页、校园、发布、助手、我的五个底栏。消息仍从「我的」等业务入口进入。视图采用 Vue 3 和 TypeScript，跨页状态使用 Pinia。H5 与微信共用业务表达，平台能力单独验收。

| 如果修改… | 先看这里 | 还要复查 |
| --- | --- | --- |
| 页面结构和交互 | [pages](../campus/src/pages/) 与 [components](../campus/src/components/) | 小屏、深浅色、返回位置、滚动与焦点 |
| 跨页状态 | [stores](../campus/src/stores/) 与 [services](../campus/src/services/) | 重开、旧快照、切号、迟到的回包 |
| 数据来源 | [repositories](../campus/src/repositories/) 与 [data](../campus/src/data/) | 本机与云的边界、空数据、失效资料 |
| 可信身份与写入条件 | [云函数入口](../campus/cloudfunctions/communityApi/index.js)、[api.js](../campus/cloudfunctions/communityApi/lib/api.js)、[features.js](../campus/cloudfunctions/communityApi/lib/features.js) | 服务端授权、版本冲突、重放、撤权 |
| 发布和分包 | [Vite 配置](../campus/vite.config.ts)、[构建检查](../campus/scripts/verify-weixin-quality.mjs) | 主包增量、依赖指向、实际上传和真机观察 |

## 学生的一天

**先决定显示哪份课表。** [本机课表](../campus/src/stores/timetable.ts)支持示例专业模板、个人课程、单次变更和备份。[本人学业](../campus/src/stores/campus-account.ts)有独立的身份和授权上下文。公开工程的[课表模板](../campus/src/data/timetable-demo.ts)和[旧数据学分示例](../campus/src/data/school-course-credits.ts)只用于演练。单条课程学分缺失和数值为零需要区别处理。

**再决定哪一天真正上课。** 单次调整以课程标识和原日期定位。日历可能让某天按另一星期的安排上课，调整后的实际日期还可能变化。应同时核对[周表](../campus/src/pages/timetable/index.vue)、[单次调整页](../campus/src/pages/timetable/occurrence-edit.vue)、[首页下一节](../campus/src/pages/index.vue)和[回归用例](../campus/tests/course-detail-occurrence.test.mjs)。

**个人安排独立。** [日程本](../campus/src/services/agenda/local-book.ts)按当前范围读取事项。首页只需要下一件，点开时依靠原事项定位。改期后原事项的位置会变，列表下标不能当身份。系统日历写入与应用内事项的完成状态需要分别观察。

**共同空档依据覆盖范围计算。** [slots.ts](../campus/src/pages/availability/slots.ts)按查询天和忙碌区间产生连续时间与候选起点。[独立版本](../availability.js)只演示同一天的核心规则。没有某个参与人的数据，需要先补充。查不到教室占用不会自动等同于空闲。

## 内容的作者、读者和审核人

- **校园墙**　从[发帖](../campus/src/components/CommunityComposer.vue)到[详情](../campus/src/pages/community/post-detail.vue)和[图片预览](../campus/src/components/media/PostMediaGallery.vue)，图片的展示次序来自用户编排。选图、清晰图读取、上传、内容绑定和撤回是不同操作。验证时既要看顺序，也要看原作者以外的人能否读取。
- **投稿**　[四类投稿入口](../campus/src/repositories/materials/proposal-entry.ts)分别对应校园办事或比赛、学习资源、校园服务和周边。审核端操作时，[服务端](../campus/cloudfunctions/communityApi/lib/material-proposals.js)检查待审状态及预期版本。管理员开着旧表单时，投稿可能已撤回。
- **评价**　[地点讨论](../campus/cloudfunctions/communityApi/lib/material-discussions.js)与[独立店铺服务](../campus/cloudfunctions/communityApi/lib/shops.js)分别演练。品牌相同的两家分店仍按各自记录计分。公开照片、反馈附件和待审投稿具有不同的读取条件。
- **意见反馈**　[反馈单](../campus/cloudfunctions/communityApi/lib/product-feedback.js)与[附件](../campus/cloudfunctions/communityApi/lib/product-feedback-media.js)分别检查访问资格。通知只是定位入口，读原单仍需当前身份获准。

## 小粤的两种责任

一类问题是如何在产品里完成操作，一类问题是学校资料究竟写了什么。前者走[产品指引](../campus/cloudfunctions/communityApi/lib/campus-product-guide.json)，后者可使用[本机问答](../campus/src/pages/assistant/turns.ts)与[可选模型选材](../campus/cloudfunctions/communityApi/lib/campus-agent.js)。[客户端](../campus/src/pages/assistant/agent.ts)重新核对条目及修订号，旧版本不能作为新证据。个人学业问题引导至本人页面。问答所依据的内容和通知产生的待确认草稿各自保留来源。

同一问题还涉及时间顺序。[助手页面](../campus/src/pages/assistant/index.vue)需要识别旧请求返回、用户主动翻看历史和当前输入。点击[首页浮窗](../campus/src/components/FloatingAssistant.vue)不能误发送旧草稿。动作页是否顺滑另看设备录像，接口正确不等于动画清晰。

## 阅读服务器代码

[微信入口](../campus/cloudfunctions/communityApi/index.js)从运行上下文取得调用者身份。分发器把操作送给对应业务模块。公开数据、个人操作和维护动作各有读取与写入条件。数据库适配位于 [db.js](../campus/cloudfunctions/communityApi/lib/db.js)。媒体、订阅和定时工作涉及其他入口，见[云端准备](CLOUD.md)。[测试替身](../campus/cloudfunctions/communityApi/test-support/)使本机可以复查大部分业务决策，外部平台的真实策略和费用仍需另外确认。
