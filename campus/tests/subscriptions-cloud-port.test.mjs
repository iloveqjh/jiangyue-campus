/* eslint-disable test/no-import-node-test -- This suite runs with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCloudSubscriptionPort } = await import('../src/services/subscriptions/cloud-port.ts')
const scope = { eventKind: 'post_comment', postId: 'synthetic-post' }
const challenge = { ...scope, templateId: 'synthetic-template', nonce: 'synthetic-nonce', expiresAt: Date.now() + 1000 }

test('D cloud consent port projects only validated scope and nonce through existing API envelopes', async () => {
  const calls = []
  const port = createCloudSubscriptionPort(async (action, input) => {
    calls.push({ action, input })
    return { ok: true, data: action === 'prepareSubscription'
      ? { status: 'available', challenge }
      : action === 'recordSubscription' ? { status: 'recorded', outcome: input.outcome } : { status: 'revoked' } }
  })
  assert.deepEqual(await port.prepare({ ...scope, untrustedOpenID: 'excluded' }), { status: 'available', challenge })
  assert.deepEqual(await port.record({ ...scope, nonce: challenge.nonce, outcome: 'accept', untrustedOpenID: 'excluded' }), { status: 'recorded', outcome: 'accept' })
  assert.deepEqual(await port.revoke(scope), { status: 'revoked' })
  assert.deepEqual(calls.map(row => row.action), ['prepareSubscription', 'recordSubscription', 'revokeSubscription'])
  assert.doesNotMatch(JSON.stringify(calls), /untrusted|OpenID|excluded/)
})

test('D cloud consent port rejects malformed success, switched scope and false record acknowledgement', async () => {
  for (const response of [{}, { ok: 'true' }, { ok: true, data: [] }, { ok: true, data: { status: 'available', challenge: { ...challenge, postId: 'other' } } }]) {
    await assert.rejects(createCloudSubscriptionPort(async () => response).prepare(scope), { code: 'INVALID_RESPONSE' })
  }
  await assert.rejects(createCloudSubscriptionPort(async () => ({ ok: false, error: { code: 'ACCOUNT_DELETING' } })).prepare(scope), { code: 'ACCOUNT_DELETING' })
  await assert.rejects(createCloudSubscriptionPort(async () => ({ ok: true, data: { status: 'recorded', outcome: 'reject' } })).record({ ...scope, nonce: challenge.nonce, outcome: 'accept' }), { code: 'INVALID_RESPONSE' })
})

test('D status port validates the minimal own-scope management envelope', async () => {
  let called
  const port = createCloudSubscriptionPort(async (action, input) => {
    called = { action, input }
    return { ok: true, data: { status: 'available', canRevoke: true, untrustedIdentity: 'excluded' } }
  })
  assert.deepEqual(await port.getStatus(scope), { status: 'available', canRevoke: true })
  assert.deepEqual(called, { action: 'getSubscriptionStatus', input: scope })
  await assert.rejects(createCloudSubscriptionPort(async () => ({ ok: true, data: { status: 'available', canRevoke: 'true' } })).getStatus(scope), { code: 'INVALID_RESPONSE' })
})
