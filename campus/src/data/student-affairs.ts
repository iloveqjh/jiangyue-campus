import type { StudentAffair, StudentAffairCategory, StudentAffairTimeStatus, StudentAffairVerificationStatus } from '../types/student-affairs'

export const AFFAIR_CATEGORIES: Array<{ value: StudentAffairCategory, label: string }> = [
  { value: 'scholarship', label: '奖学金' },
  { value: 'grant', label: '助学金' },
  { value: 'competition', label: '竞赛项目' },
  { value: 'exam', label: '考试报名' },
  { value: 'evaluation', label: '评奖评优' },
  { value: 'procedure', label: '办事流程' },
  { value: 'other', label: '其他' },
]

export const AFFAIR_TIME_STATUS_LABELS: Record<StudentAffairTimeStatus, string> = {
  'upcoming': '即将开始',
  'open': '进行中',
  'ended': '已截止',
  'long-term': '长期有效',
  'unknown': '时间待核实',
}

export const AFFAIR_VERIFICATION_LABELS: Record<StudentAffairVerificationStatus, string> = {
  demo: '演示',
  pending: '待核实',
  verified: '已核实',
}

// 演示日期相对本机今天生成，仅用于检查各状态和页面，不代表真实申报时间。
function demoDate(daysFromToday: number): string {
  const today = new Date()
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + daysFromToday)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

// 以下均为虚构的结构演示，不是南粤学院政策、报名安排或申请条件。
export const STUDENT_AFFAIRS: StudentAffair[] = [
  {
    id: 'demo-scholarship',
    title: '奖学金申请示例',
    category: 'scholarship',
    summary: '演示如何集中查看适用对象、材料与截止时间。',
    applicableTo: '示例：以实际发布的申请通知为准',
    requirements: ['示例条件：以正式通知逐项核对'],
    materials: ['示例申请表', '示例证明材料'],
    startAt: demoDate(-2),
    deadline: demoDate(3),
    process: ['阅读正式通知', '按通知准备材料', '通过指定渠道提交'],
    source: '演示数据',
    verificationStatus: 'demo',
  },
  {
    id: 'demo-competition',
    title: '大学生竞赛报名示例',
    category: 'competition',
    summary: '演示尚未开始的报名信息如何展示。',
    startAt: demoDate(3),
    deadline: demoDate(10),
    periodText: '时间随演示日期变化',
    source: '演示数据',
    verificationStatus: 'demo',
  },
  {
    id: 'demo-exam',
    title: '考试报名示例',
    category: 'exam',
    summary: '演示已截止信息仍可供查询，但排序靠后。',
    startAt: demoDate(-14),
    deadline: demoDate(-1),
    source: '演示数据',
    verificationStatus: 'demo',
  },
  {
    id: 'demo-procedure',
    title: '校园办事流程示例',
    category: 'procedure',
    summary: '演示长期有效的办事指引，不对应真实部门流程。',
    status: 'long-term',
    process: ['查询正式办理要求', '准备通知要求的材料', '到指定渠道办理'],
    notes: '实际办理地点和联系方式以学校通知为准。',
    source: '演示数据',
    verificationStatus: 'demo',
  },
  {
    id: 'demo-evaluation',
    title: '评奖评优信息示例',
    category: 'evaluation',
    summary: '演示时间尚未核实、不能判断是否可申请的情况。',
    source: '演示数据',
    verificationStatus: 'demo',
  },
]
