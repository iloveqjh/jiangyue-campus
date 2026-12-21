/* eslint-disable test/no-import-node-test -- Pure runtime projections and local temporary JSON files; no cloud, credentials or sends. */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { inspectSubscriptionMapping } from '../scripts/inspect-subscription-mapping.mjs'

const require = createRequire(import.meta.url)
const { createWechatRawClient } = require('../cloudfunctions/communityApi/lib/subscriptions/wechat-client')
const { TASK_STATUSES } = require('../cloudfunctions/communityApi/lib/tasks')
const { createPlatformReadinessHandler, scopeAuthorizationHash } = require('../tools/platform-readiness/handler.cjs')

const script = fileURLToPath(new URL('../scripts/inspect-subscription-mapping.mjs', import.meta.url))
const labels = { open: '等待协助', confirming: '等待确认', in_progress: '正在协助', awaiting_completion: '等待验收', completed: '已完成', cancelled: '已取消' }

function fixture(kind = 'post_comment') {
  const task = kind === 'task_update'
  const item = { templateId: 'synthetic-template', title: '合成通知', content: task ? '进展:{{phrase1.DATA}}' : '提醒:{{thing1.DATA}}\n时间:{{time2.DATA}}', type: 2, keywordEnums: [] }
  const row = {
    enabled: false,
    env: 'synthetic-env',
    appid: 'wx0000000000000001',
    eventKind: kind,
    templateId: item.templateId,
    version: 'v1',
    mode: 'once',
    pathPolicy: 'postDetail',
    fieldSchema: task ? [{ key: 'phrase1', source: 'taskStatus', maxLength: 5, values: { ...labels } }] : [{ key: 'thing1', source: 'commentLabel', maxLength: 20 }, { key: 'time2', source: 'occurredAt', maxLength: 16 }],
  }
  return {
    schemaVersion: 1,
    environment: row.env,
    appId: row.appid,
    metadata: { ok: true, code: 'METADATA_READ', scenario: 'selectedTemplates', transport: 'https', databaseAccess: false, subscriptionSent: false, releaseApproved: false, eligibility: 'not-assessed', providerCode: 0, items: [item] },
    mappings: [row],
  }
}

const issueCodes = input => inspectSubscriptionMapping(input).issues.map(issue => issue.code)

test('schema-compatible comment and task drafts exercise real registry/projections without activation, source attestation or mutation', () => {
  for (const kind of ['post_comment', 'task_update']) {
    const input = fixture(kind)
    const before = structuredClone(input)
    const result = inspectSubscriptionMapping(input)
    assert.equal(result.schemaCompatible, true)
    assert.equal(result.status, 'schema-compatible-needs-semantic-review')
    assert.equal(result.mappings[0].projectionChecks, kind === 'task_update' ? TASK_STATUSES.length : 1)
    for (const key of ['metadataAuthenticity', 'metadataFreshness', 'metadataTargetBinding', 'platformEligibility', 'userAuthorizationQuota'])
      assert.equal(result[key], 'not-verified')
    assert.equal(result.approval, 'not-approved')
    assert.equal(result.businessMeaning, 'requires-manual-review')
    assert.equal(result.cloudCalls + result.configurationWrites + result.subscriptionSends, 0)
    assert.doesNotMatch(JSON.stringify(result), /synthetic-template|合成通知|正在协助|thing1|enabled|DISPATCH|APP_SECRET/)
    assert.deepEqual(input, before)
  }
})

function taskRolesFixture() {
  const input = fixture()
  for (const taskRole of ['owner', 'participant']) {
    const { metadata: { items: [item] }, mappings: [row] } = fixture('task_update')
    const templateId = `synthetic-${taskRole}-template`
    input.metadata.items.push({ ...item, templateId, content: '单号:{{character_string1.DATA}}\n状态:{{phrase3.DATA}}' })
    input.mappings.push({
      ...row,
      taskRole,
      templateId,
      fieldSchema: [
        { key: 'character_string1', source: 'taskReference', maxLength: 32 },
        { ...row.fieldSchema[0], key: 'phrase3' },
      ],
    })
  }
  return input
}

test('three templates project both task roles and both task reference formats without echoing identifiers', () => {
  const input = taskRolesFixture()
  const before = structuredClone(input)
  const result = inspectSubscriptionMapping(input)
  assert.equal(result.schemaCompatible, true)
  assert.deepEqual(result.issues, [])
  assert.deepEqual(result.mappings.map(mapping => [mapping.eventKind, mapping.taskRole, mapping.projectionChecks]), [
    ['post_comment', undefined, 1],
    ['task_update', 'owner', TASK_STATUSES.length * 2],
    ['task_update', 'participant', TASK_STATUSES.length * 2],
  ])
  assert.doesNotMatch(JSON.stringify(result), /wx0000000000000001|synthetic-env|synthetic-owner-template|synthetic-participant-template|character_string1|合成通知|等待协助/)
  assert.deepEqual(input, before)
})

test('legacy comment and unscoped task drafts stay compatible when configured together', () => {
  const input = fixture()
  const { metadata: { items: [item] }, mappings: [row] } = fixture('task_update')
  const templateId = 'synthetic-legacy-task-template'
  input.metadata.items.push({ ...item, templateId })
  input.mappings.push({ ...row, templateId })
  const result = inspectSubscriptionMapping(input)
  assert.equal(result.schemaCompatible, true)
  assert.deepEqual(result.mappings.map(mapping => mapping.projectionChecks), [1, TASK_STATUSES.length])
})

test('cross-row template reuse and task role conflicts block all affected drafts', () => {
  for (const [change, code, affected] of [
    [(rows) => { rows[1].templateId = rows[0].templateId }, 'DUPLICATE_TEMPLATE_MAPPING', [0, 1]],
    [(rows) => { rows[2].taskRole = 'owner' }, 'DUPLICATE_EVENT_MAPPING', [1, 2]],
    [(rows) => { delete rows[2].taskRole }, 'CONFLICTING_TASK_ROLE_MAPPING', [1, 2]],
  ]) {
    const input = taskRolesFixture()
    change(input.mappings)
    const result = inspectSubscriptionMapping(input)
    assert.equal(result.schemaCompatible, false)
    assert.deepEqual(result.issues.filter(issue => issue.code === code).map(issue => issue.mappingIndex), affected)
    for (const index of affected)
      assert.equal(result.mappings[index].compatibleWithRuntimeAndSnapshot, false)
  }
})

test('role-scoped projections require exact selected fields and reject finite task-reference enums', () => {
  const input = taskRolesFixture()
  input.metadata.items[1].keywordEnums.push({ keywordCode: 'character_string1.DATA', enumValueList: ['0123456789abcdef0123456789abcdef'] })
  input.metadata.items[2].content = '单号:{{character_string2.DATA}}\n状态:{{phrase3.DATA}}'
  input.mappings[0].taskRole = 'private-role-value-must-not-print'
  const result = inspectSubscriptionMapping(input)
  assert.deepEqual(result.issues.filter(issue => ['RUNTIME_REGISTRY_REJECTED', 'DYNAMIC_TASK_REFERENCE_ENUM_UNSUPPORTED', 'TEMPLATE_FIELD_SET_MISMATCH'].includes(issue.code)), [
    { code: 'RUNTIME_REGISTRY_REJECTED', mappingIndex: 0 },
    { code: 'DYNAMIC_TASK_REFERENCE_ENUM_UNSUPPORTED', mappingIndex: 1 },
    { code: 'TEMPLATE_FIELD_SET_MISMATCH', mappingIndex: 2 },
  ])
  assert.doesNotMatch(JSON.stringify(result), /private-role-value-must-not-print/)
})

test('actual restricted diagnostic output survives file serialization and feeds the real runtime mapping validator', async () => {
  const input = fixture('task_update')
  const now = 1_800_000_000_000
  const authorization = 'a'.repeat(64)
  const config = { environment: input.environment, appId: input.appId, functionName: 'syntheticReadiness', scope: 'abcdef012345', issuedAt: now, expiresAt: now + 1_800_000 }
  config.tokenHash = scopeAuthorizationHash(config, authorization)
  let calls = 0
  const handler = createPlatformReadinessHandler({
    cloud: { getWXContext: () => ({ ENV: config.environment, APPID: config.appId, OPENID: 'synthetic-operator' }) },
    config,
    appSecret: 'synthetic-only',
    clock: () => now,
    createClient: createWechatRawClient,
    createModeration: () => assert.fail('metadata scenario must not initialize text moderation'),
    async fetchResponse(url) {
      calls++
      const endpoint = new URL(url)
      assert.equal(endpoint.origin, 'https://api.weixin.qq.com')
      if (endpoint.pathname === '/cgi-bin/stable_token')
        return Response.json({ access_token: 'synthetic-token', expires_in: 7200 })
      assert.equal(endpoint.pathname, '/wxaapi/newtmpl/gettemplate')
      return Response.json({ errcode: 0, errmsg: 'ok', data: [{ priTmplId: input.mappings[0].templateId, title: '合成通知', content: '进展:{{phrase1.DATA}}', type: 2, example: 'never return this example', keywordEnumValueList: [{ keywordCode: 'phrase1', enumValueList: Object.values(labels) }] }] })
    },
  })
  const metadata = await handler({ scenario: 'selectedTemplates', authorization }, { namespace: config.environment, function_name: config.functionName, request_id: 'synthetic-request' })
  const fromFile = JSON.parse(JSON.stringify({ ...input, metadata }))
  assert.equal(metadata.ok, true)
  const result = inspectSubscriptionMapping(fromFile)
  assert.equal(result.schemaCompatible, true)
  assert.equal(result.metadataAuthenticity, 'not-verified')
  assert.equal(result.approval, 'not-approved')
  assert.equal(calls, 2)
  assert.doesNotMatch(JSON.stringify(result), /synthetic-token|synthetic-operator|never return this example/)
})

test('unknown, unsuccessful or wrong-scenario metadata stays not verified instead of fabricating platform approval', () => {
  for (const metadata of [null, undefined, { ok: false, code: 'PROVIDER_REJECTED', providerCode: 48001 }, { ok: true, scenario: 'subscriptionCategories', providerCode: 0 }]) {
    const result = inspectSubscriptionMapping({ ...fixture(), metadata })
    assert.equal(result.schemaCompatible, false)
    assert.equal(result.status, 'not-verified')
    assert.ok(result.issues.some(issue => issue.code === 'SELECTED_TEMPLATES_NOT_VERIFIED'))
  }
  assert.ok(issueCodes({ ...fixture(), mappings: [] }).includes('NO_MAPPING_DRAFTS'))
})

test('unselected IDs, type 3/unknown types, wrong target and duplicate event mappings are blocked', () => {
  const absent = fixture()
  absent.mappings[0].templateId = 'synthetic-unselected'
  assert.ok(issueCodes(absent).includes('TEMPLATE_NOT_IN_SELECTED_SNAPSHOT'))
  for (const type of [3, 4, 0]) {
    const input = fixture()
    input.metadata.items[0].type = type
    assert.ok(issueCodes(input).includes('ONLY_ONCE_TEMPLATE_TYPE_SUPPORTED'))
  }
  for (const field of ['env', 'appid']) {
    const input = fixture()
    input.mappings[0][field] = 'foreign-target'
    assert.ok(issueCodes(input).includes('MAPPING_TARGET_MISMATCH'))
  }
  const duplicate = fixture()
  duplicate.mappings.push(structuredClone(duplicate.mappings[0]))
  assert.ok(issueCodes(duplicate).includes('DUPLICATE_EVENT_MAPPING'))
})

test('every actual template field must map once; extra/missing/unsupported fields do not pass from partial config', () => {
  const missing = fixture()
  missing.mappings[0].fieldSchema.pop()
  assert.ok(issueCodes(missing).includes('TEMPLATE_FIELD_SET_MISMATCH'))
  const extra = fixture()
  extra.mappings[0].fieldSchema.push({ key: 'time3', source: 'occurredAt', maxLength: 16 })
  assert.ok(issueCodes(extra).includes('TEMPLATE_FIELD_SET_MISMATCH'))
  const unsupported = fixture()
  unsupported.metadata.items[0].content = '人数:{{number1.DATA}}'
  unsupported.mappings[0].fieldSchema = [{ key: 'number1', source: 'commentLabel', maxLength: 20 }]
  assert.ok(issueCodes(unsupported).includes('RUNTIME_REGISTRY_REJECTED'))
  const repeated = fixture()
  repeated.mappings[0].fieldSchema = Array.from({ length: 2 }).fill(repeated.mappings[0].fieldSchema[0])
  assert.ok(issueCodes(repeated).includes('RUNTIME_REGISTRY_REJECTED'))
})

test('task coverage follows all current runtime statuses while comments and task-only templates need no unrelated fields', () => {
  assert.deepEqual(Object.keys(labels).sort(), [...TASK_STATUSES].sort())
  const partial = fixture('task_update')
  delete partial.mappings[0].fieldSchema[0].values.confirming
  assert.ok(issueCodes(partial).includes('TASK_STATUS_COVERAGE_INCOMPLETE'))
  assert.ok(issueCodes(partial).includes('RUNTIME_MESSAGE_PROJECTION_FAILED'))
  const unknown = fixture('task_update')
  unknown.mappings[0].fieldSchema[0].values.nonexistent = '未知'
  assert.ok(issueCodes(unknown).includes('UNKNOWN_TASK_STATUS'))
  const comment = fixture()
  comment.metadata.items[0].content = '提醒:{{thing1.DATA}}'
  comment.mappings[0].fieldSchema.pop()
  assert.equal(inspectSubscriptionMapping(comment).schemaCompatible, true)
  assert.equal(inspectSubscriptionMapping(fixture('task_update')).schemaCompatible, true, 'task-only phrase schema does not require time/comment fields')
})

test('reported enum values must cover every real projection; dynamic times cannot be proved by a finite enum', () => {
  const task = fixture('task_update')
  task.metadata.items[0].keywordEnums = [{ keywordCode: 'phrase1.DATA', enumValueList: Object.values(labels) }]
  assert.equal(inspectSubscriptionMapping(task).schemaCompatible, true)
  task.metadata.items[0].keywordEnums[0].enumValueList.pop()
  assert.ok(issueCodes(task).includes('PROJECTED_VALUE_OUTSIDE_REPORTED_ENUM'))
  const comment = fixture()
  comment.metadata.items[0].keywordEnums = [{ keywordCode: 'thing1.DATA', enumValueList: ['不匹配'] }]
  assert.ok(issueCodes(comment).includes('PROJECTED_VALUE_OUTSIDE_REPORTED_ENUM'))
  const time = fixture()
  time.metadata.items[0].keywordEnums = [{ keywordCode: 'time2.DATA', enumValueList: ['2027-01-15 16:00'] }]
  assert.ok(issueCodes(time).includes('DYNAMIC_TIME_ENUM_UNSUPPORTED'))
})

test('ambiguous metadata IDs, placeholder syntax, enum keys and private fields are rejected without trusting file declarations', () => {
  const mutations = [
    input => input.metadata.items.push(structuredClone(input.metadata.items[0])),
    input => input.metadata.items[0].keywordEnums.push({ keywordCode: 'thing9.DATA', enumValueList: ['任意'] }),
    input => input.metadata.items[0].keywordEnums.push({ keywordCode: 'thing1.DATA', enumValueList: ['任意'] }, { keywordCode: 'thing1.DATA', enumValueList: ['任意'] }),
    input => input.metadata.items[0].content = '未知:{{thing1}}',
    input => input.metadata.items[0].example = 'private',
    input => input.AppSecret = 'private',
    input => input.mappings[0].fieldSchema[0].rawComment = 'private',
    input => input.semanticApproved = true,
  ]
  for (const mutate of mutations) {
    const input = fixture()
    mutate(input)
    assert.throws(() => inspectSubscriptionMapping(input), /SUBSCRIPTION_MAPPING_INPUT_INVALID/)
  }
})

function files(t) {
  const base = mkdtempSync(path.join(tmpdir(), 'nanyue-subscription-mapping-'))
  t.after(() => {
    const target = realpathSync(base)
    assert.equal(path.dirname(target), realpathSync(tmpdir()))
    assert.ok(path.basename(target).startsWith('nanyue-subscription-mapping-'))
    rmSync(target, { recursive: true, force: true })
  })
  let next = 0
  return (value) => {
    const file = path.join(base, `synthetic-${next++}.json`)
    writeFileSync(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value))
    return file
  }
}

test('CLI reads one bounded local file without mutation, SDK/network or config output; unverified input exits nonzero', (t) => {
  const save = files(t)
  const file = save(fixture())
  const bytes = readFileSync(file)
  const success = spawnSync(process.execPath, [script, file], { encoding: 'utf8' })
  assert.equal(success.status, 0, success.stderr)
  assert.equal(JSON.parse(success.stdout).schemaCompatible, true)
  assert.equal(JSON.parse(success.stdout).approval, 'not-approved')
  assert.deepEqual(readFileSync(file), bytes)
  const unknown = spawnSync(process.execPath, [script, save({ ...fixture(), metadata: null })], { encoding: 'utf8' })
  assert.equal(unknown.status, 1)
  assert.equal(JSON.parse(unknown.stdout).status, 'not-verified')
})

test('CLI rejects escaped duplicate keys, malformed bytes, excessive arguments/size and secret values without echo', (t) => {
  const save = files(t)
  const marker = 'synthetic-private-credential-do-not-print'
  const duplicate = JSON.stringify(fixture()).replace('"schemaVersion":1', '"schemaVersion":1,"schemaVer\\u0073ion":1')
  for (const file of [save({ ...fixture(), AppSecret: marker }), save(duplicate), save(Buffer.from([0xFF])), save(' '.repeat(131_073)), `${save(fixture())}-missing-${marker}`]) {
    const result = spawnSync(process.execPath, [script, file], { encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.doesNotMatch(result.stderr, new RegExp(marker))
    assert.equal(result.stderr.includes(file), false)
  }
  assert.equal(spawnSync(process.execPath, [script, save(fixture()), 'extra'], { encoding: 'utf8' }).status, 1)
})
