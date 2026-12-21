# 订阅通知接入记录

**当前部署边界：** 此文保留业务接线阶段的记录；后续已补独立 `worker.js` 与 `lib/platform/worker.js` 可信验证、作用域凭据、去重和检查点。原文“verifyTrigger 必须由部署方实现”不表示当前缺少本地实现；真实 Timer/运行时映射、仅内部权限与实际部署仍待验证。最新状态见 [云对接核对](../../../../../docs/CLOUD.md)。

本模块把已有意愿/Outbox与现有站内通知、账户代际和任务权限接起来，不新增映射表、消息中间件或服务。默认空模板和停发。以下为应用入口和服务层的配合方式。

## 根接线

1. index在现有createDatabase之后调用readSubscriptionConfig()，取createWechatSubscriptionSender({...config})。只有sender.configured才允许config.enabled和dispatchEnabled进入启用状态。传send:sender.send、listDue:createDueQuery(rawDb)给createSubscriptionIntegration(db,config)。不修改1.0.4 moderation。
2. api.actions合入subscriptions.actions；root把实例传给tasks/privacy。prepareSubscription、recordSubscription、revokeSubscription、getSubscriptionStatus仍由正常路由可信微信身份派生user，没有客户端OpenID参数。getSubscriptionStatus只返回本人的scope是否可撤回（available/canRevoke），不会返回模板、OpenID或意愿记录；默认关闭不查存储，来源已隐藏也允许本人发现和撤回已ready/reserved意愿。
3. 2.0.0 评论事务只写评论、计数和站内通知。公开评论在模板启用时把服务端待处理字段写进同一条通知，后台重验后另行入队。微信派发关闭时暂停处理标记和发送。任务继续在原事务调用 `enqueueNotification`，保留任务版本与参与关系校验。内部字段不返回给客户端。
4. 任务只登记apply/withdraw/select/accept/decline/release/cancel/request_completion/complete；联系信息分享/撤回及reopen不发送订阅。任务字段快照须与同事务task_states一致。worker丢弃过时版本，原站内通知仍保留。
5. 账户擦除原阶段数组末尾追加privacyStages三项，循环内调用eraseRow(tx,collection,row,user,now)。posts隐藏/回收/删除或账号冻结后，worker claim会重读并拒绝，无需每次帖子操作扫描整个Outbox。dispatching/uncertain不改回queued。
6. 客户端createCloudSubscriptionPort()复用现有cloudTransport。root在公开帖子发布/回复或任务申请等业务成功后预取prepareSubscriptionOffer，用户明确点击同步调用prompt。isCurrent绑定环境、账户代际、页面版本和scope；Local或无配置不显示入口。

## 配置模板（占位符不能启用）

    COMMUNITY_SUBSCRIPTIONS_ENABLED=0
    COMMUNITY_SUBSCRIPTION_DISPATCH_ENABLED=0
    COMMUNITY_SUBSCRIPTION_ENV_ID=<isolated environment>
    COMMUNITY_WECHAT_APP_ID=<existing server app id>
    COMMUNITY_WECHAT_APP_SECRET=<existing server secret, never commit>
    COMMUNITY_SUBSCRIPTION_MINIPROGRAM_STATE=developer
    COMMUNITY_SUBSCRIPTION_TEMPLATES_JSON=[]

模板JSON每条形状为enabled/env/appid/eventKind/templateId/version/mode:'once'/pathPolicy:'postDetail'/fieldSchema。只能填控制台实际模板和真实字段；固定评论提示、任务状态、时间之外的字段不猜测。评论thing1或任务phrase1只是测试夹具，不代表本项目有该模板。

raw HTTPS发送器只访问微信固定host和许可路径，稳定token缓存在实例内。返回明确HTTP成功且原始errcode=0才标accepted；SDK合成成功、字符串0、重复errcode、非JSON、超时或断联均不能当成功。不立即重发消息POST。已明确拒绝的token/频率码才交给worker退避；token失效后有刷新冷却。受理不等于设备送达。

## 内部触发

createSubscriptionWorkerHandler({integration,verifyTrigger,getWXContext})为内部入口工厂。微信用户OPENID存在立即拒绝；缺少可信verifyTrigger立即拒绝；event.Type/TriggerName本身不是证明。verifyTrigger必须由部署方使用平台可信运行时/签名机制实现，不能硬编码返回true。此分支没有配置真实触发器或授予公共调用入口。验证支持的内部触发方式之前保持停发。

迁到评论异步入队时，先在同一测试环境更新后台工人，再切换公共云入口。新工人能发送旧队列。旧工人看不到新评论的待处理标记。回滚时先停止公共入口产生新标记，再让新工人处理仍在有效期内的标记，最后按实际需要回切工人。已受理或结果不明的记录仍沿原规则停止重发。

## 权限、索引和保留

subscription_intents、subscription_outbox、subscription_quotas 禁止客户端直接读写。Outbox 继续用 `(status,nextAttemptAt,_id)` 索引。评论后台沿用现有通知集合的 `_id` 分页，按待处理标记小批查找，游标存现有 `requests` 集合。此版本无需应用历史数据迁移。目标环境开放前要核对查询计划、积压时延和故障恢复，数据量增长后再评估待处理字段的专用索引。服务器通知账号键、事件标记和任务版本元数据不进入 DTO 或日志。
claim和enqueue都点读通知、帖子、公开评论上下文/任务版本、发件/收件/帖子作者账户，写回相同记录加入真实事务冲突集合。旧代际、删除中账户、隐藏/回收/归档、私密上下文、删除的通知、过期任务版本一律不可派发。内存事务测试不能替代CloudBase快照冲突验收。
只清理本人意愿/队列/个人频率记录；无有效源通知、源帖已删除的队列也可移除。实际未完成的派发和uncertain记录不重排；只在来源已经失效或本主体擦除时删除记录。

## 验证与人工最后事项

专属测试使用真实createApi业务产生的账户/帖子/评论/任务通知，再走integration权限/队列/假发送端口；覆盖同事务回滚、私密排除、账号冻结、帖子隐藏/回收、通知/评论撤回、任务换人版本、逐主体擦除、伪Timer、raw发送格式和结果不明。所有OpenID、对象、模板与网络都是合成，未发真实微信消息。

2026-11-08 在独立 completion-d 工作树验证：新增真实链测试与既有订阅核心测试合计 38/38；客户端 port 与既有 consent 测试合计 8/8；vue-tsc --noEmit 通过；本次所有 JS/TS 文件定向 ESLint 通过。根组件新增三个实际脚本模拟用例，覆盖业务版本刷新、旧入口失效、重进撤回和默认关闭。根集成后仍须执行完整回归与微信构建；此处数量不代表线上验收。

以下集中留给用户最后处理：核实公众平台实际类目及一次性模板/字段；核对微信API资格及现有服务端AppID/Secret；隔离环境权限和索引；内部触发的可信运行时；双账号真机主动授权、额度消费、点击跳转与实际送达。raw HTTPS不虚构已配置云调用权限，也不推断校园具有长期订阅资格。无适用模板继续停发，站内通知正常。

官方研究：
- https://cloud.tencent.cn/document/product/1301/103770 用户点击授权与模板申请；
- https://cloud.tencent.com/document/practice/269/79050 长期订阅的受限范围；
- https://docs.cloudbase.net/en/recipes/add-subscribe-message-cloud-function 字段/错误码交叉参考，不采用其客户端身份/简化扣额例子。
微信requestSubscribeMessage/sendMessage原文页面本轮打开失败，未将无法读取内容标记已证实；真实模板资格与额度语义须控制台/真机确认。
