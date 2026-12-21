# 本机、隔离云与正式环境

[本机运行](SETUP.md) · [工程结构](ARCHITECTURE.md) · [未验事项](REVIEW.md)

## 哪个入口连接哪里

| 入口 | 默认行为 | 继续接入前要核对 |
| --- | --- | --- |
| [前端路由](../campus/src/repositories/community/runtime.ts) | 后端模式默认 `local` | 微信构建平台、自己的应用与云环境、缓存作用域、预览和正式数据隔离 |
| [业务函数](../campus/cloudfunctions/communityApi/index.js) | 读取平台上下文，调用 [createApi](../campus/cloudfunctions/communityApi/lib/api.js) | 可信身份、数据集合、访问规则、功能开关、审计和撤回 |
| [图片](../campus/cloudfunctions/communityApi/lib/media/runtime.js) | 本机测试使用替身 | 上传、审核、可见性、版本、旧地址失效和清理需要各自的实测 |
| [订阅](../campus/cloudfunctions/communityApi/lib/subscriptions/README.md) | 消息记录与平台推送分开 | 模板、同意范围、去重、发送开关与实际到达 |
| [校方资料](../campus/cloudfunctions/communityApi/lib/student-records.js) | 合成供数、本人会话和本机课表分开 | 学期、资格有效期、数据版本、撤权、账号恢复和校方对表 |
| [模型](../campus/cloudfunctions/communityApi/lib/campus-agent.js) | 助手可以在本机运行 | 经审核的公开资料编号和版本、用户确认、模型调用额度、失败回退 |

[.env.example](../campus/.env.example)列出常用前端设置。`VITE_*` 会进入客户端构建，不应用于保存密钥。真实服务器配置通过部署环境的独立配置机制提供。公开仓库中不存放真实 AppID、云环境标识、密钥、学校原件和生产数据库。

## 逐项启用的关系

- 学生账号入口、找回入口和管理入口分别控制。访问本人信息仍由[后端](../campus/cloudfunctions/communityApi/lib/student-account.js)核对。模拟账号、初次密码和本机开关不能直接作为真实学生身份依据。
- 资料推荐涉及 `VITE_MATERIAL_PROPOSALS_ENABLED` 与 `MATERIAL_PROPOSALS_ENABLED`。AI 整理和讨论有独立开关，分别核对 [features.js](../campus/cloudfunctions/communityApi/lib/features.js) 和[推荐入口](../campus/src/repositories/materials/proposal-entry.ts)。投稿内容需要本人提交与维护者复核。
- 云端问答涉及 `VITE_CAMPUS_ASSISTANT_MODEL`、`CAMPUS_ASSISTANT_MODEL_ENABLED`、`CAMPUS_ASSISTANT_AGENT_ENABLED` 与 `CAMPUS_ASSISTANT_AGENT_SOURCES`。模型密钥只在服务端配置。通知整理和模型问答有各自的条件。开发时优先运行[离线问答](VALIDATION.md#assistant)。
- 真实图片链路另看[媒体接入记录](../campus/cloudfunctions/communityApi/lib/media/INTEGRATION.md)、[回调入口](../campus/cloudfunctions/communityApi/media-webhook.js)、[工作任务](../campus/cloudfunctions/communityApi/worker.js)。订阅另看[接入记录](../campus/cloudfunctions/communityApi/lib/subscriptions/DEPLOYMENT.md)。历史记录中的计划需对照当前代码和实际环境。

## 复核顺序

1. 在本机运行 `pnpm verify`，记录当前提交和锁文件。先用模拟身份验证切号、重试、反馈截图、投稿退回和撤回。
2. 对照[资源描述](../campus/cloudbase/community-deployment.json)、[配置示例](../campus/cloudbase/platform-runtime.example.json)和[打包脚本](../campus/scripts/cloud-function-package.mjs)。资源描述用于检查集合、索引和角色需求。它本身不会创建服务。运行时版本、权限和配额需要在自己的目标环境重新确认。
3. 在获准的独立测试项目中准备必要的配置，使用 `pnpm verify:cloud-config` 检查显式构建参数。它只核对配置形态。按角色复验每一项权利，特别检查撤权后的截图、旧图片引用和切号后的回跳。对实际支出、请求量和存储保留期设置边界。
4. 记录与同一提交对应的微信包、函数包、开关、数据迁移和回退步骤。目标设备逐项验收后，再决定是否开放某个能力。出现问题时先暂停受影响的写入或外发，保留原有数据和证据，再核对应用与服务的兼容版本。恢复 Git 文件不会自动恢复数据库、设备本地存储或平台发布状态。

本仓库没有开通服务、自动部署或生产压测步骤。5,000 人脚本只作用于本机虚拟身份。
