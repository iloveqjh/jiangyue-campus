# 公开工程复验记录

2027-01-01 · [问题清单](REVIEW.md) · [按模块复查](PROJECT_MAP.md) · [安装与浏览器准备](SETUP.md) · [工作日志](WORKLOG.md)

验证对象为公开版应用及其合成工具。环境为 Windows、Node.js 24.22.3、pnpm 10.34.6，早期教务工具演练采用 Python 3.14.10，页面检查用 Playwright 1.62.1 驱动本机 Chromium 内核浏览器。命令中的 `output/` 和工具的临时目录只保存本地证据。

1 月 1 日更新应用测试、微信编译与内存调用。各轮页面实点见[工作日志](WORKLOG.md)。本次另复验两套构建的全部 49 条路由。独立店铺、教务和规模演练仍沿用各自原日期。

## 哪些结论能复现

| 检查 | 记录 | 边界 |
| --- | --- | --- |
| 独立共同空档示例 | 8 项通过，含 2,000 组固定种子的逐分钟对照 | 单个自然日的有效区间、缺失资料和异常输入 |
| 两个实现交叉核对 | 5,016 组输入，445 组资料未知，4,651 段连续空档，22,347 个可选起点，其中 3,043 个偏离查询起点的半小时刻度 | 对照 30、60、90、120 分钟。未验证真实场地占用 |
| 应用与云函数 | 类型检查与 lint 通过，应用 2,188 项、云函数 742 项通过 | 本机自动化，包含替身、工具和协议用例。Vue 与 Sass 旧接口警告均已清零，见[复验记录](VALIDATION.md#warnings) |
| 微信编译 | 主包 1,462,034 B，总计 3,497,038 B，13 项静态检查通过 | 按项目脚本统计，不含项目元数据。相对项目自定 1,500,000 B 上限还有 37,966 B。上传结果以开发者工具为准 |
| 编译后的数据请求 | 80 次请求连接本机内存资料服务。另核对附近入口、7 项服务详情、站点图、拨号和分享调用 | 微信 SDK 使用替身，没有实际拨号、发消息、上传或部署 |
| H5 两种构建 | 普通本机版 196/196，资料演示版 196/196。后者另在四组视口与主题组合内走通书屋评价 | 49 个页面 × 320、390 两档宽度 × 浅深两主题 × 两种配置。从空白存储点首页课表卡到专业列表，检查加载、跳转、图片和横向溢出。缺少必填参数的提示页也可能合格 |
| 独立店铺预览 | 6 组通过，含旧地址、待审与公开照片、分店计分、回复通知、隐藏与申诉、撤评 | 本机模拟服务，浏览器自动操作 |
| 教务数据 | 五份合成 XLS 回读 16/16，导入规则 12/12，2,000 人与 4,000 条排课，另走通 2 人及 18 人导入至登录 | [教务工具](../tools/academic/README.md)产生虚构样本，无真实校方供数 |
| 合成双人页面 | 两套身份首登、重开、甲单独换教室、旧批重投、课表与首页、考试成绩、撤权重开通过 | 双侧 H5 交互与微信静态检查，未使用两个真实微信账号 |
| 账号隔离 | 5,000 个不同绑定，5,000 次其他身份拒读，5,000 次失效会话拒读，另抽 50 人改密和撤权 | 12 个并行任务，本机内存 SQLite，无公网、无云数据库负载。不能据此推算并发在线人数 |

## 动效升级复验

1 月 1 日复查 H5 的连续切换。五项图标各自响应，按压和落点可以分别打断。两种构建、两种宽度和两种主题均从“我的”依次点过五项，只有选中的图标做落点动作。切到减少动态偏好，再点首页时底栏保持静止。浏览器动效检查和微信原生触感、手机帧率分开验收。

首次全路由复验时，每套构建各有 6 项失败。320 × 590 的小粤输入栏压住最后一排快捷问题，发布页拖图后失焦并立即重试会按到空格。修复后两套各 196 项通过，工坊另在四组视口中验证书屋评价。原有连续拖图断言保留，小粤追加键盘缩短和恢复场景。首页用实际字体加载检查离线图标。

五项入口在原路由上切换。按住底栏从首页经过发布，再折回助手。停留在发布上不应切页，松手才进入助手。向上移出应回到原选择。核验不同设备的安全区、软键盘、连续触摸和渲染时间仍需微信实体设备。实现和复用来源见[动效说明](../campus/docs/motion.md)。

## 快速复查

安装方式见 [SETUP.md](SETUP.md)。先在仓库根目录运行以下命令。前三条只需要 Node，最后一条会用到 `campus/` 下安装的 TypeScript。

```sh
node tools/check-open.mjs
node tools/project-map.mjs --check
node --test availability.test.js
node tools/compare-time.mjs
```

接下来都在 `campus/` 目录执行。

```sh
pnpm verify
node scripts/verify-weixin-quality.mjs dist/build/mp-weixin --report ../output/weixin.json
```

[质量命令](../campus/package.json)依次执行类型、lint、两侧测试、云函数导入、微信构建、静态检查和编译后调用。最后一条单独保存包体报告。[静态预算与计数代码](../campus/scripts/verify-weixin-quality.mjs)是数字来源。不同系统、编译器和环境选项可能改变字节数。

<a id="assistant"></a>

## 小粤三轮离线问答

```sh
node scripts/evaluate-assistant-live.mjs --dry-run ../output/assistant.json
```

| 问题 | 预期 | 关键字段 |
| --- | --- | --- |
| 拾光服务点在哪？ | 追问东区还是西区 | `clarify`，同时引用 `dock-e` 与 `dock-w` |
| 西区那个呢？ | 望月楼 307 室 | `answer`，只引用 `dock-w` |
| 青灯书角能借充电宝吗？ | 明确表示原文不足以判断 | `missing`，答案引用为空。可能仍有本地相关条目 |

[评测脚本](../campus/scripts/evaluate-assistant-live.mjs)加载[五份合成原文](../campus/scripts/data/assistant-demo.json)，用模拟的检索词和段落选择运行问答接口，再核对引用与结果。实测三轮通过，6 次模拟交互、0 次网络请求。这个检查验证问答链路和引用，不给真实模型打分。输出还保留 `localText` 与 `localSources`，第二轮的前后差异见 [JY-01](REVIEW.md)。

<a id="local-replay"></a>
## 小粤纯本地复现

历史回答也要一并查看。第一次出现东西区两个同名按钮，核对每个按钮有区分信息。下一轮前新增第三条，返回旧轮仍只有原来两个选项。撤回其中之一后，旧轮只可打开剩下的那条。独立重问可以命中新资料。应用目录下的 `node --test tests/assistant-material-sources.test.mjs` 包含这些回归。

安装好应用依赖后，在仓库根目录运行[复现脚本](../tools/replay-local-answers.mjs)。脚本从五份虚构原文中取四份服务资料，固定时间，直接使用页面的[会话上下文](../campus/src/pages/assistant/conversation.ts)和[多轮回答逻辑](../campus/src/pages/assistant/turns.ts)。它不启用模型、网络、真实账号或数据库。这里验证的是本机回答函数，未覆盖手机上的点击、同步或列表刷新时机。

```sh
node tools/replay-local-answers.mjs --check
```

初次运行 12 项中有 8 项未匹配。下表保留初测和对照。修正[四个问题](REVIEW.md)后，12/12 满足各自的回答与来源条件。此脚本单独计数。另有随应用运行的[回归用例](../campus/tests/assistant-source-selection.test.mjs)。

H5 资料演示版实点了助手整页、首页浮窗、校园查询。浅色 390 与深色 320 各 3 组，共 36 次提问、6 次打开原资料再返回。先问同名服务点，再在本地目录新增同名条目，确认追问只打开原西区条目。接着改问东区、撤下西区重问，最后核对书角借用规则和位置。此处使用合成资料，外部请求 0 次。

| 编号 | 复现条件 | 修复前未匹配数 | 对照 |
| --- | --- | ---: | --- |
| JY-18 | 只有东区资料时明确问西区。分别从新会话进入、从上一轮两处候选继续 | 2 | 西区撤下后只说「西区」，没有误答东区 |
| JY-01 | 给出东、西两处后，分别说「西区那个呢」「西区」「西区呢」「东区那个呢」 | 4 | 原文范围和问题都写「西校区」时能给出 307 室 |
| JY-19 | 第一轮结束后才新增另一处同名西区资料，再选择「西区」 | 1 | 两处西区资料在首轮就已存在时保留两处候选 |
| JY-20 | 询问原文未提及的充电宝借用服务 | 1 | 询问书角地址时能定位松林楼 |

默认输出包含问题、场景、预期、实际文本、来源和 `matches`。追加 `--check` 后，存在待核对项时返回状态码 1，方便修复后逐项对照。命令运行成功只代表生成了报告。即使全部匹配，也要核对措辞、来源和真实页面回跳。

## 浏览器和手工路径

```sh
pnpm build h5
node scripts/verify-h5-routes.cjs dist/build/h5 ../output/routes
pnpm test:academic:synthetic
```

需要[可用的浏览器环境](SETUP.md)。资料演示、独立店铺按[分开构建的方法](SETUP.md#workshop)执行。各次使用新的报告目录。双人脚本会构建两组独立产物，结束后在终端打印证据路径。首页截图从正常操作进入，依次选择人工智能、打开周表、回首页、搜索高数、打开原资料、切至深色小粤并提问 907 候车。

手工验收从解压目录打开 [ACCEPTANCE.html](ACCEPTANCE.html)。模块验收有 18 组，初始都为「未验」。切到「复查问题」可按编号、现象、优先级、备注或复测状态查找。选中条目后可在本机记录「仍可复现」「待环境」或「复测通过」。模块通过不会关闭关联问题。同一问题涉及多个模块时，共用一条复测记录。

导出 JSON 的 `results` 存放模块验收记录，`reviews` 存放问题复测记录。`repositoryState` 对应发布快照，`state` 对应本次手工检查。记录只保存在当前浏览器，切换浏览器、移动文件或清理缓存前请导出。不要把个人备注提交到公开仓库。

本次另用 320 浅色、390 深色、1280 浅色和 1280 深色四组窗口逐一打开 18 组，共 72 次切换。检查问题编号搜索、状态筛选、刷新后保留备注、导出 18 条结果及关联编号。四组均无外部请求和页面脚本异常。

## 反馈截图和消息回跳

在 `campus/` 运行 `node --test tests/product-feedback-preview.test.mjs cloudfunctions/communityApi/test/product-feedback-integration.test.js`。检查首读、转交、单图失效、本机重试、下载中转交及通知去重。

在本机 H5 构建时设置 `VITE_COMMUNITY_BACKEND=local`、`VITE_PRODUCT_FEEDBACK_DEMO=1`。打开「我的 → 意见反馈」，用同学甲提交两张合成截图，补第三张。切同学乙检查自己的列表，再切维护者，验证认领前看不到图片和完整联系方式。认领后查看补图，保存一条处理回复。乙收不到通知，甲的「我的消息」应有一条未读。进入后自动标读，点通知应回到同一反馈、回复和三张图。体验身份仅用于隔离验收。恢复普通构建时去掉体验开关。

## 单独验证身份隔离

在 `campus/` 运行 `pnpm test:academic:synthetic`，用本机服务和合成身份核对个人课表。此次复测从首页和周表各点开一遍课程。脚本等待弹层可操作，再核对甲的 1.5 学分和乙的 0 学分。撤权时让甲保持在已展开分数的页面，等分数收起后再重开。22 张现场截图仅保存在运行机器。

在 `campus/` 先运行小样本。脚本只创建本机临时对象和内存库。较大的样本会占用 CPU，可以按机器条件选择。

```sh
node scripts/verify-student-isolation.mjs 12
node scripts/verify-student-isolation.mjs 5000
```

大样本这次设置 `UV_THREADPOOL_SIZE=12`，脚本自身最多并行 12 项。首次实测用时约 84.9 秒，用时受机器和同时运行的任务影响。[代码](../campus/scripts/verify-student-isolation.mjs)输出每种操作的独立统计。将 5,000 解释为模拟身份总数。没有对任何线上系统施压。

<a id="warnings"></a>
## 警告复验方法和历史基线

JY-08 修复后，分别跑 9 个文件 134 项和全部应用 1,515 项。两次均通过，报告器记录 0 次 Vue 警告。保留了原始测试输出。测试替身补齐复选框、滚动容器和弹层属性，脚本测试在组件中实际挂载并卸载，任务测试等首读完成后再模拟提交。

JY-08 的数据来自 2026-12-21 的 Windows 本机运行。前端 1,510 项均通过。按 Node 测试事件中的文件名归类，共 9 个文件、488 次 Vue 警告。一次挂载可能多次发出同一条提示，次数不能用作故障数。下表显示修复前的分布。

| 文件 | 次数 | 提示 |
| --- | ---: | --- |
| [completion-media-editor.test.mjs](../campus/tests/completion-media-editor.test.mjs) | 348 | checkbox × 174、checkbox-group × 174 |
| [task-panel-privacy.test.mjs](../campus/tests/task-panel-privacy.test.mjs) | 52 | onMounted × 26、onBeforeUnmount × 26 |
| [personal-agenda.test.mjs](../campus/tests/personal-agenda.test.mjs) | 28 | onMounted × 14、onBeforeUnmount × 14 |
| [material-bus-lifecycle.test.mjs](../campus/tests/material-bus-lifecycle.test.mjs) | 16 | onMounted × 16 |
| [unified-campus-query.test.mjs](../campus/tests/unified-campus-query.test.mjs) | 15 | onMounted × 15 |
| [shop-wall-links.test.mjs](../campus/tests/shop-wall-links.test.mjs) | 11 | scroll-view × 5、Extraneous non-props attributes × 6 |
| [home-preferences.test.mjs](../campus/tests/home-preferences.test.mjs) | 7 | onMounted × 4、onBeforeUnmount × 3 |
| [wall-student-journeys.test.mjs](../campus/tests/wall-student-journeys.test.mjs) | 6 | onMounted × 3、onBeforeUnmount × 3 |
| [campus-query-routing.test.mjs](../campus/tests/campus-query-routing.test.mjs) | 5 | onMounted × 5 |

在 `campus/` 运行下面两条命令。第一条创建本地输出目录。第二条保留原测试输出，另用[诊断报告器](../tools/vue-warnings.mjs)汇总到 `../output/vue-warnings.json`。可将最后的通配符替换为单个文件路径。

```sh
node -e "require('node:fs').mkdirSync('../output',{recursive:true})"
node --test --experimental-strip-types --test-reporter=spec --test-reporter-destination=stdout --test-reporter=../tools/vue-warnings.mjs --test-reporter-destination=../output/vue-warnings.json "tests/*.test.mjs"
```

JY-09 原始计数已校正。每次编译有 4 条警告和 4 条说明链接，完整验证编译两次微信。锁定的 Uni 插件走旧 Sass 接口。现在仅将 Wot 组件单独引用相邻样式文件的路径切到 [Sass 文件接口](https://sass-lang.com/documentation/breaking-changes/legacy-js-api/)，其余样式交回原编译流程。

重跑 `pnpm verify` 和 `pnpm build:h5`，检查两端旧接口警告均为 0。运行 [插件测试](../campus/tests/wot-styles.test.mjs)确认能跟踪依赖且复合样式保持原样。逐一对照微信 617 个文件，H5 去掉组件作用域编号差异后比较 66 份样式。用浏览器在 320 和 390 宽、深浅色各点一次首次弹窗，确认字体加载、按钮响应并重开。

## 恢复与复查

2026-12-22 使用 [0259a740](https://github.com/iloveqjh/jiangyue-campus/tree/0259a740a5d52b283ea31379f8f0b63be35e9720) 单独还原。默认 H5 重新编译的 219 个文件逐字节相同。微信 616 个运行文件中 611 个逐字节相同，余下 5 个涉及 4 组生成的组件标识。逐一核对 WXML 的标识与发布页的对应引用后，未发现其他变化。保留原始比较结果，不能把不同构建声称为同一份二进制包。

现场复验可按以下方式减少重复操作。

1. 同一次冷启动，先看小粤静态头像和第一次动画，切换浅深色，弹出真键盘输入。打开「我的日程」，建一条 5 分钟后的临时事项。分别记录系统日历是否写入和到点是否通知。
2. 用同一设备、同一旧帖分开记录首次加载、缓存与回看。再从发布入口拖动第九张到第一张，检查发布、重开和预览顺序。只在隔离环境用获准的测试图片。
3. 将身份与照片权限检查放在隔离环境。教务只用已批准的样例，关键信息用编号代替。独立记录云端消息写入、未读变化和回到原资料的结果。不要在公开问题里贴个人截图。

使用 Git 克隆时，在干净工作区的 `campus/` 运行 `pnpm inventory --verify`。它按 Git 对象逐字节核对应用文件，遇到换行转换或未提交变更会退出。ZIP 没有 Git 历史，可直接使用根目录的 `node tools/check-open.mjs`。公开版不携带个人数据、正式访问凭据、内部验收原件或云端运行状态。

**仍需现场验收**　微信原生权限、软键盘、相册、日历、动作画质、真机加载速度、实际上传体积、消息到达、真实存储读权、教务数据与容量费用。按[逐条问题](REVIEW.md)保留证据后关闭。
