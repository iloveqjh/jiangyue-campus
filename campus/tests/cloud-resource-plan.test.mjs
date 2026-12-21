import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { planCloudResources } from '../scripts/plan-cloud-resources.mjs'
import { createWorkerSettings } from '../scripts/prepare-worker-settings.mjs'

const declaration = { collections: { existing: [{ name: 'declared', keys: [['owner', '1'], ['_id', '-1']] }], new_media: [{ name: 'inventory', keys: [['environment', '1'], ['_id', '1']] }] } }
const snapshot = { environment: { EnvId: 'synthetic-env' }, collectionMetadata: [{ name: 'existing' }], indexes: { existing: [{ name: 'other-name', keys: [{ Name: 'owner', Direction: '1' }, { Name: '_id', Direction: '-1' }], unique: false, sparse: false, partialFilterExpression: '' }] }, databaseClientPermissions: [{ Resource: 'existing', SecurityRule: '{"read":false,"write":false}' }], storagePermissions: [{ Permission: 'READONLY' }] }

test('offline plan adds only missing resources and reuses equivalent differently named indexes', () => {
  const original = structuredClone(snapshot)
  const result = planCloudResources(snapshot, declaration)
  assert.deepEqual(result.operations.map(row => row.action), ['createCollection', 'createIndex'])
  assert.deepEqual(result.operations[0].clientRule, { read: false, write: false })
  assert.equal(result.matchedIndexes[0].actualName, 'other-name')
  assert.equal(result.readiness, 'not-approved')
  assert.deepEqual(result.destructiveOperations, [])
  assert.deepEqual(snapshot, original)
})

test('same name wrong order, unique semantics or partial filters block overwriting', () => {
  for (const index of [
    { name: 'declared', keys: [['_id', '-1'], ['owner', '1']] },
    { name: 'declared', keys: [['owner', '1'], ['_id', '-1']], unique: true },
    { name: 'declared', keys: [['owner', '1'], ['_id', '-1']], partialFilterExpression: '{"visible":true}' },
  ]) {
    const result = planCloudResources({ ...snapshot, indexes: { existing: [{ sparse: false, unique: false, partialFilterExpression: '', ...index }] } }, declaration)
    assert.ok(result.blockers.some(row => row.kind === 'index-name-conflict'))
    assert.equal(result.operations.filter(row => row.collection === 'existing').length, 0)
  }
})

test('missing or permissive rules stay blocked and malformed environment is rejected', () => {
  const result = planCloudResources({ ...snapshot, databaseClientPermissions: [] }, declaration)
  assert.ok(result.blockers.some(row => row.kind === 'unverified-client-deny'))
  assert.ok(result.blockers.some(row => row.kind === 'private-media-namespace-unverified'))
  assert.throws(() => planCloudResources({}, declaration))
})

test('locally generated scoped worker settings really authenticate the server handler while staying disabled by default', async () => {
  const require = createRequire(import.meta.url)
  const { createInternalWorker } = require('../cloudfunctions/communityApi/lib/platform/worker')
  const { memoryDb } = require('../cloudfunctions/communityApi/test-support/memory-db')
  const settings = createWorkerSettings('synthetic-env', 'synthetic-worker', 'synthetic-timer')
  assert.equal(settings.environmentVariables.COMMUNITY_WORKER_ENABLED, '0')
  assert.equal(settings.trigger.enabled, false)
  let count = 0
  const now = Date.now()
  const handler = createInternalWorker({ db: memoryDb(), clock: () => now, config: { environment: 'synthetic-env', functionName: 'synthetic-worker', triggerName: 'synthetic-timer', secret: settings.environmentVariables.COMMUNITY_WORKER_SECRET, enabled: true, internalOnlyConfirmed: true }, run: async () => count++ })
  const event = { Type: 'Timer', TriggerName: 'synthetic-timer', Time: new Date(now).toISOString(), Message: settings.trigger.CustomArgument }
  assert.deepEqual(await handler(event, { namespace: 'synthetic-env', function_name: 'synthetic-worker', request_id: 'synthetic-request' }), { status: 'completed' })
  assert.equal(count, 1)
})
