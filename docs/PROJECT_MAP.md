# 从学生入口查到实现

[项目首页](../README.md) · [运行方法](SETUP.md) · [实测记录](VALIDATION.md) · [下载后打开交互验收表](ACCEPTANCE.html)

共 18 组、49 条页面路由。下表按主职责分组，图片、权限和公共层横跨多页。每组的预期行为供复验使用，实际跑过的项目单独记录。部分路由需要上游页面传入条目编号，直接打开只能验证空状态。

| 模块 | 配置 | 页面 | 从哪里进 |
| --- | --- | ---: | --- |
| [01 首页与快捷入口](#home) | 本地 | 1 | 首页 → 课表卡、最近要做、更多 |
| [02 学生账号与教务](#student) | 合成教务 | 6 | 合成账号演练 → 登录 → 本人课表与学业中心 |
| [03 课表与调停](#timetable) | 本地 | 4 | 首页 → 课表 → 某日课程 → 调整本次 |
| [04 校历、日程与签到](#agenda) | 本地 | 3 | 首页 → 校历、每日签到，或我的 → 我的日程 |
| [05 共同空档与教室](#time) | 本地 | 2 | 课表 → 查共同空档，或发布活动 → 邀同学填报 |
| [06 校园、发布与评论](#wall) | 本地 | 5 | 发布 → 动态、求助、失物、任务、活动 → 校园 |
| [07 任务、举报与回收](#rules) | 按开关 | 3 | 帖子详情 → 更多，或我的 → 我的任务、回收站 |
| [08 个人中心与隐私](#profile) | 本地 | 4 | 我的 → 完善资料、我的内容、数据与隐私 |
| [09 消息与意见反馈](#inbox) | 模拟后端 | 2 | 我的 → 意见反馈、我的消息 |
| [10 服务、事务与周边](#services) | 资料演示 | 6 | 首页 → 校园服务、学生事务、江粤周边 |
| [11 学习资源](#courses) | 本地 | 1 | 首页 → 学习资源 → 搜高数 |
| [12 资料收录与审核](#materials) | 资料演示 | 4 | 目录 → 推荐资料 → 我的投稿，维护者 → 待审核推荐 |
| [13 店铺与评价](#shops) | 店铺预览 | 4 | 独立店铺预览服务 → 门店详情 → 写评价、我的评价、评价处理 |
| [14 小粤、查询与动效](#assistant) | 本地 | 4 | 助手 → 查询或提问 → 来源，或助手动作 |
| [15 图片与存储](#media) | 模拟后端 | 0 | 校园墙九图、投稿、评价、反馈截图 |
| [16 应用与云端公共层](#shared) | 模拟后端 | 0 | 应用入口 → 存储与路由 → 云函数分发 |
| [17 构建、验收与交付](#delivery) | 工程 | 0 | 仓库根目录 → campus → pnpm verify |
| [18 文档与历史证据](#history) | 工程 | 0 | README → AI 导读 → 工作日志 → 复验记录 |

<a id="home"></a>

## 01 首页与快捷入口

**本地**　首页 → 课表卡、最近要做、更多

从未选专业的首页点「选择专业」，选好后回首页。把七个常用工具中的一项换成「我的日程」，保存重开，再完成一条日程。

**预期**　首次打开可直接查资料，点击课表卡一步到专业列表。选好后首页与周表一致，重开后课表和工具顺序保留。首页只出现一条最近事项，完成后收起或顺延，改期后仍能直达原事项。

**实现**　[index.vue](../campus/src/pages/index.vue) · [home-preferences.ts](../campus/src/stores/home-preferences.ts)

**复查**　[verify-h5-routes.cjs](../campus/scripts/verify-h5-routes.cjs) · [home-preferences.test.mjs](../campus/tests/home-preferences.test.mjs) · [personal-agenda.test.mjs](../campus/tests/personal-agenda.test.mjs)

**[问题记录](REVIEW.md)**　JY-07

| 页面 | 路由 |
| --- | --- |
| [底栏 · 江粤校园](../campus/src/pages/index.vue) | `pages/index` |

<a id="student"></a>

## 02 学生账号与教务

**合成教务**　合成账号演练 → 登录 → 本人课表与学业中心

默认本机先核对登录前的演示提示、免登录入口。三月从学业中心选一天打开本机课表，再绑定虚构演示身份对照日期。另用两套合成身份查看课表、考试和成绩。学业中心手选一天，进入考试页后跨日返回，再回到今天。核对退出前的社区归属提示，退出后再查看本机反馈。最后撤销一套资格。

**预期**　手选日期保留，学期外无错误的教学周。待考场次按今天计算。本人入口只读当前身份，单独改教室不影响同班同学。退出校园账号后本机社区身份仍保留。撤权后不再显示旧课表或分数。

**实现**　[index.vue](../campus/src/pages/account/index.vue) · [index.vue](../campus/src/pages/academic/index.vue) · [campus-account.ts](../campus/src/stores/campus-account.ts) · [student-account.js](../campus/cloudfunctions/communityApi/lib/student-account.js)

**复查**　[account-recovery-help.test.mjs](../campus/tests/account-recovery-help.test.mjs) · [campus-account-page.test.mjs](../campus/tests/campus-account-page.test.mjs) · [home-login-guide.test.mjs](../campus/tests/home-login-guide.test.mjs) · [academic-timetable-pages.test.mjs](../campus/tests/academic-timetable-pages.test.mjs) · [student-account.test.js](../campus/cloudfunctions/communityApi/test/student-account.test.js) · [verify-academic-synthetic.mjs](../campus/scripts/verify-academic-synthetic.mjs)

**[问题记录](REVIEW.md)**　JY-05 · JY-14 · JY-15

| 页面 | 路由 |
| --- | --- |
| [江粤校园账号](../campus/src/pages/account/index.vue) | `pages/account/index` |
| [学生账号管理](../campus/src/pages/account/manage.vue) | `pages/account/manage` |
| [学业中心](../campus/src/pages/academic/index.vue) | `pages/academic/index` |
| [学生认证](../campus/src/pages/academic/identity.vue) | `pages/academic/identity` |
| [考试安排](../campus/src/pages/academic/exams.vue) | `pages/academic/exams` |
| [考试成绩](../campus/src/pages/academic/grades.vue) | `pages/academic/grades` |

<a id="timetable"></a>

## 03 课表与调停

**本地**　首页 → 课表 → 某日课程 → 调整本次

多组专业先预览，取消后再选组保存。仅移动一节，再停一次、撤销，检查首页下一节及相邻周。从周日及调休补课日分别新增个人课。

**预期**　预览不落盘，确认后首页与周表同时更新。临时变更不改模板，不牵连同名课或另一周。日视图新增按当天教学星期预填，可以修改，确认后才保存。

**实现**　[index.vue](../campus/src/pages/timetable/index.vue) · [TimetableSetup.vue](../campus/src/pages/timetable/TimetableSetup.vue) · [course-edit.vue](../campus/src/pages/timetable/course-edit.vue) · [occurrence-edit.vue](../campus/src/pages/timetable/occurrence-edit.vue) · [timetable.ts](../campus/src/stores/timetable.ts)

**复查**　[timetable-groups.test.mjs](../campus/tests/timetable-groups.test.mjs) · [course-detail-occurrence.test.mjs](../campus/tests/course-detail-occurrence.test.mjs) · [assistant-task-destinations.test.mjs](../campus/tests/assistant-task-destinations.test.mjs) · [unified-personal-timetable.test.mjs](../campus/tests/unified-personal-timetable.test.mjs)

**[问题记录](REVIEW.md)**　JY-05 · JY-07 · JY-15

| 页面 | 路由 |
| --- | --- |
| [我的课表](../campus/src/pages/timetable/index.vue) | `pages/timetable/index` |
| [编辑课程](../campus/src/pages/timetable/course-edit.vue) | `pages/timetable/course-edit` |
| [调整本次课程](../campus/src/pages/timetable/occurrence-edit.vue) | `pages/timetable/occurrence-edit` |
| [我的课表](../campus/src/pages/academic/timetable.vue) | `pages/academic/timetable` |

<a id="agenda"></a>

## 04 校历、日程与签到

**本地**　首页 → 校历、每日签到，或我的 → 我的日程

从十二月点元旦进当天日程，返回原月，改期或完成事项。在校历查看一月集中考试，再打开当天课表。

**预期**　跨年选日和返回位置正确。集中考试有来源，普通课停课单独标为课表补充规则。重复签到不累计，修改日程后首页能跟着更新。

**实现**　[index.vue](../campus/src/pages/calendar/index.vue) · [calendar.ts](../campus/src/data/calendar.ts) · [index.vue](../campus/src/pages/agenda/index.vue) · [spark.vue](../campus/src/pages/academic/spark.vue)

**复查**　[personal-agenda.test.mjs](../campus/tests/personal-agenda.test.mjs) · [academic-schedule.test.mjs](../campus/tests/academic-schedule.test.mjs)

**[问题记录](REVIEW.md)**　JY-02

| 页面 | 路由 |
| --- | --- |
| [校历](../campus/src/pages/calendar/index.vue) | `pages/calendar/index` |
| [我的日程](../campus/src/pages/agenda/index.vue) | `pages/agenda/index` |
| [校园火花](../campus/src/pages/academic/spark.vue) | `pages/academic/spark` |

<a id="time"></a>

## 05 共同空档与教室

**本地**　课表 → 查共同空档，或发布活动 → 邀同学填报

晚上先从首页打开共同空档，再从课表选当天进入。先看模拟班组，退出再邀请同学填报。试改答、到点截止和重开。在成员答复中选一小时，查教室再返回，加入日程先取消再保存。

**预期**　默认范围已过时查次日，手选或传入的日期保留。示例不覆盖实际日期。过时不能新建，截止还可回看汇总。先列连续空档，再展开候选起点。资料缺失不推断班组或教室有空。与本机调课重叠时，预填页先提醒。改时后核对新开始时刻，切全天再切回仍是所选时间。日程由本人确认后才保存，备注保留原时段。

**实现**　[index.vue](../campus/src/pages/availability/index.vue) · [slots.ts](../campus/src/pages/availability/slots.ts) · [VotePanel.vue](../campus/src/pages/availability/VotePanel.vue) · [poll.ts](../campus/src/pages/availability/poll.ts) · [index.vue](../campus/src/pages/agenda/index.vue) · [index.vue](../campus/src/pages/rooms/index.vue)

**复查**　[availability-planning.test.mjs](../campus/tests/availability-planning.test.mjs) · [personal-agenda.test.mjs](../campus/tests/personal-agenda.test.mjs) · [compare-time.mjs](../tools/compare-time.mjs)

**[问题记录](REVIEW.md)**　JY-05

| 页面 | 路由 |
| --- | --- |
| [空教室](../campus/src/pages/rooms/index.vue) | `pages/rooms/index` |
| [共同空档](../campus/src/pages/availability/index.vue) | `pages/availability/index` |

<a id="wall"></a>

## 06 校园、发布与评论

**本地**　发布 → 动态、求助、失物、任务、活动 → 校园

发九张不同图，把末张移到首位，重开后翻到最后，再回校园墙。保存寻物帖，核对详情和我的发布。尝试私密回复并收起重开。再从两门课先后发起提问，未发草稿分别尝试保留原课和更改关联。

**预期**　发布顺序与九宫格、全屏浏览一致。右键拖动或窗口失焦不改顺序，回到列表不丢图，没有重复帖子。本机帖写明同学不可见，私密回复没选到人时不能发送，重开仍可继续选人。课程关联仅在确认后更改，重开仍保留原文。

**实现**　[campus.vue](../campus/src/pages/campus.vue) · [CommunityComposer.vue](../campus/src/components/CommunityComposer.vue) · [publish.vue](../campus/src/pages/publish.vue) · [PostPhotoGrid.vue](../campus/src/components/media/PostPhotoGrid.vue) · [post-detail.vue](../campus/src/pages/community/post-detail.vue)

**复查**　[community-media-editor.test.mjs](../campus/tests/community-media-editor.test.mjs) · [verify-h5-routes.cjs](../campus/scripts/verify-h5-routes.cjs) · [community-private-ui.test.mjs](../campus/tests/community-private-ui.test.mjs) · [community-channel-navigation.test.mjs](../campus/tests/community-channel-navigation.test.mjs) · [wall-student-journeys.test.mjs](../campus/tests/wall-student-journeys.test.mjs)

**[问题记录](REVIEW.md)**　JY-04 · JY-07

| 页面 | 路由 |
| --- | --- |
| [底栏 · 校园](../campus/src/pages/campus.vue) | `pages/campus` |
| [底栏 · 发布](../campus/src/pages/publish.vue) | `pages/publish` |
| [帖子详情](../campus/src/pages/community/post-detail.vue) | `pages/community/post-detail` |
| [相关讨论](../campus/src/pages/community/context.vue) | `pages/community/context` |
| [编辑帖子](../campus/src/pages/community/post-edit.vue) | `pages/community/post-edit` |

<a id="rules"></a>

## 07 任务、举报与回收

**按开关**　帖子详情 → 更多，或我的 → 我的任务、回收站

重开帖子管理和举报，先保留再确认取消一条任务，重开后再看列表。用合成双身份提交申请后立即重进详情。试点开启时再做归档、回收、恢复。

**预期**　二级操作能正常选中。取消前只提示当前后果，「保留任务」不更改状态。申请回执到达后当前详情自动补读，换人后旧入口不显示新联系方式。状态变化在详情和列表一致，回收后旧入口不展示已撤下内容。

**实现**　[TaskPanel.vue](../campus/src/pages/community/components/TaskPanel.vue) · [moderation.vue](../campus/src/pages/community/moderation.vue) · [recycle.js](../campus/cloudfunctions/communityApi/lib/recycle.js)

**复查**　[task-panel-privacy.test.mjs](../campus/tests/task-panel-privacy.test.mjs) · [community-lifecycle.test.mjs](../campus/tests/community-lifecycle.test.mjs)

**[问题记录](REVIEW.md)**　JY-06

| 页面 | 路由 |
| --- | --- |
| [我的任务](../campus/src/pages/community/my-tasks.vue) | `pages/community/my-tasks` |
| [我的回收站](../campus/src/pages/community/recycle.vue) | `pages/community/recycle` |
| [举报处理](../campus/src/pages/community/moderation.vue) | `pages/community/moderation` |

<a id="profile"></a>

## 08 个人中心与隐私

**本地**　我的 → 完善资料、我的内容、数据与隐私

选择头像前核对资料展示范围，编辑昵称后重新打开。只在隔离的测试身份下存一份带截图的反馈。到数据与隐私核对删除范围，试取消、确认、重开和重新开通。

**预期**　本机资料不会发给其他同学，社区昵称不影响课表。取消编辑保留原头像和昵称。取消不删除。确认后本机普通反馈及截图清除，独立演示保留。消息和反馈均指向开通入口，另一账号看不到原用户资料。

**实现**　[profile.vue](../campus/src/pages/profile.vue) · [edit.vue](../campus/src/pages/profile/edit.vue) · [data.vue](../campus/src/pages/profile/data.vue) · [privacy.js](../campus/cloudfunctions/communityApi/lib/privacy.js)

**复查**　[community-required-profile-page.test.mjs](../campus/tests/community-required-profile-page.test.mjs) · [profile-inbox-entry.test.mjs](../campus/tests/profile-inbox-entry.test.mjs) · [own-data-deletion.test.mjs](../campus/tests/own-data-deletion.test.mjs) · [privacy.test.js](../campus/cloudfunctions/communityApi/test/privacy.test.js)

**[问题记录](REVIEW.md)**　JY-05 · JY-06

| 页面 | 路由 |
| --- | --- |
| [底栏 · 我的](../campus/src/pages/profile.vue) | `pages/profile` |
| [编辑资料](../campus/src/pages/profile/edit.vue) | `pages/profile/edit` |
| [我的内容](../campus/src/pages/profile/content.vue) | `pages/profile/content` |
| [我的社区数据](../campus/src/pages/profile/data.vue) | `pages/profile/data` |

<a id="inbox"></a>

## 09 消息与意见反馈

**模拟后端**　我的 → 意见反馈、我的消息

用合成存储模拟空间写满，释放后重试保存反馈并重开。再在角色演示中让同学甲带截图反馈，维护者回复。由红点进原单，再用同学乙打开同一编号。

**预期**　默认仅存本机。重试后只有一张单，旧稿不再出现，另一窗口的新稿保留。角色演示中作者能查看回复并回到原单，已读提示随之更新。其他同学看不到反馈和截图。

**实现**　[messages.vue](../campus/src/pages/messages.vue) · [index.vue](../campus/src/pages/feedback/index.vue) · [product-feedback.js](../campus/cloudfunctions/communityApi/lib/product-feedback.js)

**复查**　[product-feedback-pages.test.mjs](../campus/tests/product-feedback-pages.test.mjs) · [product-feedback-retry.test.mjs](../campus/tests/product-feedback-retry.test.mjs) · [product-feedback-integration.test.js](../campus/cloudfunctions/communityApi/test/product-feedback-integration.test.js)

**[问题记录](REVIEW.md)**　JY-06

| 页面 | 路由 |
| --- | --- |
| [消息](../campus/src/pages/messages.vue) | `pages/messages` |
| [意见反馈](../campus/src/pages/feedback/index.vue) | `pages/feedback/index` |

<a id="services"></a>

## 10 服务、事务与周边

**资料演示**　首页 → 校园服务、学生事务、江粤周边

默认本机先搜索图书馆，切换到资料纠错，再取消选择。看 907 候车图示，关图返回。另开资料演示，从目录和查询分别进入校园书屋，查看其他周边去处后返回。再给书屋评价，换人查看，最后由作者撤回。

**预期**　纠错前能看出是否可提交，切换时保留关键词和分类。图示可退出，列表定位保留。从周边目录返回一次可回原入口，查询词保留。书屋评价跨刷新可见，只有原作者能撤回自己的评价。

**实现**　[ShopReviews.vue](../campus/src/pages/nearby/ShopReviews.vue) · [index.vue](../campus/src/pages/services/index.vue) · [index.vue](../campus/src/pages/student-affairs/index.vue) · [detail.vue](../campus/src/pages/nearby/detail.vue)

**复查**　[campus-services.test.mjs](../campus/tests/campus-services.test.mjs) · [nearby.test.mjs](../campus/tests/nearby.test.mjs) · [shop-directory-pages.test.mjs](../campus/tests/shop-directory-pages.test.mjs) · [verify-h5-routes.cjs](../campus/scripts/verify-h5-routes.cjs)

**[问题记录](REVIEW.md)**　JY-10 · JY-11 · JY-13

| 页面 | 路由 |
| --- | --- |
| [校园服务](../campus/src/pages/services/index.vue) | `pages/services/index` |
| [服务详情](../campus/src/pages/services/detail.vue) | `pages/services/detail` |
| [学生事务](../campus/src/pages/student-affairs/index.vue) | `pages/student-affairs/index` |
| [事务详情](../campus/src/pages/student-affairs/detail.vue) | `pages/student-affairs/detail` |
| [江粤周边](../campus/src/pages/nearby/index.vue) | `pages/nearby/index` |
| [周边详情](../campus/src/pages/nearby/detail.vue) | `pages/nearby/detail` |

<a id="courses"></a>

## 11 学习资源

**本地**　首页 → 学习资源 → 搜高数

进入课程资料后回目录，搜索尚未收录的教材。试取消选课，或进入讨论写求助稿。

**预期**　别名可检索，回退保留关键词，点击来源进入正确条目。未收录的课程可进入讨论，没排课时可求助。失效链接不代选课程。待审核内容不出现在公开结果。

**实现**　[index.vue](../campus/src/pages/course-resources/index.vue) · [CourseDiscussionAction.vue](../campus/src/pages/course-resources/CourseDiscussionAction.vue) · [course-resources.ts](../campus/src/data/course-resources.ts) · [course-resource-catalog.js](../campus/cloudfunctions/communityApi/lib/course-resource-catalog.js)

**复查**　[course-resource-pages.test.mjs](../campus/tests/course-resource-pages.test.mjs) · [course-resources.test.mjs](../campus/tests/course-resources.test.mjs)

**[问题记录](REVIEW.md)**　JY-17

| 页面 | 路由 |
| --- | --- |
| [学习资源](../campus/src/pages/course-resources/index.vue) | `pages/course-resources/index` |

<a id="materials"></a>

## 12 资料收录与审核

**资料演示**　目录 → 推荐资料 → 我的投稿，维护者 → 待审核推荐

先试缺公开来源的学习资料，再试无官网地点。退回后修改重投，试保留原草稿，再核对是否一同公开照片。

**预期**　比赛、资源与地点使用各自字段。修改后重投只带回文字，原回执保留。审核通过后可查看资料状态，撤下后旧链接会提示。待审照片限投稿者和审核者，发布后可见，撤回后不可见。

**实现**　[propose.vue](../campus/src/pages/materials/propose.vue) · [manage.vue](../campus/src/pages/materials/manage.vue) · [material-proposals.js](../campus/cloudfunctions/communityApi/lib/material-proposals.js)

**复查**　[material-proposal-pages.test.mjs](../campus/tests/material-proposal-pages.test.mjs) · [material-proposals.test.js](../campus/cloudfunctions/communityApi/test/material-proposals.test.js)

**[问题记录](REVIEW.md)**　JY-06

| 页面 | 路由 |
| --- | --- |
| [资料维护](../campus/src/pages/materials/manage.vue) | `pages/materials/manage` |
| [私密资料纠错](../campus/src/pages/materials/feedback.vue) | `pages/materials/feedback` |
| [推荐资料](../campus/src/pages/materials/propose.vue) | `pages/materials/propose` |
| [写评论](../campus/src/pages/materials/discuss.vue) | `pages/materials/discuss` |

<a id="shops"></a>

## 13 店铺与评价

**店铺预览**　独立店铺预览服务 → 门店详情 → 写评价、我的评价、评价处理

检查旧链接、照片顺序、消息定位和列表翻页。编辑中去「我的评价」撤回，再返回重写。

**预期**　无效入口有结束状态，翻页失败保留已加载数据。撤评后评分和消息更新，旧稿只能复制，重写从空白开始。旧回复和举报不会发送到已变更的评价，未发文字可复制。

**实现**　[detail.vue](../campus/src/pages/shops/detail.vue) · [manage.vue](../campus/src/pages/shops/manage.vue) · [shops.js](../campus/cloudfunctions/communityApi/lib/shops.js)

**复查**　[shops.test.js](../campus/cloudfunctions/communityApi/test/shops.test.js) · [shop-review-pages.test.mjs](../campus/tests/shop-review-pages.test.mjs) · [verify-shops-preview.cjs](../campus/scripts/verify-shops-preview.cjs) · [verify-shop-capacity-h5.cjs](../campus/scripts/verify-shop-capacity-h5.cjs)

**[问题记录](REVIEW.md)**　JY-06 · JY-13

| 页面 | 路由 |
| --- | --- |
| [校园探店](../campus/src/pages/shops/index.vue) | `pages/shops/index` |
| [门店详情](../campus/src/pages/shops/detail.vue) | `pages/shops/detail` |
| [我的评价](../campus/src/pages/shops/mine.vue) | `pages/shops/mine` |
| [评价处理](../campus/src/pages/shops/manage.vue) | `pages/shops/manage` |

<a id="assistant"></a>

## 14 小粤、查询与动效

**本地**　助手 → 查询或提问 → 来源，或助手动作

问 907 候车点、票价和返程，打开原资料再返回。换问图书馆，追问周末和预约。只说京东再选驿站，问代领后换食堂早餐。问下一节课，再改问室友的课。试慢加载、连点和通知草稿。输入半句后缩短可视高度，再恢复。去我的开启减少动态效果后再试。

**预期**　候车点能回到原资料，区分去程与返校，线路时段不能代替本站到站时刻。资料不足时直说，资料改版后旧轮提示重问，过期版本不能当成证据。通知整理止于草稿，动作不代发消息。快捷问题不被输入栏挡住。切换时保留输入内容，关闭动效后状态仍可辨认。

**实现**　[index.vue](../campus/src/pages/assistant/index.vue) · [turns.ts](../campus/src/pages/assistant/turns.ts) · [campus-scope.ts](../campus/src/pages/assistant/campus-scope.ts) · [service-capability.ts](../campus/src/pages/assistant/service-capability.ts) · [product-guide.ts](../campus/src/pages/assistant/product-guide.ts) · [boarding.ts](../campus/src/pages/assistant/boarding.ts) · [campus-area.mjs](../campus/cloudfunctions/communityApi/lib/campus-area.mjs) · [agent.ts](../campus/src/pages/assistant/agent.ts) · [index.vue](../campus/src/pages/assistant-motion/index.vue) · [campus-agent.js](../campus/cloudfunctions/communityApi/lib/campus-agent.js)

**复查**　[assistant-request-scope.test.mjs](../campus/tests/assistant-request-scope.test.mjs) · [assistant-product-follow-up.test.mjs](../campus/tests/assistant-product-follow-up.test.mjs) · [assistant-product-operations.test.mjs](../campus/tests/assistant-product-operations.test.mjs) · [assistant-academic-guidance.test.mjs](../campus/tests/assistant-academic-guidance.test.mjs) · [campus-boarding.test.mjs](../campus/tests/campus-boarding.test.mjs) · [assistant-service-dialogue.test.mjs](../campus/tests/assistant-service-dialogue.test.mjs) · [unified-campus-query.test.mjs](../campus/tests/unified-campus-query.test.mjs) · [assistant-material-sources.test.mjs](../campus/tests/assistant-material-sources.test.mjs) · [assistant-source-selection.test.mjs](../campus/tests/assistant-source-selection.test.mjs) · [assistant-cloud-reading.test.mjs](../campus/tests/assistant-cloud-reading.test.mjs) · [evaluate-assistant-live.mjs](../campus/scripts/evaluate-assistant-live.mjs) · [replay-local-answers.mjs](../tools/replay-local-answers.mjs) · [verify-h5-routes.cjs](../campus/scripts/verify-h5-routes.cjs)

**[问题记录](REVIEW.md)**　JY-18 · JY-01 · JY-19 · JY-20 · JY-03 · JY-10 · JY-11 · JY-12 · JY-16

| 页面 | 路由 |
| --- | --- |
| [底栏 · 小粤](../campus/src/pages/assistant/index.vue) | `pages/assistant/index` |
| [校园查询](../campus/src/pages/assistant/query.vue) | `pages/assistant/query` |
| [小粤动作](../campus/src/pages/assistant-motion/index.vue) | `pages/assistant-motion/index` |
| [查校园资料](../campus/src/pages/search/index.vue) | `pages/search/index` |

<a id="media"></a>

## 15 图片与存储

**模拟后端**　校园墙九图、投稿、评价、反馈截图

检查删除后旧入口，重复提交与照片归属，再区分缩略图和清晰图的耗时。拖动第三张到第一张，失焦后立刻再拖。用合成进度回执与单张失败验证改序、重试与撤销。

**预期**　缩略图和大图各按自身权限读取。重试不重复绑定，撤下后旧引用不能继续取得图片。中断后能马上再拖，上传进度不会打断持图。已成功的图片不重传。

**实现**　[PostMediaGallery.vue](../campus/src/components/media/PostMediaGallery.vue) · [upload.ts](../campus/src/services/media/upload.ts) · [runtime.js](../campus/cloudfunctions/communityApi/lib/media/runtime.js) · [PostPhotoGrid.vue](../campus/src/components/media/PostPhotoGrid.vue) · [FeedbackPictures.vue](../campus/src/pages/feedback/FeedbackPictures.vue)

**复查**　[media-cloud.test.mjs](../campus/tests/media-cloud.test.mjs) · [media-runtime.test.js](../campus/cloudfunctions/communityApi/test/media-runtime.test.js) · [completion-media-editor.test.mjs](../campus/tests/completion-media-editor.test.mjs) · [resource-motion.test.mjs](../campus/tests/resource-motion.test.mjs)

**[问题记录](REVIEW.md)**　JY-04 · JY-06

<a id="shared"></a>

## 16 应用与云端公共层

**模拟后端**　应用入口 → 存储与路由 → 云函数分发

用隔离身份检查切号、过期回包、权限、重试不重复写和存储一致性。从首页按住底栏，经过发布后折回助手松手。再拖出底栏取消，最后从代码入口跳转。

**预期**　不同身份的状态互不覆盖，较早的响应不能覆盖新会话。重复请求不产生第二条写入。经过入口不触发业务，松手只进最终页。取消不消耗草稿和红点，代码跳转后高亮跟随实际路由。

**实现**　[App.vue](../campus/src/App.vue) · [runtime.ts](../campus/src/repositories/community/runtime.ts) · [api.js](../campus/cloudfunctions/communityApi/lib/api.js) · [index.js](../campus/src/custom-tab-bar/index.js) · [dock.wxs](../campus/src/custom-tab-bar/dock.wxs) · [dock-h5.ts](../campus/src/utils/dock-h5.ts) · [motion.ts](../campus/src/utils/motion.ts)

**复查**　[student-account.test.js](../campus/cloudfunctions/communityApi/test/student-account.test.js) · [verify-student-isolation.mjs](../campus/scripts/verify-student-isolation.mjs) · [navigation-motion.test.mjs](../campus/tests/navigation-motion.test.mjs) · [verify-tabbar.mjs](../campus/scripts/verify-tabbar.mjs)

**[问题记录](REVIEW.md)**　JY-05 · JY-06 · JY-08

<a id="delivery"></a>

## 17 构建、验收与交付

**工程**　仓库根目录 → campus → pnpm verify

在全新目录安装锁定依赖并执行验证，在 Git 克隆中另跑 pnpm inventory --verify。

**预期**　安装可复现，应用测试、云函数测试、微信编译、静态检查和编译后请求都通过。

**实现**　[package.json](../campus/package.json) · [acceptance-inventory.mjs](../campus/scripts/acceptance-inventory.mjs) · [verify-weixin-quality.mjs](../campus/scripts/verify-weixin-quality.mjs)

**复查**　[acceptance-inventory.test.mjs](../campus/tests/acceptance-inventory.test.mjs) · [verify-weixin-cloud-build.mjs](../campus/scripts/verify-weixin-cloud-build.mjs)

**[问题记录](REVIEW.md)**　JY-07 · JY-08 · JY-09 · JY-14 · JY-15 · JY-16

<a id="history"></a>

## 18 文档与历史证据

**工程**　README → AI 导读 → 工作日志 → 复验记录

选一条产品描述，沿链接检查实现和测试，再运行对应命令。

**预期**　README、AI 导读、页面索引和复验记录能互相查证。每个数值说明版本、配置和测试边界。

**实现**　[README.md](../README.md) · [AI_CONTEXT.md](../AI_CONTEXT.md) · [WORKLOG.md](../docs/WORKLOG.md) · [VALIDATION.md](../docs/VALIDATION.md)

**复查**　[project-map.mjs](../tools/project-map.mjs) · [check-open.mjs](../tools/check-open.mjs)

**[问题记录](REVIEW.md)**　JY-14 · JY-17

页面由 [pages.json](../campus/src/pages.json) 读取，复验说明由 [acceptance.json](../tools/acceptance.json) 提供。修改后在仓库根目录运行 `node tools/project-map.mjs`。
