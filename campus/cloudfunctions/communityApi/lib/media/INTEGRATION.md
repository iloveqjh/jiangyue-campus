# 图片链路与接入记录

本目录提供离线核心。合成账号、对象、审核和访问网关位于 `test-support/media.js`。初始化默认关闭上传、审核、访问、清理和擦除清理。帖子事务另有媒体变更开关。生产参数必填。3 张、10 MiB、50 MiB/日仅用于测试。

**同日平台适配更新：** 新增 `cos-storage.js`（官方 COS SDK 3.0.0、真实 VersionId、单次流式 PUT、库存与精确版本删除）及 `wechat-review.js`（微信异步审核、版本绑定短期源链接、加密 JSON 回调）。`features.js` 的真实上传还要求 versionedStorageVerified/lifecycleVerified；原 wx 存储端口仍不能开启清理。下文“仍需开发”记录更新前状态，公开工程的配置与回滚见 [云端准备](../../../../../docs/CLOUD.md)。本地测试不证明真实权限、版本控制、审核资格或回调部署已通过。

## 暂停新图时

沿用 `COMMUNITY_MEDIA_CAPABILITIES_JSON.upload`。暂停拦住新预约、写分片、完成上传及新挂接。策略和私有命名空间有效时，原作者仍可查已存在资产的状态、凭原会话查分片或取消未挂接资产。可信审核回调和已发布图片的授权读取继续按各自的 `review`、`access` 及原有校验处理。

带图发帖草稿去图前，由 `closePostDraftRequest` 核对同一账号的旧发布请求。已有发布回执返回原帖标识。否则关闭旧请求，随后以新请求发布保留的正文，仍由文本审核决定是否放行。该流程已在本机合成库复验。

独立审查修复：ready 响应附 expiresAt，到期投影为 expired；客户端草稿提交再次检查该期限。上传结果不明时先 finish 原会话，只有可信端口返回 MEDIA_UPLOAD_MISSING 才允许再上传；MEDIA_RETRY/网络异常不能作为对象不存在的证据。清理按条记录 error 计数，故障条目保持不删除，后续完整扫描重试；调度器必须监控这些计数。

## 帖子和账号事务

| 接线点 | 接线约定 |
| --- | --- |
| Composer 和编辑页 | capability 可用后挂载 `MediaUploadPanel`。选择器给出原图路径、实际字节和 MIME。按环境、账号代际和草稿隔离队列，切换时销毁旧队列和临时文件。正常提交调用 `queue.submission()`，全部审核通过才给出引用。明确选择纯文字时调用 `queue.submission(true)`，取消未关联会话或等 TTL 回收。已有图片由编辑页保留及合并。 |
| 客户端传输 | 将 reserve、finish、status、cancel、resolve 接到独立 action。Cloud 失败显式显示并保留队列。上传结果不明时确认原会话对象已提交或继续原会话。微信需验证 AbortController、任务取消、超时和临时文件释放。Local 只用账号隔离的临时资源与合成端口。 |
| 创建与更新 | 保留文本审核、身份、类别、课程、任务及 `editRevision` 检查。显式提取 `mediaAssetIds`。创建请求摘要覆盖有序引用，编辑覆盖有序引用、是否省略以及预期版本。业务事务先调用 `attachMedia(tx, ...)`，把返回数组及媒体版本同帖写入。旧客户端省略字段时保留引用。新增仅限作者。若允许管理员代编辑正文，集成层须提供保留引用的专用路径。 |
| 版本 | 将 `post.id` 映射到 `_id`，将 `post.revision` 映射到独立递增的媒体引用版本。旧帖从 0 起算，新帖期望值为 null。媒体事务和帖子行写入必须使用同一版本，隐藏、删除和恢复也更新该版本。 |
| DTO 和视图 | 现有受众过滤成功后使用 `selectPostMedia` 得到 `media: {id,width,height,mime,originalAvailable?:true}[]`。仅作者在上传时选择保留原图的图片附带 `originalAvailable`。详情和卡片按需挂载 `PostMediaGallery`，退出、权限刷新、引用变化和切账号时清空临时图。保存和长按共用一次授权流程。 |
| 隐藏、删除和恢复 | 现有入口完成作者或管理员鉴权后，同一事务调用 `transitionPostMedia`。软删迁移活引用至仅服务端的 `recoverableMediaAssetIds`。恢复前从对象端口读取候选原图版本，传入按 assetId 索引的 `verifiedOriginals`，事务比对版本、状态、窗口和清理领取。调查或申诉证据通过经授权审计的 `setMediaHold` 保留。既有擦除式删帖的恢复语义由集成层决定。 |
| 账号擦除 | 现有删除开始即冻结当前代际。按所有者和代际分批扫描，在擦除事务移除活引用并调用 `markAccountMediaErasure`。重新开通使用新代际。擦除清理独立批准，完成后清理代际关联字段、请求/审核索引、配额和恢复快照，按合规策略只保留最小审计。 |

可信端口从微信运行时派生并核对账号 `{userId,generation}`。复用 `freshUser` 与 `writeUser` 的权限校验和事务冲突集合来隔离删除竞态。`canReadPost` 复用 `getPost` 和 A 线的受众、历史、过期规则。作者与查看者代际均需有效。内部日志只记录脱敏关联、错误分类、计数和策略版本。

客户端默认提交压缩图。上传端通过 `getMediaCapabilities.originalUploadMaxBytes` 公布原图上限。作者显式选择原图时，客户端将 `originalAvailable:true` 传入 `reserveMediaUpload`。相同请求号只能重放原选择。服务器对选定的唯一源文件清除隐私元数据、核验并送审，已有字节、像素、解码及日额度限制仍适用。

对标记为原图的资产，`variant:preview` 在本次获准读取时生成最长边 1080 像素的预览，复杂图片会缩小至单块 256 KiB 以内。网格的私有缩略图最长边 224 像素。读者点击「查看原图」再请求 `variant:original`。三种视图共用源版本和原有的逐次鉴权、读取配额与撤权检查。默认压缩图和旧帖不标原图，保留已有读取协议。

## 端口和放行条件

- `store.transact` 和业务帖子共享事务。实现资产、帖子、账号、预算、申请映射和审核 trace 的按键读写。唯一资产台账为 `media_assets`。预算、申请和 trace 分别以确定的文档键承担聚合、幂等和唯一索引。`hasLiveReference(asset,{write})` 事务重查实际帖子引用和上一帖，将引用变更纳入冲突集合。只有确认唯一引用且所有写入遵守事务契约，才启用清理。资产按环境有界扫描，相关集合禁止客户端直读写。
- `objects.issueUpload` 签发隔离环境单键、限量、短时、会话绑定、写一次的上传凭证，或使用经过实测的限量网关。`prepareOriginal` 在租约截止前完成写入，按实际对象查命名空间、所有者、版本、字节、魔数、解码、像素和损坏风险。保持显示方向与像素质量，剥离敏感元数据。不能无损处理的格式拒绝。重试复用同一原图版本。ETag 和版本归一为可精确比对的安全标识。合成端口只用元数据夹具模拟这些结果。
- `review.submit` 按任务键幂等绑定不可变原图版本。可信回调入口验证来源、环境、签名和时间窗，再传入归一化证据。早到返回 retry，由已认证的处理器安排重送或查询。只有明确成功且判定通过才放行。失败或超时继续不可见。
- `access.issue` 只发账号绑定的认证网关定位符。实际传输逐次执行 `authorizeMediaAccess`，用注册版本条件读取并回送 `no-store`。实测撤权竞态、已开始传输和缓存键。动态变换要验证删参数无法取得原图。采用实体缩略图时，先扩展同一台账的版本登记和对象清理。相册授权、拒绝、超时、弱网和账号切换均需真机验收。
- `createMediaCleanup` 只接受可信平台或内部触发。默认 dry-run，仅返回聚合和内部分页游标。真实清理按单条租约领取，按确切对象版本和截止时间删除。强一致查无对象才确认完成。超时先对账，按对象有界重试，版本偏移和次数耗尽转人工。审核源短期回收，长期保留一份清洗后的原图。限制库存命名空间，定期调用 `auditInventory` 对账。`stopRequested` 接独立开关和错误、候选、引用冲突、成本监控。
- 配额按指定时区分日，预约先占用再转确认。取消、失败及到期保守按授权字节结算，避免反复预约绕过预算。上传网关必须阻断低报。成本输入实测费率及存储、CDN 请求和外流、源站出流、变换、审核、函数、数据库和备份用量。结合 P50/P95 与实际账单设阈值，异常时暂停新增并检查清理。

隔离环境验收包括 AppID 映射、双账号与匿名 ACL、写一次和图片校验、审核验真、访问撤权、iOS/Android 相册及账单。先小量启用读取与上传，dry-run 对账后经单独批准才启用清理。回滚分别关闭上传、读取定位符和清理，继续保护已有关联和擦除流程。

## 2026-11-08 runtime 首阶段记录（历史状态）

**当前状态更正：** 下文是平台适配补齐之前的交接原文，其中“审核 provider 待开发、原生回收硬关闭”已由后续 `wechat-review.js`、`cos-storage.js`、`worker.js`、`media-webhook.js` 的实装取代。原 wx 存储端口仍不能获得物理删除能力；只有经过验证的原生版本存储端口才可能启用。当前代码、云端配置/部署与真实验收的区别见 [最新云对接核对](../../../../../docs/CLOUD.md)。保留下文便于追踪演变，不得据此把旧缺口当作当前事实，也不得将已写适配误认为已部署接通。

`createMediaRuntime({db,cloud,environment,policy,capabilities,review,fileIDPrefix,accessKey,clock})` 复用现有数据库适配器、服务端 SDK 和单一 `media_assets` 生命周期。公开 `environment/policy/capabilities/objects/store.forTransaction/actorFromUser/service/cleanup/actions/clientPolicy/verifyOriginalsForRestore/eraseRow/privacyStages`。actor 的 `accountKey` 来自可信 user._id，`generation=userId=publicUserId`，不接收客户端身份对象。业务 attach、状态迁移和账号擦除由统一集成层接线。

已实现并在本地使用真实图片字节验证：

- 普通 callFunction 分块（每块固定上限 256 KiB，base64 349528 字节），服务端持有会话、文件配额和完整大小。`media_chunks` 为暂存块/回执辅助集合，事务绑定 asset/session/index/SHA-256，相同内容幂等，不同内容拒绝；不会建立第二套资产台账。`inspectMediaUpload` 返回 `{assetId,state,bytes,chunks,chunkBytes}`，配置不超过 80 块，事务总操作数保持在 100 内。
- JPEG/PNG 真实解码校验。输出保留 JPEG 压缩扫描和 PNG IDAT，剥离评论、GPS、相机时间、嵌入缩略图等；仅保留最小 EXIF orientation。拒绝 ICC、MPO、APNG、PNG interlace/非 8-bit 和不支持格式，不静默有损重编码。jpeg-js 0.4.4、pngjs 7.0.0 为精确版本；锁文件兼容更新后 npm audit 为 0 个已知告警，此结论不代表库无未知缺陷。
- 服务端独占的内容摘要原图路径。上传前登记候选地址、版本摘要及迟到写保护期；响应丢失先核验同地址，不把超时当作不存在。这里的 version/ETag 是应用内容摘要，**不是 CloudBase 原生对象版本/写一次保证**。客户端只收到不含 fileID 的账号绑定短期 locator，每块重新鉴权，存储读取后再次鉴权；隐藏或账号删除会阻断缓存命中后的请求。已经合法下发到终端的字节不能撤回。
- `createCloudMediaPorts(transport,localFiles)` 提供 upload/read。localFiles 需 read(path,offset,length,signal)、create({mime,bytes},signal)、write(path,offset,bytes,signal)、remove(path)、saveToAlbum(path,signal)。下载逐块写临时文件并核对块摘要及整图摘要；整图校验内存最多受 maxBytes 约束。现阶段缩略图明确 original-fallback，没有动态缩图能力声明。SDK 不支持 Range，冷缓存会读取完整原图；每个请求按 maxBytes+chunkBytes 保守占用每日读取预算，最多一个原图缓存 30 秒，授权不缓存，台账记录源读取、外发和暂存操作用量。

仍需开发，不能用“到控制台开启”代替：

1. 微信图片审核真实 provider 适配与可信回调验真/查询。runtime 只接受经过明确确认的可信注入端口，未提供时上传关闭；普通业务 action 没有审核通过入口。现有测试中的审核来源是隔离合成端口，不能证明微信线上审核接通。
2. 安全的物理回收与对象库存对账。已安装 wx-server-sdk 的 uploadFile/downloadFile 没有条件版本写/删或 Range；当前 runtime 的 cleanup/erasureCleanup **硬关闭**，listInventory 明确抛 MEDIA_INVENTORY_UNAVAILABLE。配置 true 也不会开启。现有核心回收算法有隔离模拟覆盖，真实 SDK 适配不能据此宣称已完成。后续需证明迟到写上界、摘要对象不可变、真实对象枚举/删除后复核契约，并在 dry-run 后单独批准；必要时扩展存储端口，而不是先删除资产台账。
3. 真机文件取消、方向显示、相册与弱网体验；缩略图/图片变换如要启用，需先证明私有授权边界和真实成本。当前只读原图回退会增加流量，必须纳入预算。

账号擦除顺序：标记 owned assets 的 erasure/delete_pending 并移除当前账号 locator → 等待全部 owned assets 达到已核验物理 deleted（保留 owner/storage/预算）→ 删除 `media_budgets/media_reservations/media_review_traces/media_chunks` 中 ownerUserId/ownerAccountKey 的记录 → 最终清除资产台账及账号。未完成物理回收必须保持删除进行中，不可显示全部云数据已清除。`eraseRow` 是事务内行处理工具，不是单独完成擦除的证明；集成层负责 media_wait/finalize 门槛。

另需人工验证：开发/生产环境与 AppID 对应、私有命名空间客户端完全拒绝读写规则、fileIDPrefix 实值、函数内存/超时及预算；配置参数不以测试中的 3/10/50 作为生产默认。没有访问真实云环境或生产用户数据。

官方依据：[存储安全规则](https://docs.cloudbase.net/storage/security-rules)、[调用返回大小上限](https://docs.cloudbase.net/error-code/EXCEED_MAX_RESPONSE_SIZE)、[jpeg-js](https://github.com/jpeg-js/jpeg-js)、[pngjs](https://github.com/pngjs/pngjs)、[jpeg-js 0.4.4 修复公告](https://github.com/advisories/ghsa-xvf7-4v9q-58w6)。SDK 参数能力另已对本地安装的 wx-server-sdk 4.0.2 存储实现核对；未把未验证的 Range 或条件删除写成可用。
