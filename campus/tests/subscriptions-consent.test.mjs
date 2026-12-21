/* eslint-disable test/no-import-node-test -- This suite runs in node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { getWeChatSubscriptionPrompt, prepareSubscriptionOffer } from '../src/services/subscriptions/consent.ts'

const scope = { eventKind: 'post_comment', postId: 'synthetic-post' }
const challenge = { ...scope, templateId: 'synthetic-template', nonce: 'synthetic-nonce', expiresAt: Date.now() + 300_000 }

function port(overrides = {}) {
  return {
    prepare: async () => ({ status: 'available', challenge }),
    record: async input => ({ status: 'recorded', outcome: input.outcome }),
    revoke: async () => ({ status: 'revoked' }),
    ...overrides,
  }
}

test('missing capability, wrong scope, transport failure and local mode suppress the offer', async () => {
  const prompt = () => assert.fail('preparation cannot prompt')
  assert.equal(getWeChatSubscriptionPrompt('local'), null)
  assert.equal(await prepareSubscriptionOffer(scope, null, prompt, () => true), null)
  for (const prepare of [
    async () => ({ status: 'unavailable' }),
    async () => ({ status: 'available', challenge: { ...challenge, postId: 'wrong-post' } }),
    async () => ({ status: 'available', challenge: { ...challenge, expiresAt: 1 } }),
    async () => { throw new Error('synthetic transport failure') },
  ]) {
    assert.equal(await prepareSubscriptionOffer(scope, port({ prepare }), prompt, () => true), null)
  }
})

test('native request runs in the click stack once, and posts only scope, nonce and outcome', async () => {
  const calls = []
  const record = async (input) => {
    calls.push(input)
    return { status: 'recorded', outcome: input.outcome }
  }
  const offer = await prepareSubscriptionOffer(scope, port({ record }), (templateId) => {
    calls.push(templateId)
    return Promise.resolve('accept')
  }, () => true)
  assert.deepEqual(calls, [])
  const result = offer.request()
  assert.deepEqual(calls, ['synthetic-template'])
  assert.equal(await offer.request(), 'unavailable')
  assert.equal(await result, 'accept')
  assert.deepEqual(calls[1], { ...scope, nonce: 'synthetic-nonce', outcome: 'accept' })
})

test('account change and explicit stop discard pending prompt results', async () => {
  for (const change of ['account', 'stop']) {
    let current = true
    let complete
    let revoked = false
    const offer = await prepareSubscriptionOffer(scope, port({
      record: () => assert.fail('a stale result cannot be recorded'),
      revoke: async (target) => {
        assert.deepEqual(target, scope)
        revoked = true
        return { status: 'revoked' }
      },
    }), () => new Promise(resolve => (complete = resolve)), () => current)
    const result = offer.request()
    if (change === 'account')
      current = false
    else
      assert.equal(await offer.stop(), true)
    complete('accept')
    assert.equal(await result, 'unavailable')
    assert.equal(revoked, change === 'stop')
  }
})

test('failure to persist a platform accept remains visibly unconfirmed', async () => {
  const offer = await prepareSubscriptionOffer(scope, port({
    record: async () => { throw new Error('synthetic transport failure') },
  }), async () => 'accept', () => true)
  assert.equal(await offer.request(), 'record-failed')
})

test('WeChat adapter maps only the requested template outcome and known main-switch error', async () => {
  const previous = globalThis.wx
  try {
    for (const expected of ['accept', 'reject', 'ban', 'disabled', 'error']) {
      globalThis.wx = {
        requestSubscribeMessage({ tmplIds, success, fail }) {
          assert.deepEqual(tmplIds, ['synthetic-template'])
          if (expected === 'disabled')
            fail({ errCode: 20004 })
          else
            success({ 'synthetic-template': expected === 'error' ? 'filter' : expected, 'other-template': 'accept' })
        },
      }
      assert.equal(await getWeChatSubscriptionPrompt('cloud')('synthetic-template'), expected)
    }
  }
  finally {
    if (previous === undefined)
      delete globalThis.wx
    else
      globalThis.wx = previous
  }
})
