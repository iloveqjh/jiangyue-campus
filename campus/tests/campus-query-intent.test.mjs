import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const previous = { question: '附近服务台几点关门？', sourceIds: ['sample-desk'] }

test('directory names and numbers stay in search with or without a question mark or previous answer', () => {
  for (const q of ['', '　？ ', '907', '９０７？', '907 路?', '京东校园快递驿站？？', '图书馆', '学校图书馆吗？', '高数？', '校园服务', '报名材料', '开学通知', '《十万个为什么》？']) {
    assert.equal(isCampusQuestion(q), false, q)
    assert.equal(isCampusQuestion(q, previous), false, q)
  }
})

test('核实是否有把握的口语问句进入问答，普通标题和保证金仍走目录', () => {
  for (const q of ['打完球七点一刻才到饭堂，晚饭肯定还有吧', '校历标了元旦就代表肯定停课调休了？', '末班十点，十点整肯定到东门吗？', '照视频顺序学就保证跟老师进度一样？', '到那里一定开着吗']) {
    assert.equal(isCampusQuestion(q), true, q)
    assert.equal(isCampusQuestion(q, previous), true, q)
  }
  for (const q of ['保证金说明？', '《一定能学会》？', '肯定句练习', '学校图书馆吗？', '晚饭？'])
    assert.equal(isCampusQuestion(q), false, q)
})

test('natural questions and requests use Q&A even without final punctuation', () => {
  for (const q of ['907 去高铁站在哪等？', '饭堂几点开门', '请问补办校园卡要带什么', '这里收不收快递', '能不能在小程序里看校历', '本学期重修还能报名吗？', '我想知道怎么找办事窗口', '帮我看看校历', '我想找回之前收藏的帖子', '从三号门走到服务台要多久', '去高铁站该坐东边还是西边的车', '办报名手续得找谁', '图书馆现在还开着？', '没开通也能看校历？']) {
    assert.equal(isCampusQuestion(q), true, q)
  }
})

test('餐饮时段问法和补充原因前的口语问句可查询，普通目录词仍按关键词处理', () => {
  for (const q of ['早餐卖到八点半吗', '午餐供应到一点么', '饭堂晚餐供餐到六点半吗', '现在图书馆还有自习位没，我马上过去', '驿站还有推车没，箱子好重'])
    assert.equal(isCampusQuestion(q), true, q)
  for (const q of ['饭堂早餐', '午餐供应时间', '早餐卖到八点', '图书馆自习空位', '图书馆二楼，座位分布', '图书馆空位没更新', '《有空位没，青春》'])
    assert.equal(isCampusQuestion(q), false, q)
})

test('short time or campus replies inherit even a clarification with no source cards', () => {
  for (const q of ['周日呢？', '那周六下午呢', '北校区', '东区那家', '材料呢？', '那返程呢']) {
    assert.equal(isCampusQuestion(q), false, q)
    assert.equal(isCampusQuestion(q, previous), true, q)
    assert.equal(isCampusQuestion(q, { question: '你指的是哪个校区？', sourceIds: [] }), true, q)
    assert.equal(isCampusQuestion(q, { question: '', sourceIds: [] }), false, q)
  }
})
