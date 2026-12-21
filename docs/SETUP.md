# 从空目录启动江粤校园

[项目首页](../README.md) · [架构说明](ARCHITECTURE.md) · [按模块验收](PROJECT_MAP.md) · [问题清单](REVIEW.md)

## 先选一条路径

| 目的 | 所在目录 | 需要什么 |
| --- | --- | --- |
| 只试共同空档 | 解压后的根目录 | 浏览器，直接打开 `index.html` |
| 读代码并点实际页面 | `campus/` | Node 24、pnpm 10.34.6、npm |
| 编译微信小程序 | `campus/` | 完成上一步的安装。预览时再用开发者工具与自己的项目 |
| 看三轮问答或模拟登录 | `campus/` | [验证命令](VALIDATION.md)，双人页面演练还要浏览器 |
| 从虚构表格检查教务接入 | `tools/academic/` | [Python 环境和示例](../tools/academic/README.md) |

这里的 `campus/` 是应用工程根目录。仓库根目录保留了最初的独立网页示例和跨模块工具。两个入口都可单独阅读。

## 安装

建议用验证过的 Node.js 24 和 pnpm 10.34.6。应用的版本范围以 [package.json](../campus/package.json) 为准。建议使用未带历史 `VITE_*` 环境变量的新终端。Windows PowerShell 如有命令同名问题，可用 `pnpm.cmd` 与 `npm.cmd`。

```sh
git clone https://github.com/iloveqjh/jiangyue-campus.git
cd jiangyue-campus
node tools/check-open.mjs
node --test availability.test.js
cd campus
pnpm install --frozen-lockfile
npm ci --prefix cloudfunctions/communityApi --ignore-scripts
```

应用使用 [pnpm 锁文件](../campus/pnpm-lock.yaml)。云函数单独使用 [npm 锁文件](../campus/cloudfunctions/communityApi/package-lock.json)。运行整套验证需要两次安装。下载 ZIP 的读者从解压后的目录开始，跳过克隆命令。Git 指纹检查只适用于克隆。

## 默认 H5

```sh
pnpm dev h5
```

按终端给出的地址打开页面。首次进入若出现引导，先完成或跳过，再从底部导航切换。体验版使用虚构课程，应用内数据可能保留在当前浏览器的本地存储。要从空状态重试，可以新建浏览器配置文件。

1. **首页 → 设置课表 → 人工智能**。切换「周表」，点某一天的课程。试一次调课和撤销，返回首页看「下一节」是否一致。学期固定为 2026–2027 学年第一学期，学期外在课表中手动选周。
2. **学习资源 → 高数**。点「高等数学」，看来源，再返回目录核对关键词。
3. **助手 → 907 候车**。点回答下的卡片，核对路线名称和示意图。示意图用于说明功能，实际行程另查最新通知。
4. **我的 → 我的日程**。添加一条近期事项，返回首页，点这条事项后改期或完成。系统日历适配需要真实微信设备确认。

要生成静态 H5 构建，停止开发服务后执行 `pnpm build h5`。使用本地 HTTP 服务访问 `dist/build/h5/`。若已安装 Python，可从 `campus/` 执行 `python -m http.server 4180 --bind 127.0.0.1 --directory dist/build/h5`，打开 `http://127.0.0.1:4180/`。应用页面使用哈希路由。

<a id="weixin"></a>

## 微信小程序

```sh
pnpm build:weixin
node scripts/verify-weixin-quality.mjs
pnpm test:weixin-cloud-build
```

把 `campus/dist/build/mp-weixin/` 导入微信开发者工具。公开的 [manifest.json](../campus/src/manifest.json) 留空应用标识。需要真机预览时使用自己有权限的开发项目，在工具本地设置相应 AppID。避免把真实配置放回源码。调试构建可以用 `pnpm dev mp-weixin`，输出目录为 `dist/dev/mp-weixin/`。

最后一条命令用本机替身驱动编译后的请求层，不会上传或发布。真正连接云端前先读[环境边界](CLOUD.md)。默认本机版不需要执行 `verify:cloud-config`，因为该命令专门验证已提供云端参数的构建。

<a id="workshop"></a>

## 两个容易混淆的预览

默认无须复制环境文件。要修改开关，在 `campus/` 新建被忽略的 `.env.local`，参考 [.env.example](../campus/.env.example)。切换方案时替换旧配置并重新构建。已设置的终端环境变量也会影响构建。

**资料演示**　用于查看「我的 → 资料演示台」与推荐资料。没有后台账号也能在本机切换虚构身份。

```dotenv
VITE_COMMUNITY_BACKEND=local
VITE_MATERIALS_WORKSHOP=1
VITE_SHOPS_PREVIEW=0
```

```sh
pnpm build h5
node scripts/verify-h5-routes.cjs dist/build/h5 ../output/workshop --workshop
```

**独立店铺预览**　需要配套的本机 API。可在资料演示基础上同时打开店铺。上面的静态检查会拦截 `/__shops/api`，请使用这里的专用命令。

```dotenv
VITE_COMMUNITY_BACKEND=local
VITE_MATERIALS_WORKSHOP=1
VITE_SHOPS_PREVIEW=1
```

```sh
pnpm build h5
node scripts/verify-shops-preview.cjs dist/build/h5 ../output/shops
```

该检查会自行启动并关闭模拟服务。想手动浏览时运行 `node scripts/serve-shops-preview.cjs dist/build/h5`，按打印地址访问 `/#/pages/shops/index`，完成后按 Ctrl+C。结束后移走本次添加的本地设置，重新编译默认版本。

## 浏览器检查依赖

页面自动化是额外选项。下列命令在 `campus/` 执行，在被忽略的 `output/` 下安装独立工具，不改应用依赖文件。若已有兼容的本地 Playwright 和 Chromium，可以直接设置绝对路径并跳过下载。每次检查使用新的证据目录。

```sh
npm install --prefix ../output/browser --no-save playwright@1.62.1
node ../output/browser/node_modules/playwright/cli.js install chromium
```

PowerShell 会话中运行

```powershell
$env:JY_PLAYWRIGHT = (Resolve-Path ../output/browser/node_modules/playwright).Path
```

macOS 或 Linux 的 shell 会话中运行

```sh
export JY_PLAYWRIGHT="$(cd ../output/browser/node_modules/playwright && pwd)"
```

已有浏览器可用 `JY_CHROMIUM` 指定其可执行文件。店铺和部分专项读取 `JY_TEST_CHROME`，可指向同一个文件。完整回归入口和注意事项见[复验记录](VALIDATION.md)。

## 常见情况

| 表现 | 怎么判断 |
| --- | --- |
| 用浏览器打开后只有共同空档 | 这是根目录独立示例。完整应用从 `campus/` 启动。 |
| 本学期没有今天的课 | 检查演示学期、周次、专业和日期，再看是否停了这一次。 |
| 看不到学生登录、审核、店铺或模型入口 | 核对构建配置与身份。真实服务能力由后端授权，前端开关只控制相应入口。 |
| `playwright` 找不到或浏览器缺失 | 在当前终端核对模块绝对路径和浏览器安装，先运行不需要浏览器的 `pnpm verify`。 |
| `pnpm inventory --verify` 失败 | 该命令需要干净的 Git 克隆。先查分支、改动和换行设置，保留本地工作。下载 ZIP 可用根目录的公开工程检查。 |
