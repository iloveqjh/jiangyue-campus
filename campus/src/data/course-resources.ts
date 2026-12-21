import type { CourseResourceGroup, CourseResourceStatus, CourseResourceType } from '../types/course-resources'

export const RESOURCE_TYPE_LABELS: Record<CourseResourceType, string> = {
  'video-course': '网课',
  'textbook': '教材',
  'notes': '资料',
  'exercise': '练习',
  'tool': '工具',
  'other': '其他',
}

export const RESOURCE_STATUS_LABELS: Record<CourseResourceStatus, string> = {
  demo: '演示',
  pending: '待核实',
  verified: '已核实',
}

// 只整理公开、合法平台的学习导航信息；不存放盗版教材、破解课程或受版权保护的文件本体。
// 资源仅作辅助学习，不代表学校或任课教师推荐；具体内容请以本校实际教学进度为准。
const catalog: CourseResourceGroup[] = [
  {
    id: 'advanced-math',
    canonicalName: '高等数学',
    aliases: ['高等数学（A）1', '高等数学（B）1', '高等数学A1', '高等数学B1', '高等数学A', '高等数学B', '高数'],
    description: '高等数学 A、B 的教学范围和深度可能不同，以下资源可作为共同辅助学习资料，具体章节请以本校任课教师实际教学进度为准。',
    resources: [
      { id: 'advanced-math-songhao-tongji', title: '宋浩《高等数学》同济版', type: 'video-course', status: 'pending', platform: '哔哩哔哩', description: '适合课堂没跟上后系统补课，内容完整、讲解较细；课时较长，建议结合本校当前章节选择观看。', url: 'https://www.bilibili.com/video/BV1Eb411u7Fw', searchKeyword: '《高等数学》同济版 全程教学视频（宋浩老师）', source: '宋浩', order: 10 },
      { id: 'advanced-math-hou-exam', title: '猴博士《高等数学（上）》3小时复习', type: 'video-course', status: 'pending', platform: '哔哩哔哩', appliesTo: '高等数学（上）期末复习', description: '偏期末冲刺和题型梳理，适合时间较紧时快速复习；不建议替代完整学习。', url: 'https://www.bilibili.com/video/BV1JK4y1e7Ue', searchKeyword: '猴博士〖高等数学(上)〗3小时不挂|微积分|高数', source: '猴博士', order: 20 },
    ],
  },
  {
    id: 'college-english-cet',
    canonicalName: '大学英语 / 四六级',
    aliases: ['大学英语（A）1', '大学英语（B）1', '大学英语A1', '大学英语B1', '大学英语', '英语', '四级', 'CET4', 'CET-4', '六级', 'CET6', 'CET-6'],
    description: '以下内容主要用于英语能力、四六级和听力阅读辅助，不代表本校大学英语教材同步课程。',
    resources: [
      { id: 'cet-jiebinbin-reading', title: '颉斌斌四六级阅读学习资源', type: 'video-course', status: 'pending', platform: '哔哩哔哩', description: '面向四六级阅读和备考方法的系统梳理，适合按题型学习并结合真题练习。', url: 'https://www.bilibili.com/video/BV1N2421f7qW', searchKeyword: '斌斌老师四六级系统课永久免费并持续更新！', source: '颉斌斌', order: 10 },
      { id: 'cet4-listening-past-papers', title: 'CET-4 历年听力真题精听合集', type: 'exercise', status: 'pending', platform: '哔哩哔哩', description: '适合用历年四级真题做听力精听和复盘，建议先独立作答，再逐句回听。', url: 'https://www.bilibili.com/video/BV1oP411X7gX', searchKeyword: '〖B站最全CET4合集〗历年大学英语四级听力真题 | 原文＆英文字幕', source: '哔哩哔哩', order: 20 },
    ],
  },
  {
    id: 'programming-foundation',
    canonicalName: '程序设计基础',
    aliases: ['程序设计基础及应用', '高级语言程序设计基础', '程序设计', '编程基础', '高级语言程序设计', 'C++', 'Python'],
    description: '编程基础拓展学习资源。实际课堂所用语言和教学范围请以任课教师为准。',
    resources: [
      { id: 'programming-heima-cpp', title: '黑马程序员 C++ 零基础课程', type: 'video-course', status: 'pending', platform: '哔哩哔哩', description: '长篇零基础 C++ 系统课程，从语法基础逐步进入面向对象与 STL，适合按章节学习。', url: 'https://www.bilibili.com/video/BV1ZH4y137ws', searchKeyword: '黑马程序员C++零基础入门到精通全套视频教程，基于AI大模型的智能编码辅助编程，C++从基础到项目开发一套通关', source: '黑马程序员', order: 10 },
      { id: 'programming-heima-python', title: '黑马程序员 Python 零基础课程', type: 'video-course', status: 'pending', platform: '哔哩哔哩', description: '从基础语法开始的系统 Python 入门课程，适合零基础学生按课时循序学习。', url: 'https://www.bilibili.com/video/BV1qW4y1a7fU', searchKeyword: '黑马程序员python零基础全套教程，8天python从入门到精通，学python看这套就够了', source: '黑马程序员', order: 20 },
      { id: 'programming-fishc-python', title: '小甲鱼《零基础入门学习 Python》', type: 'video-course', status: 'pending', platform: '哔哩哔哩', description: '风格较轻松的 Python 零基础入门课程，可作为不喜欢培训课风格时的替代讲解。', url: 'https://www.bilibili.com/video/av52080698', searchKeyword: '〖Python教程〗《零基础入门学习Python》最新版（完结撒花🎉）', source: '小甲鱼', order: 30 },
    ],
  },
  {
    id: 'engineering-drawing',
    canonicalName: '工程制图',
    aliases: ['工程制图基础', '工程制图1', '制图', '工程图学'],
    resources: [
      { id: 'drawing-lingyun-complete', title: '凌云师兄工程制图零基础完整课', type: 'video-course', status: 'pending', platform: '哔哩哔哩', description: '适合从头系统补工程制图基础，内容较完整；如果只是临近期末，可优先看下方速成资源。', url: 'https://www.bilibili.com/video/BV1FN5VztEZZ', searchKeyword: '〖工程制图 | 期末急救〗零基础速成不挂科⚡已完结全免费⚡（工程图学/现代工程图/机械制图）', source: '凌云师兄', order: 10 },
      { id: 'drawing-exam-review', title: '工程制图期末速成', type: 'video-course', status: 'pending', platform: '哔哩哔哩', description: '将常见制图知识点压缩梳理，适合期末复习和查漏补缺，不替代平时系统练习。', url: 'https://www.bilibili.com/video/BV1sh411x7iA', searchKeyword: '〖工程制图〗工图3小时期末速成课|大一下工程制图与CAD习题集讲解', source: '哔哩哔哩', order: 20 },
    ],
  },
  {
    id: 'accounting-foundation',
    canonicalName: '基础会计',
    aliases: ['会计学', '会计学原理', '基础会计学', '会计', '会计原理'],
    description: '两门课程的具体教学范围可能不同，本组资源主要覆盖基础会计共同知识，实际章节以任课教师安排为准。',
    resources: [
      { id: 'accounting-modeling-brother-review', title: '数学建模老哥《基础会计学》5小时期末速成', type: 'video-course', status: 'pending', platform: '哔哩哔哩', description: '压缩梳理基础会计核心概念和常见业务核算，偏期末复习，建议结合本校章节与习题使用。', url: 'https://www.bilibili.com/video/BV1paqrYXEKv', searchKeyword: '《基础会计学》5小时期末速成课！期末速成丨考前突击丨期末不挂科丨考点总结', source: '数学建模老哥', order: 10 },
    ],
  },
  {
    id: 'principles-of-management',
    canonicalName: '管理学原理',
    aliases: ['管理学', '管理学基础'],
    resources: [
      { id: 'management-zju-xing', title: '浙江大学 邢以群《管理学》', type: 'video-course', status: 'pending', platform: '哔哩哔哩', description: '适合平时系统学习管理学基本框架和概念，课时较多，更适合按章节观看。', url: 'https://www.bilibili.com/video/BV1qF411p7N6', searchKeyword: '〖浙江大学〗管理学 邢以群（全157讲）', source: '浙江大学 邢以群', order: 10 },
      { id: 'management-exam-review', title: '管理学期末速成', type: 'video-course', status: 'pending', platform: '哔哩哔哩', description: '面向期末的压缩复习，梳理决策、计划、组织、领导、激励与控制等常见主题。', url: 'https://www.bilibili.com/video/BV1s64y1r7jf', searchKeyword: '〖期末冲刺上大分〗管理学3小时期末速成课|复试调剂可用', source: '哔哩哔哩', order: 20 },
    ],
  },
  {
    id: 'ideology-morality-law',
    canonicalName: '思想道德与法治',
    aliases: ['思修', '思想道德', '思想道德与法治期末'],
    description: '本组为期末复习导向的辅助资源，可根据剩余时间选择压缩版或较完整的梳理。',
    resources: [
      { id: 'ideology-law-one-hour-review', title: '《思想道德与法治》1小时期末速成', type: 'video-course', status: 'pending', platform: '哔哩哔哩', description: '非常压缩的期末知识点回顾，适合时间紧张时快速梳理，不替代教材和课堂学习。', url: 'https://www.bilibili.com/video/BV19xMyzQE8m', searchKeyword: '〖思修〗思想道德与法制1小时期末速成 #考试重点#快速梳理#期末突击|复试调剂可用', source: '哔哩哔哩', order: 10 },
      { id: 'ideology-law-five-hour-review', title: '《思想道德与法治》5小时期末梳理', type: 'video-course', status: 'pending', platform: '哔哩哔哩', description: '相比 1 小时版覆盖更完整，适合预留较充足时间按主题复习。', url: 'https://www.bilibili.com/video/BV1haeqzdEMk', searchKeyword: '〖完整版〗《思修》完结 带字幕 5小时期末速成课资源 重点题型归纳知识总结 附赠讲义 期末复习 开学补考（建议收藏）', source: '哔哩哔哩', order: 20 },
    ],
  },
]

// Keep withdrawn links in the editorial catalog for later review. All student
// entry points, including search and the assistant, consume this published list.
export const COURSE_RESOURCE_GROUPS = catalog.map(group => ({
  ...group,
  resources: group.resources.filter(resource => !resource.archived),
})).filter(group => group.resources.length > 0)
