const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { activateUser } = require('../lib/auth')
const { createMaterialProposalAI, createMaterialProposalDraftCompletion } = require('../lib/material-proposal-ai')
const { memoryDb } = require('../test-support/memory-db')

const at = Date.parse('2026-12-07T00:00:00+08:00')
const mainLink = 'https://campus.example.edu/notice/open-day'
const resourceLink = 'https://learn.example.edu/python?lesson=2'
const privateLink = 'https://campus.example.edu/internal?access_token=test-private-value'
const input = {
  kind: 'affair',
  notice: `校园开源实践工作坊报名。原通知（${mainLink}），准备公开的 Python 学习讲义 ${resourceLink}。假设有人误贴内部地址 ${privateLink}。`,
}
const fields = { title: '校园开源实践工作坊', sourceUrl: mainLink, note: '可先阅读 Python 学习讲义。' }

function completed(body = fields) {
  return { finish_reason: 'stop', message: { content: JSON.stringify(body) } }
}

async function fixture(complete, options = {}) {
  const db = memoryDb()
  const user = await activateUser(db, 'test-proposal-ai-student', at)
  const action = createMaterialProposalAI(db, { proposalsEnabled: true, enabled: true, complete, clock: () => at, ...options })
  return { db, user, draft: (value = input) => action(value, user) }
}

test('student drafts send only useful public input and persist neither proposals nor raw notice', async () => {
  let request
  const { db, user, draft } = await fixture(async (payload) => {
    request = payload
    return completed()
  })
  const result = await draft({ ...input, userId: 'ignored-identity', token: 'ignored-value' })
  assert.deepEqual(result, { draft: { kind: 'affair', ...fields }, sourceOptions: [mainLink, resourceLink] })
  assert.equal(request.tools, undefined)
  assert.deepEqual(request.response_format, { type: 'json_object' })
  assert.deepEqual(JSON.parse(request.messages[1].content), {
    kind: input.kind,
    notice: input.notice.replace(privateLink, '[已省略非公开链接]'),
  })
  assert.ok(!JSON.stringify(request).includes(user.openid))
  assert.equal(await db.count('materialProposals', {}), 0)
  assert.equal(await db.count('materials', {}), 0)
  assert.equal(await db.count('requests', {}), 0)
  const quota = await db.get('assistant_quotas', 'material-proposal-draft')
  assert.deepEqual(Object.keys(quota).sort(), ['_id', 'accounts', 'count', 'day'])
  assert.equal(quota.count, 1)
})

test('an invented link leaves source blank and returns only admissible links from pasted text', async () => {
  const { draft } = await fixture(async () => completed({ ...fields, sourceUrl: 'https://fabricated.example.edu/notice', note: `阅读讲义 ${resourceLink}` }))
  assert.deepEqual(await draft({ ...input, kind: 'course-resource' }), {
    draft: { kind: 'course-resource', title: fields.title, sourceUrl: '', note: '阅读讲义' },
    sourceOptions: [mainLink, resourceLink],
  })
  const { draft: noLinks } = await fixture(async () => completed())
  assert.deepEqual(await noLinks({ kind: 'affair', notice: '请阅读校团委发布的春季比赛通知。' }), {
    draft: { kind: 'affair', ...fields, sourceUrl: '' },
    sourceOptions: [],
  })
})

test('a labelled competition source survives Markdown escapes and an omitted model link', async () => {
  const official = 'https://nexushk.tech/university'
  const homepage = 'https://nexushk.tech/'
  const sample = {
    kind: 'affair',
    notice: String.raw`Hackbridge × neXus AI Hackathon 2027
团队 3 至 5 人，可以跨学校组队。
官网在这里：https\://nexushk.tech/university
总入口：https:\/\/nexushk.tech/
勿使用内部预览 https\://nexushk.tech/demo?%74oken=private-marker。`,
  }
  const { draft } = await fixture(async ({ messages }) => {
    const { notice } = JSON.parse(messages[1].content)
    assert.ok(notice.includes(official))
    assert.ok(notice.includes(homepage))
    assert.ok(!notice.includes('private-marker'))
    return completed({ title: 'Hackbridge × neXus AI 黑客松', note: '团队 3 至 5 人。' })
  })
  assert.deepEqual(await draft(sample), {
    draft: { kind: 'affair', title: 'Hackbridge × neXus AI 黑客松', sourceUrl: official, note: '团队 3 至 5 人。' },
    sourceOptions: [official, homepage],
  })
})

test('AI Markdown wrappers and long optional fields keep a usable draft within form limits', async () => {
  const firstSentence = `${'甲'.repeat(340)}。`
  const recovered = { ...fields, title: `${'甲'.repeat(99)}𠮷`, note: `${firstSentence + '乙'.repeat(230)}。` }
  const { draft } = await fixture(async () => ({
    finish_reason: 'stop',
    message: { content: `\`\`\`json\n${JSON.stringify(recovered)}\n\`\`\`` },
  }))
  const { draft: result } = await draft()
  assert.equal(result.title, '甲'.repeat(99))
  assert.equal(result.note, firstSentence)
  assert.equal(result.sourceUrl, mainLink)
})

test('the cloud editor uses the same bracketed original URL and drops protected fragment links before dispatch', async () => {
  const guide = 'https://library.example.invalid/path_(v2)'
  const source = 'https://events.example.invalid/the-original'
  const notice = `合成竞赛资料。参考 [指南](${guide})。\n原文出处：${source
  }\n内部预览 https://docs.example.invalid/#/view?%74oken=private-marker。`
  const { draft } = await fixture(async ({ messages }) => {
    const input = JSON.parse(messages[1].content)
    assert.ok(input.notice.includes(guide))
    assert.ok(!input.notice.includes('private-marker'))
    return completed({ title: '合成竞赛', sourceUrl: '', note: '参赛前请核对。' })
  })
  const result = await draft({ kind: 'affair', notice })
  assert.deepEqual(result.sourceOptions, [source, guide])
  assert.equal(result.draft.sourceUrl, source)
})

test('both gates and active login are required in the real API without opening administrator tools', async () => {
  const db = memoryDb()
  const openid = 'student-ai-proposal-api'
  await activateUser(db, openid, at)
  let calls = 0
  const complete = async () => {
    calls++
    return completed()
  }
  for (const [switches, expected] of [
    [{ materialProposalAIEnabled: true }, 'FORBIDDEN'],
    [{ materialProposalsEnabled: true }, 'AI_DRAFT_UNAVAILABLE'],
  ]) {
    const api = createApi(db, { ...switches, materialProposalDraftCompletion: complete })
    assert.equal((await api({ action: 'draftMaterialProposal', input }, openid)).error.code, expected)
  }
  assert.equal(calls, 0)
  const api = createApi(db, { materialProposalsEnabled: true, materialProposalAIEnabled: true, materialProposalDraftCompletion: complete })
  assert.equal((await api({ action: 'draftMaterialProposal', input }, 'never-activated')).error.code, 'ACCOUNT_REQUIRED')
  assert.equal((await api({ action: 'draftMaterialProposal', input }, '')).error.code, 'UNAUTHORIZED')
  assert.equal((await api({ action: 'draftCampusMaterial', input }, openid)).error.code, 'FORBIDDEN')
  assert.equal((await api({ action: 'draftMaterialProposal', input }, openid)).ok, true)
  assert.equal(calls, 1)
})

test('the draft validates input and rejects privileged fields and incomplete model responses', async () => {
  for (const response of [
    completed({ ...fields, verifiedAt: '2026-12-06' }),
    completed({ ...fields, proposalId: 'published' }),
    completed({ ...fields, title: ' ' }),
    completed({ ...fields, note: ['备注'] }),
    { finish_reason: 'stop', message: { content: '候选内容不包含完整 JSON。' } },
    { finish_reason: 'length', message: { content: JSON.stringify(fields) } },
    { finish_reason: 'stop', message: { content: JSON.stringify(fields), tool_calls: [{}] } },
  ]) {
    const { draft } = await fixture(async () => response)
    await assert.rejects(() => draft(), { code: 'AI_DRAFT_INVALID' })
  }
  let calls = 0
  const { db, draft } = await fixture(async () => {
    calls++
    return completed()
  })
  await assert.rejects(() => draft({ kind: 'affair', notice: '长'.repeat(6001) }), { code: 'INVALID_INPUT' })
  await assert.rejects(() => draft({ kind: 'bus', notice: '公开资料。' }), { code: 'INVALID_INPUT' })
  assert.equal(calls, 0)
  assert.equal(await db.count('assistant_quotas', {}), 0)
})

test('the draft accepts campus services and nearby places without creating any proposal or material', async () => {
  const receivedKinds = []
  const { db, draft } = await fixture(async ({ messages }) => {
    receivedKinds.push(JSON.parse(messages[1].content).kind)
    return completed()
  })
  for (const kind of ['service', 'nearby']) {
    const result = await draft({ ...input, kind })
    assert.equal(result.draft.kind, kind)
    assert.equal(result.draft.sourceUrl, mainLink)
  }
  assert.deepEqual(receivedKinds, ['service', 'nearby'])
  assert.equal(await db.count('materialProposals', {}), 0)
  assert.equal(await db.count('materials', {}), 0)
})

test('provider failure and mid-request account deletion never expose a response or provider details', async () => {
  const { draft: absent } = await fixture()
  await assert.rejects(() => absent(), { code: 'AI_DRAFT_UNAVAILABLE' })
  const { draft: timedOut } = await fixture(async () => {
    throw new DOMException('private-provider-detail', 'TimeoutError')
  })
  await assert.rejects(() => timedOut(), error => error.code === 'AI_DRAFT_TIMEOUT' && !error.message.includes('private-provider-detail'))
  const { draft: providerError } = await fixture(async () => {
    throw new Error('private-provider-detail')
  })
  await assert.rejects(() => providerError(), error => error.code === 'AI_DRAFT_UNAVAILABLE' && !error.message.includes('private-provider-detail'))
  const setup = await fixture(async () => {
    await setup.db.set('users', setup.user._id, { ...setup.user, deletion: { stage: 0 } })
    return completed()
  })
  await assert.rejects(() => setup.draft(), { code: 'ACCOUNT_DELETING' })
  assert.equal(await setup.db.count('materialProposals', {}), 0)
})

test('concurrent attempts are capped independently per account and environment', async () => {
  let calls = 0
  const { db, draft } = await fixture(async () => {
    calls++
    return completed()
  })
  const attempts = await Promise.allSettled(Array.from({ length: 5 }, () => draft()))
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 3)
  assert.deepEqual(attempts.filter(result => result.status === 'rejected').map(result => result.reason.code), ['RATE_LIMITED', 'RATE_LIMITED'])
  assert.equal(calls, 3)
  assert.equal(await db.get('assistant_quotas', 'material-draft'), undefined)
  assert.equal(await db.get('assistant_quotas', 'pilot'), undefined)
  const day = Math.floor((at + 8 * 3600_000) / 86400_000)
  await db.set('assistant_quotas', 'material-proposal-draft', { day, count: 60, accounts: {} })
  await assert.rejects(() => draft(), { code: 'RATE_LIMITED' })
  assert.equal(calls, 3)
})

test('student AI has its own opt-in but retains the existing DeepSeek host, timeout and key handling', async () => {
  const env = { MATERIAL_PROPOSALS_ENABLED: '1', MATERIAL_PROPOSAL_AI_ENABLED: '1', MATERIAL_PROPOSAL_AI_MODEL: 'student-test', DEEPSEEK_API_KEY: 'synthetic-key' }
  assert.equal(createMaterialProposalDraftCompletion({ ...env, MATERIAL_PROPOSAL_AI_ENABLED: '0' }), undefined)
  assert.equal(createMaterialProposalDraftCompletion({ ...env, MATERIAL_PROPOSALS_ENABLED: '0' }), undefined)
  assert.equal(createMaterialProposalDraftCompletion({ ...env, DEEPSEEK_API_KEY: '' }), undefined)
  const completion = createMaterialProposalDraftCompletion(env, async (url, config) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions')
    assert.equal(config.redirect, 'error')
    assert.ok(config.signal instanceof AbortSignal)
    assert.equal(config.headers.Authorization, 'Bearer synthetic-key')
    assert.equal(JSON.parse(config.body).model, 'student-test')
    return new Response(JSON.stringify({ choices: [completed()] }))
  })
  assert.deepEqual(await completion({ messages: [] }), completed())
})
