const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { activateUser } = require('../lib/auth')
const { createMaterialDraftAI, createMaterialDraftCompletion } = require('../lib/material-draft-ai')
const { memoryDb } = require('../test-support/memory-db')

const editor = { _id: 'admin-a', publicUserId: 'editor-a', openid: 'test-editor-a', role: 'admin' }
const student = { _id: 'student-a', publicUserId: 'student-a', openid: 'test-student-a', role: 'user' }
const notice = [
  '开源校园助手黑客松报名通知',
  '发布单位：合成校园开源社',
  '面向在校学生，1 至 3 人组队。',
  '报名自 2026-12-07 起，截止 2026-12-15 18:00（北京时间）。',
  '提交队名、成员和 200 字创意简介。',
  '第一步阅读活动公告：https://hackathon.example.invalid/announcement',
  '第二步在 https://hackathon.example.invalid/apply 提交。',
].join('\n')
const input = { kind: 'affair', notice }
const draft = {
  schema: 'jy-affair-draft/v1',
  category: 'competition',
  title: '开源校园助手黑客松',
  summary: '面向在校学生的校园开源活动。',
  publisher: '合成校园开源社',
  source: '开源校园助手黑客松报名通知',
  sourceUrl: 'https://hackathon.example.invalid/announcement',
  applicableTo: '在校学生',
  startAt: '2026-12-07',
  deadline: '2026-12-15T18:00:00+08:00',
  requirements: ['1 至 3 人组队'],
  materials: ['队名、成员和 200 字创意简介'],
  process: ['阅读活动公告', '在 https://hackathon.example.invalid/apply 提交'],
}

function completed(value = draft) {
  return { finish_reason: 'stop', message: { content: JSON.stringify(value) } }
}

async function fixture(complete) {
  const db = memoryDb()
  await db.set('users', editor._id, editor)
  await db.set('users', student._id, student)
  const action = createMaterialDraftAI(db, { complete, clock: () => Date.parse('2026-12-06T16:00:00+08:00') })
  return { db, ask: (value = input, user = editor) => action(value, user) }
}

test('campus affairs send only the notice and instructions, returning an unpublished compatible draft', async () => {
  let received
  const { db, ask } = await fixture(async (request) => {
    received = request
    return completed()
  })
  assert.deepEqual(await ask({ ...input, userId: student.publicUserId, credentials: 'ignore-test-credentials' }), {
    draft: { ...draft, contact: '', aliases: [] },
  })
  assert.match(received.messages[0].content, /JSON/)
  assert.deepEqual(received.messages[1], { role: 'user', content: JSON.stringify({ notice }) })
  assert.deepEqual(received.response_format, { type: 'json_object' })
  assert.equal(received.tools, undefined)
  assert.equal(await db.count('materials', {}), 0)
  assert.equal(await db.count('course_resource_catalog', {}), 0)
})

test('learning resources keep the course suggestion, attribution, source and learning links separate', async () => {
  const resource = {
    schema: 'jy-course-resource-draft/v1',
    type: 'notes',
    title: 'Python 公开讲义',
    groupName: '程序设计基础',
    publisher: '合成教研组',
    source: '公开课程索引',
    sourceUrl: 'https://resources.example.invalid/source/python',
    url: 'https://resources.example.invalid/course/python',
    searchKeyword: 'Python 公开讲义',
  }
  const { ask } = await fixture(async () => completed(resource))
  const original = `课程：程序设计基础。合成教研组公开 Python 讲义。索引 ${resource.sourceUrl}，资源 ${resource.url}。`
  assert.deepEqual(await ask({ kind: 'course-resource', notice: original }), {
    draft: { ...resource, platform: '', description: '', appliesTo: '' },
  })
})

test('only current administrators can reserve a call, and invalid requests never reach DeepSeek', async () => {
  let calls = 0
  const { db, ask } = await fixture(async () => {
    calls++
    return completed()
  })
  await assert.rejects(() => ask(input, student), { code: 'FORBIDDEN' })
  await assert.rejects(() => ask({ kind: 'affair', notice: ' ' }), { code: 'INVALID_INPUT' })
  await assert.rejects(() => ask({ kind: 'affair', notice: '长'.repeat(6001) }), { code: 'INVALID_INPUT' })
  await assert.rejects(() => ask({ kind: '__proto__', notice }), { code: 'INVALID_INPUT' })
  await db.set('users', editor._id, { ...editor, role: 'user' })
  await assert.rejects(() => ask(), { code: 'FORBIDDEN' })
  assert.equal(calls, 0)
  assert.equal(await db.count('assistant_quotas', {}), 0)
})

test('revocation during the remote call withholds the draft and leaves no listed material', async () => {
  let db
  const setup = await fixture(async () => {
    await db.set('users', editor._id, { ...editor, role: 'user' })
    return completed()
  })
  db = setup.db
  await assert.rejects(() => setup.ask(), { code: 'FORBIDDEN' })
  assert.equal(await db.count('materials', {}), 0)
})

test('publishing fields, invented links, invalid dates, tool calls and blank output fail closed', async () => {
  for (const output of [
    completed({ ...draft, state: 'published' }),
    completed({ ...draft, materialId: 'already-published' }),
    completed({ ...draft, verifiedAt: '2026-12-06' }),
    completed({ ...draft, sourceUrl: 'https://hackathon.example.invalid' }),
    completed({ ...draft, process: ['在 https://outside.example.invalid/ 申请'] }),
    completed({ ...draft, startAt: '2026-02-30' }),
    completed({ ...draft, deadline: '2026-12-06' }),
    { finish_reason: 'length', message: { content: JSON.stringify(draft) } },
    { finish_reason: 'stop', message: { content: JSON.stringify(draft), tool_calls: [{}] } },
    { finish_reason: 'stop', message: { content: ' ' } },
  ]) {
    const { ask } = await fixture(async () => output)
    await assert.rejects(() => ask(), { code: 'AI_DRAFT_INVALID' })
  }
})

test('provider failures expose controlled errors and reserve only actual attempts', async () => {
  const unavailable = await fixture()
  await assert.rejects(() => unavailable.ask(), { code: 'AI_DRAFT_UNAVAILABLE' })
  assert.equal(await unavailable.db.count('assistant_quotas', {}), 0)

  for (const [error, code] of [
    [new Error('private provider detail'), 'AI_DRAFT_UNAVAILABLE'],
    [new DOMException('provider deadline', 'TimeoutError'), 'AI_DRAFT_TIMEOUT'],
  ]) {
    const attempt = await fixture(async () => {
      throw error
    })
    await assert.rejects(() => attempt.ask(), (actual) => {
      assert.equal(actual.code, code)
      assert.doesNotMatch(actual.message, /provider/)
      return true
    })
    assert.equal((await attempt.db.get('assistant_quotas', 'material-draft')).count, 1)
  }
})

test('parallel requests respect the independent persisted daily limit', async () => {
  let calls = 0
  const { db, ask } = await fixture(async () => {
    calls++
    return completed()
  })
  const results = await Promise.allSettled(Array.from({ length: 14 }, () => ask()))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 12)
  assert.deepEqual(results.filter(result => result.status === 'rejected').map(result => result.reason.code), ['RATE_LIMITED', 'RATE_LIMITED'])
  assert.equal(calls, 12)
  assert.equal(await db.get('assistant_quotas', 'pilot'), undefined)
})

test('DeepSeek completion uses the existing transport and key with a separate disabled-by-default switch', async () => {
  assert.equal(createMaterialDraftCompletion({ CAMPUS_ASSISTANT_MODEL_ENABLED: '1', DEEPSEEK_API_KEY: 'fake' }), undefined)
  assert.equal(createMaterialDraftCompletion({ CAMPUS_MATERIAL_DRAFT_AI_ENABLED: '1' }), undefined)
  const complete = createMaterialDraftCompletion({
    CAMPUS_ASSISTANT_MODEL_ENABLED: '0',
    CAMPUS_MATERIAL_DRAFT_AI_ENABLED: '1',
    CAMPUS_MATERIAL_DRAFT_MODEL: 'test-model',
    DEEPSEEK_API_KEY: 'fake',
  }, async (url, options) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.Authorization, 'Bearer fake')
    assert.equal(JSON.parse(options.body).model, 'test-model')
    return new Response(JSON.stringify({ choices: [completed()] }))
  })
  assert.deepEqual(await complete({ messages: [] }), completed())
})

test('the actual API wires AI drafting separately from editor verification and public reading', async () => {
  const now = Date.parse('2026-12-06T16:00:00+08:00')
  const db = memoryDb()
  const maintainer = await activateUser(db, editor.openid, now)
  await db.set('users', maintainer._id, { ...maintainer, role: 'admin' })
  await activateUser(db, student.openid, now)
  const api = createApi(db, {
    now: () => now,
    materialDraftCompletion: async () => completed(),
    moderation: { check: async () => 'pass' },
  })
  const call = (action, input, openid = editor.openid) => api({ action, input }, openid)
  assert.equal((await call('draftCampusMaterial', input, student.openid)).error.code, 'FORBIDDEN')
  const generated = await call('draftCampusMaterial', input)
  assert.equal(generated.ok, true)
  const list = () => call('listMaterials', { kind: 'affair' }, student.openid)
  assert.deepEqual((await list()).data.items, [])
  const { schema, ...fields } = generated.data.draft
  assert.equal(schema, 'jy-affair-draft/v1')
  const content = { ...fields, aliases: fields.aliases.length ? fields.aliases : undefined }
  const publish = {
    kind: 'affair',
    applicableTo: fields.applicableTo,
    content,
    clientRequestId: 'verified-hackathon',
    affairEdition: 1,
    materialSchema: 2,
  }
  assert.equal((await call('saveMaterial', publish)).error.code, 'INVALID_INPUT')
  const saved = await call('saveMaterial', { ...publish, content: { ...content, verifiedAt: '2026-12-06' } })
  assert.equal(saved.ok, true)
  const publicRow = (await list()).data.items[0]
  assert.equal(publicRow.id, saved.data.id)
  assert.equal(publicRow.content.title, fields.title)
  assert.equal(publicRow.content.sourceUrl, fields.sourceUrl)
  assert.equal(publicRow.content.verifiedAt, '2026-12-06')
})
