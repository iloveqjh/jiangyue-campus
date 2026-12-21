/* eslint-disable test/no-import-node-test -- This suite runs with node --test. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import './helpers/app-loader.mjs'

const { prepareSubscriptionOffer } = await import('../src/services/subscriptions/consent.ts')
async function settle() {
  await vue.nextTick()
  await new Promise(resolve => setImmediate(resolve))
}

function harness(port) {
  const props = vue.reactive({ postId: 'synthetic-post', eventKind: 'task_update', refreshKey: 0 })
  const store = vue.reactive({ backendMode: 'cloud', backendEnvironment: 'isolated', currentUser: { id: 'synthetic-user' }, accountState: 'active', accountRevision: 0 })
  const lifecycle = {}
  const source = readFileSync(new URL('../src/pages/community/components/CommunitySubscription.vue', import.meta.url), 'utf8')
    .match(/<script[^>]*>([\s\S]*?)<\/script>/)[1]
    .replace(/^import .*$/gm, '')
  const bindings = {
    ref: vue.ref,
    watch: vue.watch,
    defineProps: () => props,
    useCommunityStore: () => store,
    createCloudSubscriptionPort: () => port,
    prepareSubscriptionOffer,
    getWeChatSubscriptionPrompt: () => async () => 'accept',
    onShow: callback => lifecycle.show = callback,
    onHide: callback => lifecycle.hide = callback,
    onUnload: callback => lifecycle.unload = callback,
    onUnmounted: callback => lifecycle.unmount = callback,
  }
  const code = ts.transpileModule(`${source}\nreturn { offer, canStop, feedback, stop }`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const effects = vue.effectScope()
  const component = effects.run(() => compileFunction(code, Object.keys(bindings))(...Object.values(bindings)))
  return { props, store, lifecycle, component, dispose: () => effects.stop() }
}

test('D UI: ready reminders retain a revoke-only control on re-entry without a new challenge', async () => {
  let ready = true
  let prepares = 0
  let revokes = 0
  const h = harness({
    getStatus: async () => ({ status: 'available', canRevoke: ready }),
    prepare: async () => {
      prepares++
      return { status: 'unavailable' }
    },
    revoke: async () => {
      revokes++
      ready = false
      return { status: 'revoked' }
    },
  })
  await settle()
  assert.equal(h.component.canStop.value, true)
  h.lifecycle.hide()
  assert.equal(h.component.canStop.value, false)
  h.lifecycle.show()
  await settle()
  assert.equal(h.component.canStop.value, true)
  assert.equal(h.component.offer.value, null)
  await h.component.stop()
  assert.equal(revokes, 1)
  assert.equal(prepares, 0)
  assert.equal(h.component.canStop.value, false)
  h.dispose()
})

test('D UI: a successful application refreshes eligibility and invalidates an earlier prompt', async () => {
  let eligible = false
  let records = 0
  const h = harness({
    getStatus: async () => ({ status: 'available', canRevoke: false }),
    prepare: async scope => eligible
      ? { status: 'available', challenge: { ...scope, templateId: 'synthetic-template', nonce: 'synthetic-nonce', expiresAt: Date.now() + 60_000 } }
      : { status: 'unavailable' },
    record: async (input) => {
      records++
      return { status: 'recorded', outcome: input.outcome }
    },
  })
  await settle()
  assert.equal(h.component.offer.value, null)
  eligible = true
  h.props.refreshKey++
  await settle()
  const old = h.component.offer.value
  assert.ok(old)
  h.props.refreshKey++
  assert.equal(await old.request(), 'unavailable')
  assert.equal(records, 0)
  h.dispose()
})

test('D UI: disabled capability and stale status results never expose controls', async () => {
  let resolve
  let prepares = 0
  const h = harness({
    getStatus: () => new Promise(done => resolve = done),
    prepare: async () => {
      prepares++
      return { status: 'unavailable' }
    },
  })
  h.store.accountRevision++
  h.store.backendMode = 'local'
  resolve({ status: 'available', canRevoke: true })
  await settle()
  assert.equal(h.component.canStop.value, false)
  assert.equal(h.component.offer.value, null)
  assert.equal(prepares, 0)
  h.dispose()
  const disabled = harness({ getStatus: async () => ({ status: 'unavailable' }) })
  await settle()
  assert.equal(disabled.component.canStop.value, false)
  assert.equal(disabled.component.offer.value, null)
  disabled.dispose()
})
