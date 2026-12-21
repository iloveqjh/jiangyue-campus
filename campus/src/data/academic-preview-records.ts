import type { DemoStudent } from './academic-demo-schedule'

const exams = [
  { id: 'de-test', course: '设计与观察', date: '2026-11-26', start: '09:00', end: '10:30', room: '设计楼 A203', seat: '12', method: '开卷笔试', note: '可携带纸质课堂笔记。' },
  { id: 'ds-test', course: '数据可视化', date: '2026-12-03', start: '14:00', end: '15:30', room: '实验楼 B201', seat: '08', method: '上机考核', note: '按座位号使用考场设备。' },
  { id: 'ci-test', course: '城市影像笔记', date: '2026-11-16', start: '10:00', end: '11:00', room: '影像工作室 102', seat: '07', method: '作品评议', note: '展示本阶段的影像作业。' },
]
const grades = [
  { code: 'CI102', name: '城市影像笔记', kind: '作品评议', published: '11 月 20 日', score: 92 },
  { code: 'IN205', name: '交互原型实验', kind: '实验技能考核', published: '11 月 18 日', score: 86 },
  { code: 'DE101', name: '设计与观察', kind: '期中考试', published: '', score: null },
]

const emptyRecords = { exams: [], grades: [] }
const records = { a: { exams, grades }, b: emptyRecords }

export function demoRecordsFor(student: DemoStudent | null) {
  return student ? records[student] : emptyRecords
}
