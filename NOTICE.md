# 来源与许可

江粤校园由 [iloveqjh](https://github.com/iloveqjh) 主导，项目设计、工程实现与复验使用了 AI 辅助。本公开工程的原创代码和配套文档沿用仓库的 [MIT 许可](LICENSE)。著作权与许可声明随副本保留。产品名称、标识、角色、外部材料与第三方依赖需分别看其来源。

| 项目 | 来源及处理 |
| --- | --- |
| 独立空档示例 | [原始公开提交](https://github.com/iloveqjh/jiangyue-campus/tree/a46e2c271d2b39b0d5aea4c990caefb4f0c81e66)保留在公开历史中，独立运行说明见 [COMMON_TIME.md](COMMON_TIME.md) |
| 应用框架与依赖 | [应用依赖](campus/package.json)、[云函数依赖](campus/cloudfunctions/communityApi/package.json)及对应锁文件给出实际依赖树。第三方依赖沿用各自许可证 |
| 图标和样式 | [Wot UI 许可声明](campus/src/static/licenses/wot-ui-MIT.txt)随工程保留，微信字体构建见 [weixin-icon-font.ts](campus/scripts/weixin-icon-font.ts) |
| 媒体处理 | [第三方说明](campus/cloudfunctions/communityApi/lib/media/THIRD_PARTY.md)记录编解码和存储 SDK。[本地适配入口](campus/cloudfunctions/communityApi/vendor/lodash-set/index.js)调用已安装的 Lodash |
| 小粤、签到与江粤校园标识 | 随项目提供用于呈现原应用。对外发行自己的版本时请使用清晰可区分的身份和标识，避免让使用者误以为获得项目方、学校或平台背书 |
| 候车图和页面截图 | 三张图由[示意图脚本](tools/transit-cards.cjs)生成。README 截图来自公开演示构建，展示合成课表和应用界面 |
| 学习资源和地点 | 目录可包含外站名称与链接。本站不随库分发这些外站的课程视频、文章或完整内容。使用外部内容应核对对应来源 |
| 账号和课表 | [演示专业课表](campus/src/data/timetable-demo.ts)、[示例学分](campus/src/data/school-course-credits.ts)与[供数工具](tools/academic/README.md)供复现逻辑。不能据此识别个人或推断真实选课 |

若发现署名遗漏、内容来源不清或可能的个人资料，请参考[报告说明](SECURITY.md)提供文件路径和具体问题。不要贴出真实个人资料或访问凭据。
