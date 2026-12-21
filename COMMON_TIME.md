# 江粤校园 · 共同空档

**13:10 下课，14:10 上课。中间这一小时，别让半小时刻度漏掉。**

江粤校园是由 [iloveqjh](https://github.com/iloveqjh) 主导的学生校园工具项目。本页介绍可以独立运行的时间计算示例。给出几个人的忙碌时段和活动时长，就能找到大家共同可用的整段时间，再展开挑一个起点。

[下载离线示例](https://github.com/iloveqjh/jiangyue-campus/archive/refs/heads/main.zip) · [阅读算法](availability.js) · [复跑测试](availability.test.js) · [项目与主理人技术说明 / AI context](AI_CONTEXT.md)

![三人共同空档示例。小满 13:10 下课，阿禾 14:10 至 14:40 有课，南星全程空闲。结果是 13:10 至 14:10 和 14:40 至 17:00。](preview.png)

## 一分钟试用

下载并解压，保留同目录的 `availability.js`，用浏览器打开 [index.html](index.html)。无需安装依赖、注册账号或连接校园系统。页面使用虚构课表，改动只在当页生效。

| 操作 | 可以观察到什么 |
| --- | --- |
| 保持 60 分钟，展开第二段 | 14:40、15:00、15:30、16:00 四个起点，首屏仍只需要两段 |
| 选中 15:30，再切到 90 分钟 | 旧选择清空，第一段不再够长，第二段还有三个起点 |
| 点「排课冲突」 | 60 分钟约不齐。改成 30 分钟，能约 16:30 至 17:00 |
| 点「缺一份课表」 | 先指出缺谁的资料。展开「调整课表」，把南星改成「全程空闲」后重新计算 |

## 在自己的项目里使用

只需 [availability.js](availability.js)。浏览器可用普通 `<script>` 加载，Node.js 可用 CommonJS。

```js
const { findCommonTime } = require('./availability.js')

const result = findCommonTime(
  { start: '13:00', end: '17:00', duration: 60 },
  [
    [['12:30', '13:10']],
    [['14:10', '14:40']],
    [],
  ],
)

console.log(result.state)                     // 'ready'
console.log(result.windows[0])                // 见下方
console.log(result.windows[1].options.length) // 4
```

```json
{
  "start": "13:10",
  "end": "14:10",
  "options": [
    { "start": "13:10", "end": "14:10" }
  ]
}
```

### 数据约定

- 一次查询只处理同一地区的一个自然日，使用两位小时和两位分钟。`24:00` 仅可作结束边界。活动时长为 1 到 1440 之间的整数分钟。
- 第二个参数是参与者列表。一个人可以有多段忙碌时间，顺序不限，允许重叠。区间含开始、不含结束，因此 13:10 下课时可以从 13:10 开始。示例页面为每人提供一段可编辑课程，函数支持多段。
- `[[]]` 表示一人确认全天空闲。`[[], null]` 表示第二人的情况未知。参与者列表为空、或任一人资料未知时返回 `{ state: 'unknown', windows: [] }`。资料齐全但没有足够长的空档时返回 `{ state: 'ready', windows: [] }`。格式错误或起止倒置会抛出异常。
- `windows` 给出能容纳完整活动的最大连续空档。每段的 `options` 保留最早可用的起点，再按**相对查询起点**的 30 分钟刻度给出能放下整场活动的选择。它不枚举每一分钟。
- 课表空白只说明提供的安排没有冲突。私人约会、跨校区通勤、是否愿意参加和场地可用性需要另外确认。

## 验证

本次在项目根目录使用 Node.js 24 验证，测试只调用内置模块。

```sh
node --test availability.test.js
```

测试包含边界用例和 2,000 组固定种子的合成输入。计算函数只记录忙碌区间的起止变化，测试中的独立实现逐分钟检查每节课，逐项比较两者返回的连续空档和候选起止时间。发现差异时，失败信息给出可复跑的样本序号。

## 范围和许可

本仓库按 [MIT 许可证](LICENSE) 开放共同空档的独立实现、离线演示、合成测试和配套说明。[返回完整工程](README.md)可查看小程序、云函数和合成教务工具。此处的界面是独立演示，和小程序使用相同的时间选择规则。

**English** · Jiangyue Campus is a student-led campus project by [iloveqjh](https://github.com/iloveqjh). This standalone, dependency-free example finds uninterrupted shared time, preserves off-grid class endings, and distinguishes unknown schedules from confirmed free time. Open `index.html` locally or run `node --test availability.test.js`. See [AI_CONTEXT.md](AI_CONTEXT.md) for the design decisions and evidence.
