# 江粤校园 · 日常轻快

## 验收入口

在首页按住底栏，经过“发布”停一下，滑到“我的”，折回“助手”后松手。只有“助手”可以收到一次页面显示。再拖一遍，中途向上移出或切后台，原页面、滚动和草稿应保持。也要检查连点、反向、横竖屏切换、第二指、代码跳转、弹层覆盖、返回和冷启动。速查开关在“我的 → 账号与支持 → 减少动态效果”。

- 底栏保留五个独立路由、主题图标和平台跳转。微信用原生自定义组件，由 WXS 处理拖动预览，只有释放、取消和点击传递给逻辑层。离开时清掉预选，当前页和上次释放时间用于衔接。未读数与待审标记仍在原消息仓库汇总。
- H5 增强现有 uni-app 底栏，保留框架的图标、路由和红点。键盘左右移动焦点，空格或回车选择。外部弹层覆盖底栏时禁止穿透。升级 uni-app 后重验五项、深色、红点、遮罩和安全区。
- 横向意图阈值 7 px，越界容差 14 px。近邻 200 ms，跨四格 245 ms，拖动释放 145 ms。活动区域高 72 px，安全区另计。只对落点图标做一次轻动作。普通页沿用系统进退场。
- 首页只在同一节课的教室发生变化后局部标记。工具、输入、回复和吸边反馈不拦截业务。等待状态延后 155 ms 显现，错误和撤权立刻生效。面板优先复用已有 Wot UI，常规 220 ms，减少动态时 0 ms。
- 减少动态只保存设备偏好，H5 同时服从系统偏好。保留小粤单独的动作偏好，总开关关闭后继续按原设置显示。勾选、颜色、标签和错误结果可独立理解。
- 不切换渲染引擎，不增加运行时依赖。使用已有深浅色图标、双环、火苗、头像与小粤分包图片。验证脚本另查自定义底栏文件和五项路由顺序。合成测试不能验证实体设备的输入法、手势采样和帧率。

## 复用来源

版本按本次读取的包声明和 Git 文件对象识别。下列代码均按 MIT 许可提供。已有依赖从锁文件安装，其他项目只按表中范围选用。部署分发时保留本页许可。

| 来源 | 版本或文件对象 | 使用范围 |
| --- | --- | --- |
| [Wot UI](https://github.com/wot-ui/wot-ui) | @wot-ui/ui 2.3.2 | 使用工程已安装的 Popup 和遮罩，统一时长和底栏层级。 |
| [Open Props](https://github.com/argyleink/open-props/blob/main/src/props.easing.css) | 1.7.23，869926ae54ede52e609a8cc0936d6a1fa6c5f2d0 | 取 ease-out-3 的贝塞尔曲线用于局部出现和按态恢复。 |
| [Micron](https://github.com/webkul/micron/blob/master/dist/css/micron.css) | package.json 的 version 1.1.6，6a35d93b52b8eb65ef6e62491e52129735c533db | 基于 bounce 的起落节奏，收窄屋顶的垂直振幅和时长。未装入 DOM 扫描代码。 |
| [微信小程序示例](https://github.com/wechat-miniprogram/miniprogram-demo/blob/master/miniprogram/packageExtend/components/slideview/slideview.wxs) | c62d08565a3ff5d6c3e577368b192b41399c20b2 | 参考 WXS 方向判断、组件状态和视图层位移，重新实现五项预选、取消与释放。 |
| [TDesign 零售小程序](https://github.com/Tencent/tdesign-miniprogram-starter-retail/blob/main/custom-tab-bar/index.js) | 90c58dff4ac129446881ad78353ec91f5296b223 | 参考当前页栈与自定义底栏对齐，增加目标组件就绪后的交接。 |
| [Awesome Skyline](https://github.com/wechat-miniprogram/awesome-skyline/blob/main/examples/tab-indicator/pages/index/index.js) | 178d3f903070659944efb6e8a9ed7ce8dad556b7 | 研究指示条跟手与停靠分离，未导入 Skyline 专用运行时和资源。 |

## MIT 许可

```text
MIT License

Copyright (c) 2021 Adam Argyle
Copyright (c) 2018 Webkul
Copyright (c) 2018 wechat-miniprogram
Copyright (c) 2023 wechat-miniprogram
Copyright (c) 2021-present TDesign
Copyright (c) 2023 weisheng

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
