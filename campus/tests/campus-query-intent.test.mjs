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

test('natural questions and requests use Q&A even without final punctuation', () => {
  for (const q of ['907 去高铁站在哪等？', '饭堂几点开门', '请问补办校园卡要带什么', '这里收不收快递', '能不能在小程序里看校历', '本学期重修还能报名吗？', '我想知道怎么找办事窗口', '帮我看看校历', '我想找回之前收藏的帖子', '从三号门走到服务台要多久', '去高铁站该坐东边还是西边的车', '办报名手续得找谁', '图书馆现在还开着？', '没开通也能看校历？']) {
    assert.equal(isCampusQuestion(q), true, q)
  }
})

test('short time or campus replies inherit even a clarification with no source cards', () => {
  for (const q of ['周日呢？', '那周六下午呢', '北校区', '东区那家', '材料呢？', '那返程呢']) {
    assert.equal(isCampusQuestion(q), false, q)
    assert.equal(isCampusQuestion(q, previous), true, q)
    assert.equal(isCampusQuestion(q, { question: '你指的是哪个校区？', sourceIds: [] }), true, q)
    assert.equal(isCampusQuestion(q, { question: '', sourceIds: [] }), false, q)
  }
})
