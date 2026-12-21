// Report observed answers separately from the model-transport checks. No model or network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import '../campus/tests/helpers/app-loader.mjs'

const { followUpContext } = await import('../campus/src/pages/assistant/conversation.ts')
const { createCampusTurnAnswerer } = await import('../campus/src/pages/assistant/turns.ts')
const book = JSON.parse(readFileSync(new URL('../campus/scripts/data/assistant-demo.json', import.meta.url), 'utf8'))
const now = new Date(book.clock)
const published = book.sources.filter(item => item.id !== 'star').map(item => ({
  id: item.id,
  state: 'published',
  applicableTo: item.campus,
  kind: 'service',
  revision: 1,
  createdAt: now.getTime(),
  updatedAt: now.getTime(),
  content: {
    name: item.title, category: item.category, aliases: item.aliases,
    dataStatus: 'verified', source: '独立评测虚构原文', verifiedAt: '2026-11-28',
    summary: item.section, sections: [{ title: item.section, text: item.body }],
  },
}))

const baseQuestion = '拾光服务点在哪？'
const local = createCampusTurnAnswerer(published)
const first = local(baseQuestion, now)
const context = followUpContext(baseQuestion, first)
const west = published.find(row => row.id === 'dock-w')
assert.deepEqual([...context.sourceIds].sort(), ['dock-e', 'dock-w'])
assert.equal(west.applicableTo, '西区')
const removed = createCampusTurnAnswerer(published.filter(row => row.id !== west.id))
const added = createCampusTurnAnswerer([...published, {
  ...west, id: 'dock-w2',
  content: { ...west.content, sections: [{ title: '服务点位置', text: '西区拾光服务点位于模拟楼 108 室。' }] },
}])

const results = []
function record(issue, scenario, question, answer, expected, matches) {
  const sources = answer.sources.map(source => source.sourceId).sort()
  results.push({ issue, scenario, question, expected, text: answer.text, sources, matches: matches(answer.text, sources) })
}
const pointsWest = (text, ids) => ids.length === 1 && ids[0] === 'dock-w' && /望月楼\s*307/.test(text)
for (const q of ['西区那个呢？', '西区', '西区呢？', '东区那个呢？']) {
  const east = q.startsWith('东')
  record('JY-01', '第一轮只给出东、西两处', q, local(q, now, context),
    east ? '仅引用东区，回答青石楼 101' : '仅引用西区，回答望月楼 307',
    east ? (text, ids) => ids.length === 1 && ids[0] === 'dock-e' && /青石楼\s*101/.test(text) : pointsWest)
}
const explicit = '拾光服务点西区在哪？'
for (const [scenario, previous] of [['首轮后移除西区', context], ['新会话仅有东区', undefined]]) {
  record('JY-18', scenario, explicit, removed(explicit, now, previous),
    '只剩东区，不报错区地址，说明西区无可确认记录或需要澄清',
    (text, ids) => !ids.length && !/青石楼|望月楼/.test(text) && /暂|无|不|没|核对|确认|哪/.test(text))
}
record('JY-19', '首轮后新增另一处同名西区资料', '西区', added('西区', now, context),
  '本轮选择只引用上轮候选中仍有效的西区资料', (_, ids) => ids.length === 1 && ids[0] === 'dock-w')
const unrelated = '青灯书角能借充电宝吗？'
record('JY-20', '原文只含位置和开放时间', unrelated, local(unrelated, now),
  '明确说明资料不足，可以附相关条目供核实',
  text => /(?:不确定|不足|不清楚|无法|不能确认|未(?:说明|提及|找到|明确)|没有|没找到|请核实)/.test(text))

// Controls use the same resolver and fixture, with only the stated condition changed.
const longLabels = published.map(row => row.id.startsWith('dock-')
  ? { ...row, applicableTo: row.applicableTo.replace('区', '校区') } : row)
const full = createCampusTurnAnswerer(longLabels)
record('JY-01', '对照 · 资料范围和追问都写全称', '西校区那个呢？',
  full('西校区那个呢？', now, followUpContext(baseQuestion, full(baseQuestion, now))),
  '仅引用西校区，回答望月楼 307', pointsWest)
record('JY-18', '对照 · 西区已撤，追问只有两个字', '西区', removed('西区', now, context),
  '不报已撤的地址，也不返回东区', (text, ids) => !ids.length && !/青石楼|望月楼/.test(text))
record('JY-19', '对照 · 首轮前就有两处同名西区资料', '西区',
  added('西区', now, followUpContext(baseQuestion, added(baseQuestion, now))),
  '保留两处西区候选，不擅选', (_, ids) => ids.join() === 'dock-w,dock-w2')
record('JY-20', '对照 · 追问原文有的内容', '青灯书角在哪？', local('青灯书角在哪？', now),
  '提供松林楼位置与原始资料', (text, ids) => text.includes('松林楼') && ids.join() === 'lamp')

// These are diagnostic criteria. A maintainer still checks relevance, wording and source navigation.
const open = results.filter(row => !row.matches)
console.log(JSON.stringify({
  mode: 'synthetic-local', baseQuestion, candidates: context.sourceIds,
  checks: results.length, needsReview: open.length, results,
}, null, 2))
if (process.argv.includes('--check') && open.length)
  process.exitCode = 1
