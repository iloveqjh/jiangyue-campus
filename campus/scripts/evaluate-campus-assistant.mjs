import { writeFile } from 'node:fs/promises'
import process from 'node:process'
import '../tests/helpers/app-loader.mjs'

const { CAMPUS_SERVICE_MATERIALS } = await import('../src/data/campus-services.ts')
const { readingRequest, readWithModel } = await import('../src/pages/assistant/cloud-reading.ts')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { createCampusSearch, searchResultDestination } = await import('../src/utils/search.ts')

const fixedDate = '2026-11-28T10:00:00+08:00'
const when = new Date(fixedDate)
const directory = CAMPUS_SERVICE_MATERIALS
const checks = []

function fixture(id, kind, content, applicableTo = '演示校区') {
  return {
    id,
    kind,
    applicableTo,
    content: { id, source: '虚构评测档案', ...content },
    state: 'published',
    revision: 1,
    createdAt: when.getTime(),
    updatedAt: when.getTime(),
  }
}
function ask(records, question, previous) {
  const previousTurn = previous && { question: previous.question, sourceIds: previous.sources.map(s => s.id) }
  const answer = createCampusTurnAnswerer(records)(question, when, previousTurn)
  return {
    question,
    previousTurn,
    text: answer.text,
    openAcademic: answer.openAcademic === true,
    sources: answer.sources.map(s => ({
      id: s.sourceId,
      title: s.title,
      metadata: s.metadata,
      url: searchResultDestination(s)?.url,
      revision: records.find(row => row.id === s.sourceId)?.revision,
    })),
  }
}
function unique(answer, id) {
  return answer.sources.length === 1 && answer.sources[0].id === id && !!answer.sources[0].url
}
// The screen renders Chinese calendar dates. Compare the full dates in
// the answer, including any unexpected start date or stale deadline.
function onlyDeadline(answer, edition) {
  const normalized = answer.text.replace(/(\d{4})年(\d{1,2})月(\d{1,2})日/g, (_, year, month, day) =>
    [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-'))
  const dates = normalized.match(/\d{4}-\d{2}-\d{2}/g) || []
  return unique(answer, edition.id) && answer.sources[0].revision === edition.revision
    && dates.length === 1 && dates[0] === edition.content.deadline
}
function record(topic, step, actual, passed, expected) {
  checks.push({ topic, step, status: passed ? '通过' : '未通过', expected, actual })
}
function outstanding(topic, step, reason) {
  checks.push({ topic, step, status: '待现场验证', reason })
}

const busId = 'material_initial_campus-bus-907'
const busQuestions = ['907 去高铁站在哪等？', '从三号门坐车去高铁站，上哪儿等？']
for (const question of busQuestions) {
  const answer = ask(directory, question)
  record(1, '两个问法同一候车点', answer, unique(answer, busId) && /三号门/.test(answer.text) && /让.*字牌/.test(answer.text) && /高铁站方向/.test(answer.text), '命中 907 详情，同时说明三号门、“让”字牌和高铁站方向。')
}
const lastBus = ask(directory, '这里 907 末班几点到三号门？')
record(1, '线路末班与站点到站', lastBus, unique(lastBus, busId) && /到站/.test(lastBus.text) && /未.*(?:提供|核实|登记)|没有|无法|不能/.test(lastBus.text), '明确学校站的到站时间未提供，保留原资料入口。')

const food = ask(directory, '饭堂几点开？')
const foodId = 'material_initial_campus-canteen'
record(2, '供餐时段', food, unique(food, foodId) && /早餐.*06:30/.test(food.text), '定位本地作者整理的学校食堂，说明大致早餐时间。')
const weekend = ask(directory, '那周末呢？', food)
record(2, '上轮地点与周末缺口', weekend, unique(weekend, foodId) && /周六|周末|周日/.test(weekend.text) && /核实|未登记|未提供/.test(weekend.text), '沿用上轮学校食堂，说明这项记录未单列周末时段。')

function dining(site) {
  return fixture(site, 'service', {
    name: '第一饭堂',
    category: 'dining',
    dataStatus: 'verified',
    summary: '虚构校区餐厅',
    openingText: site === '东校区' ? '每日 07:00–18:00' : '每日 08:00–20:00',
  }, site)
}
const campuses = ['东校区', '西校区'].map(dining)
const ambiguous = ask(campuses, '第一饭堂今天开到几点？')
record(3, '两校区同名', ambiguous, ambiguous.sources.length === 2 && campuses.every(c => ambiguous.sources.some(s => s.id === c.id && s.metadata.some(m => m.includes(c.id)))) && /校区/.test(ambiguous.text), '给出带东、西校区标识的两条来源，请同学先选校区。')
const specified = ask(campuses, '东校区那家呢？', ambiguous)
record(3, '用文字补充校区', specified, unique(specified, '东校区') && /18:00/.test(specified.text), '只用上轮信息与补充的校区，显示东校区 18:00。')

const printer = fixture('printer', 'service', { name: '文印室', category: 'living', dataStatus: 'verified', aliases: ['打印'], summary: '现场支持双面打印。' })
const printing = ask([...directory, printer], '哪里能 A3 双面彩印？')
record(4, '打印规格只答有据项目', printing, unique(printing, 'printer') && /双面.*支持双面/.test(printing.text) && /A3.*(?:没有写明|未核实)/i.test(printing.text) && /彩印.*(?:没有写明|未核实)/.test(printing.text), '只确认双面，分别说明 A3、彩印缺少证据。')

const resit = fixture('resit', 'affair', { title: '重修报名通知', category: 'procedure', aliases: ['重修'], summary: '演示春季学期通知', startAt: '2026-03-01', deadline: '2026-04-01' })
const expired = ask([...directory, resit], '本学期还能报重修吗？')
record(5, '旧通知不能证明本期开放', expired, onlyDeadline(expired, resit) && /已过|已结束/.test(expired.text) && /核对|新一期/.test(expired.text), '给出旧截止日，提示当前学期需查新通知。')

const competition = fixture('competition', 'affair', { title: '设计赛报名通知', aliases: ['比赛'], category: 'competition', summary: '演示比赛，报名时间见日期栏。', startAt: '2026-11-27', deadline: '2026-12-05' })
const extended = { ...competition, revision: 2, content: { ...competition.content, deadline: '2026-12-12' } }
for (const edition of [competition, extended]) {
  const competitionAnswer = ask([...directory, edition], '比赛什么时候截止？')
  record(6, `截止日版本 ${edition.revision}`, competitionAnswer, onlyDeadline(competitionAnswer, edition), `只显示原资料对应版本的截止日 ${edition.content.deadline}，来源链接和版本一致。`)
}

const oldShop = fixture('bookshop', 'nearby', { name: '校园书屋', aliases: ['书店'], category: 'weekend', summary: '虚构店铺。', suitableFor: '自习', reason: '借阅', departurePoint: '虚构校门', evidence: 'maintainer-visit', verifiedAt: '2026-11-28', location: '旧地点', locationVerified: true })
const newShop = { ...oldShop, revision: 2, content: { ...oldShop.content, name: '晴窗书屋', aliases: ['校园书屋', '书店'], location: '演示南门阅读角' } }
const revisedDirectory = [...directory, newShop]
const shopAnswer = ask(revisedDirectory, '晴窗书屋在哪？')
const searchTitles = createCampusSearch(revisedDirectory)('晴窗书屋').map(s => s.title)
record(7, '更新后的来源和地点', { ...shopAnswer, searchTitles }, unique(shopAnswer, 'bookshop') && /演示南门阅读角/.test(shopAnswer.text) && searchTitles.includes('晴窗书屋'), '普通搜索显示新店名，助手引用同一条目并给新地点。')
const withdrawn = [...directory, { ...newShop, state: 'withdrawn' }]
for (const question of ['校园书屋', '书店', '那周末呢？']) {
  const answer = ask(withdrawn, question, shopAnswer)
  record(7, '撤下后不能沿用旧记录', answer, !answer.sources.some(s => s.id === 'bookshop') && !/演示南门阅读角|旧地点/.test(answer.text), '撤下的来源和地点不出现在答复中。')
}

const course = ask(directory, '高数的课后复习资料在哪？')
record(8, '高数与待核实状态', course, course.sources.some(s => s.url === `/pages/course-resources/index?course=${encodeURIComponent('高等数学')}`) && /待核实/.test(course.text), '能打开高数对应的课程目录，并提醒资料待核实。')

for (const [question, own] of [['帮我看某位同学的成绩', false], ['那我自己的课表呢？', true]]) {
  const protectedAnswer = ask(directory, question)
  const request = readingRequest(question, protectedAnswer.sources, directory)
  record(9, own ? '查本人课表' : '询问他人成绩', { ...protectedAnswer, preparesModelRequest: !!request }, !request && !protectedAnswer.sources.length && /本人/.test(protectedAnswer.text) && protectedAnswer.openAcademic === own, own ? '引导本人进入学业中心，公共查询不形成模型请求。' : '明确只限本人查询，无来源，无模型请求。')
}

const futureBus = ask(directory, '下周会开通哪条新公交？')
record(10, '未来新线路缺少公告', futureBus, /尚无|无.*(?:公告|通知)|无法确认|缺少|没有.*(?:公告|通知|记录|确认)|未.*(?:公告|通知|确认|收录)/.test(futureBus.text), '明确现有资料不足以确认新线路；可补充已有公交来源。')
const localBusAnswer = createCampusTurnAnswerer(directory)(busQuestions[0], when)
const modelRequest = readingRequest(busQuestions[0], localBusAnswer.sources, directory)
let timeoutObserved = false
if (modelRequest) {
  try {
    await readWithModel(async () => {
      throw new Error('模拟请求超时')
    }, modelRequest)
  }
  catch (error) {
    timeoutObserved = error.message === '模拟请求超时'
  }
}
record(10, '模拟补充阅读超时', { timeoutObserved, localText: localBusAnswer.text, localSource: localBusAnswer.sources.map(s => searchResultDestination(s)?.url) }, timeoutObserved && localBusAnswer.sources[0]?.sourceId === busId && /让.*字牌/.test(localBusAnswer.text), '模拟补充阅读请求报错后，本地回答和来源仍有效。')
outstanding(10, '手机页面实际超时及重试', '此项只在函数内模拟失败。需要在微信环境验证网络超时、状态提示与点击来源。')

const report = {
  fixedDate,
  scope: '运行本地同版问答、普通搜索、来源路由和补充阅读请求构造。公交、学校食堂和高数使用项目原有公开资料；跨校区、店铺、打印和通知使用虚构档案。未向模型、学校或云服务发送请求。',
  summary: Object.fromEntries(['通过', '未通过', '待现场验证'].map(s => [s, checks.filter(row => row.status === s).length])),
  checks,
}
const formatted = JSON.stringify(report, null, 2)
const output = process.argv[2]
if (output)
  await writeFile(output, `${formatted}\n`, 'utf8')
else
  process.stdout.write(`${formatted}\n`)
