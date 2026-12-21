/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { effectScope, nextTick, reactive } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'

const path = new URL('../src/pages/community/components/SubscriptionOffer.vue', import.meta.url)
const { descriptor } = parse(readFileSync(path, 'utf8'))
const script = compileScript(descriptor, { id: 'subscription-offer-regression' })
const { outputText } = ts.transpileModule(script.content, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
})
const moduleCode = outputText.replace(/from ['"]vue['"]/g, `from ${JSON.stringify(import.meta.resolve('vue'))}`)
const { default: OfferView } = await import(`data:text/javascript,${encodeURIComponent(moduleCode)}`)

async function fixture(props, run) {
  const scope = effectScope()
  try {
    const input = reactive(props)
    const view = scope.run(() => OfferView.setup(input, { expose: () => {} }))
    await run(view, input)
  }
  finally {
    scope.stop()
  }
}

test('one-time reminder becomes revocable after confirmed acceptance and keeps retry when revocation is uncertain', async () => {
  let complete
  let stops = 0
  await fixture({
    offer: {
      request: () => new Promise((resolve) => { complete = resolve }),
      stop: async () => ++stops === 2,
    },
    checkCanStop: async () => assert.fail('confirmed acceptance does not require manual lookup'),
  }, async (view) => {
    assert.equal(view.action.value, 'subscribe')
    await view.stop()
    assert.equal(stops, 0)
    const pending = view.request()
    assert.equal(view.busy.value, true)
    await view.request()
    await view.stop()
    assert.equal(stops, 0)
    complete('accept')
    await pending
    assert.equal(view.action.value, 'stop')
    await view.stop()
    assert.equal(view.action.value, 'stop')
    await view.stop()
    assert.equal(view.action.value, null)
    assert.match(view.feedback.value, /已撤回/)
  })
})

test('ambiguous recording offers status lookup and ignores the old scope when an offer changes', async () => {
  let complete
  await fixture({
    offer: { request: async () => 'record-failed', stop: async () => assert.fail('no confirmed subscription') },
    checkCanStop: () => new Promise((resolve) => { complete = resolve }),
  }, async (view, props) => {
    await view.request()
    assert.equal(view.action.value, 'check')
    const check = view.check()
    complete(null)
    await check
    assert.equal(view.action.value, 'check')
    const previousScope = view.check()
    props.offer = { request: async () => 'reject', stop: async () => assert.fail('no confirmed subscription') }
    await nextTick()
    complete(true)
    await previousScope
    assert.equal(view.action.value, 'subscribe')
    await view.request()
    assert.equal(view.action.value, null)
  })
})
