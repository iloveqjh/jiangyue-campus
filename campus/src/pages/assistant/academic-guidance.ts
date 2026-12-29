import type { useAcademicSession } from '../../stores/academic-preview-session'
import type { useCampusAccount } from '../../stores/campus-account'
import type { AcademicRecordsState } from '../../types/academic'
import type { CampusAnswer } from './answers'

export type AcademicKind = 'grades' | 'exams' | 'timetable'
export interface AcademicDestination { text: string, label: string, route: string }
export type AcademicAccess = (kind: AcademicKind) => AcademicDestination
type Gate = Pick<ReturnType<typeof useAcademicSession>, 'recordsScope' | 'academicRecordsState' | 'preview' | 'syntheticAcademicsEnabled' | 'school' | 'bound' | 'timetableSource'>
type AccountGate = Pick<ReturnType<typeof useCampusAccount>, 'timetableState' | 'timetableLoginAvailable'>

// Match the requested field separately from the person and course name.
// A classmate reporting a room change is not necessarily the person sitting the exam.
export function examAudience(input: string) {
  const q = input.normalize('NFKC').replace(/[\s-]/g, '')
  const person = q.replace(/(?:同桌|同学|[室舍]友|同屋|朋友|[他她])(?:跟我|对我)?(?:说|告诉我|提醒我|提到)/g, '')
  const other = /同桌|同学|[室舍]友|同屋|朋友|别人|他人|她|(?:^|[^其])他/.test(person)
  const personal = other || /我(?!们)|本人|自己|个人/.test(person)
  const field = /(?:考场|考室)(?!纪律|规定|规则|须知|要求|守则|管理|附近)|(?:考试|补考|缓考|期末考?)的?(?:地点|教室|座位|在哪|去哪|几号楼)/
  const where = /(?:哪[儿里]?|哪[一个间栋]{1,2}(?:教学楼|楼|地方)?|教室|几号楼|几楼|[a-z]\d{2,4})(?:参加.{0,8})?考(?![虑勤点核研证]|试报名)/i
  const exam = /考试(?!周|报名|范围)|补考|缓考|期[中末]考(?!试周|点|完)|要考/
  const room = /教室|教学楼|[几哪](?:号?楼|栋)|[楼栋座][a-z]?\d|[a-z]\d{2,4}/i
  const seat = /考号|座位号|(?:四级|六级|准考证).{0,4}考点/
  const time = /(?:考试|补考|缓考)的?(?:安排|时间|几点|几号|哪天|场次)|(?:哪天|几号|几点|什么时候|第几场)考(?![虑勤核]|试报名)/
  const record = personal && (seat.test(q) || (exam.test(q) && room.test(q)) || (time.test(q) && !/公布|发布|公示/.test(q)))
  if (!field.test(q) && !where.test(q) && !record)
    return
  return other ? 'other' : 'self'
}

const statusLabel = '查看学业服务状态'
const identityPage = '/pages/academic/identity'
const closed = '本版本学校教务服务尚未开放。可点下方按钮核对学业服务状态，也可在「我的 → 我的课表」管理本机课表，在首页查看校历。'

// Mirror the destination gates using status flags only. The assistant never needs the private records.
export function academicDestination(kind: AcademicKind, gate: Gate, account: AccountGate): AcademicDestination {
  const timetable = kind === 'timetable'
  const name = { grades: '成绩', exams: '考试安排', timetable: '课表' }[kind]
  const route = timetable ? '/pages/timetable/index?source=personal' : `/pages/academic/${kind}`
  if (gate.preview) {
    if (!gate.bound)
      return { text: '本版本学校教务服务尚未开放。本机演示使用虚构学生，可在学业中心体验演示身份。', label: '查看演示身份', route: identityPage }
    const text = timetable && gate.timetableSource === 'pending' ? '这位演示学生的课表待同步。' : `可在学业中心查看虚构学生的演示${name}。`
    return { text: `本版本学校教务服务尚未开放。${text}`, label: `查看演示${name}`, route }
  }
  if (timetable && gate.school && gate.bound) {
    const text = { ready: '可到本人课表页核对当前账号已获授权的排课。', loading: '本人的学期课表状态待核实。', pending: '本人的学期课表待同步。', denied: '本学期课表未获授权。', error: '本人的课表暂时无法读取，可到课表页重试。' }[account.timetableState]
    return { text, label: account.timetableState === 'ready' ? '打开本人课表' : '查看课表状态', route }
  }
  if (!timetable && gate.recordsScope === 'fixture') {
    const recordsState: AcademicRecordsState = gate.academicRecordsState
    const text = { ready: `上次核对时，此试点账号已获授权的模拟${name}可在学业中心查看。进入记录页会重新核实。`, loading: '本学期的模拟学业记录状态待核实。', denied: '本学期的模拟学业记录未获授权。', error: '本学期的模拟学业记录暂时无法读取，可到记录页重试。' }[recordsState]
    return { text, label: gate.academicRecordsState === 'ready' ? `查看模拟${name}` : statusLabel, route }
  }
  if (timetable ? account.timetableLoginAvailable || gate.school : gate.syntheticAcademicsEnabled) {
    const text = timetable ? '本版本已开放本人课表试点。' : '本版本只开放本机模拟成绩与考试试点。'
    const action = gate.school ? '当前账号的绑定状态尚待核实。' : '试点学生须使用已获授权的本人账号，资料以页面重新核实的结果为准。'
    return { text: text + action, label: timetable ? '查看课表试点状态' : statusLabel, route: timetable ? identityPage : route }
  }
  return { text: closed, label: statusLabel, route: timetable ? identityPage : route }
}

export function academicGuidance(own: boolean, kind: AcademicKind, access?: AcademicAccess): CampusAnswer {
  if (!own)
    return { text: '个人课表、考试和成绩仅限本人。小粤无法查询他人的学业记录，本人可到学业中心核对服务状态。', sources: [], academicKind: kind }
  const destination = access?.(kind)
  const exam = kind === 'exams' ? '考场、座位和时间请以本人获授权的排考信息或学校最新考试通知为准。' : ''
  return {
    text: `小粤无法读取你的个人教务记录。${exam}${destination?.text ?? '可在「我的 → 学业中心」核对学业服务状态。教务未开放时查不到本人记录，演示资料属于虚构学生。仍可在「我的 → 我的课表」管理本机课表，在首页查看校历。'}`,
    sources: [],
    openAcademic: true,
    academicKind: kind,
    ...(destination && { academicDestination: destination }),
  }
}
