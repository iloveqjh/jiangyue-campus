import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { askCampusAgent, resolveAgentReply } = await import('../src/pages/assistant/agent.ts')
const { readWithModel, readingRequest } = await import('../src/pages/assistant/cloud-reading.ts')
const src = { sourceId: 'bus', type: 'campus-service' }
const row = { id: 'bus', kind: 'service', state: 'published', revision: 2 }
const question = '907从哪里等车'
const request = { question, materialId: 'bus', revision: 2 }

test('AI source reading is offered for one current record and leaves structured or ambiguous answers intact', () => {
  assert.deepEqual(readingRequest(question, [src], [row]), request)
  for (const input of [[question, [src, src], [row]], [question, [src], [{ ...row, state: 'withdrawn' }]], [question, [], [row]], ['这里有Ａ３双面吗', [src], [row]], ['那周末呢', [src], [row]]])
    assert.equal(readingRequest(...input), undefined)
  assert.equal(readingRequest('907 的位置发到 student@example.invalid', [src], [row]), undefined)
})

test('the client displays a model excerpt only for the same material and revision', async () => {
  const data = { mode: 'model', text: '三号门外等车。', materialId: 'bus', revision: 2 }
  assert.equal(await readWithModel(async (action, input) => {
    assert.equal(action, 'answerCampusQuestion')
    assert.deepEqual(input, request)
    return { ok: true, data }
  }, request), data.text)
  for (const invalid of [null, { ok: false }, { ok: true, data: { mode: 'lookup' } }, { ok: true, data: { ...data, revision: 3 } }, { ok: true, data: { ...data, materialId: 'other' } }])
    assert.equal(await readWithModel(async () => invalid, request), undefined)
})

test('agent accepts a source outside the local hits only while its current revision matches', async () => {
  const item = { ...row, kind: 'service', applicableTo: '合成试点', content: { name: '试点驿站', summary: '北侧二楼', category: 'express' } }
  const wire = { mode: 'answer', text: '北侧二楼', sources: [{ materialId: item.id, revision: 2 }] }
  const reply = await askCampusAgent(async (action, input) => {
    assert.equal(action, 'askCampusAgent')
    assert.deepEqual(input, { question: '包裹去哪里拿' })
    return { ok: true, data: wire }
  }, '包裹去哪里拿', { question: '我的成绩', sourceIds: ['x'] })
  const now = new Date('2026-11-28T10:00:00+08:00')
  assert.equal(resolveAgentReply(reply, [item], now)?.sources[0].sourceId, item.id)
  for (const stale of [[{ ...item, revision: 3 }], [{ ...item, state: 'withdrawn' }], []])
    assert.equal(resolveAgentReply(reply, stale, now), undefined)
  assert.equal(await askCampusAgent(async () => assert.fail('private query left the page'), '同桌的课表'), undefined)
  assert.equal(await askCampusAgent(async () => ({ ok: true, data: { ...wire, sources: [] } }), '怎么去？'), undefined)
})
