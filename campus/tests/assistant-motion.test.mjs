/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import { byClass, compileComponent, dataModule, element, renderer } from './helpers/media-component-renderer.mjs'

const motionUrl = compileComponent('../src/pages/assistant-motion/AssistantMotion.vue')
const { default: Motion } = await import(motionUrl)
const { default: Mark } = await import(compileComponent('../src/components/AssistantMark.vue', {
  '../pages/assistant-motion/AssistantMotion.vue': motionUrl,
  '../stores/home-preferences': dataModule('export const useHomePreferences = () => ({ preferences: { motion: true } })'),
}))

for (const failed of ['material', 'atlas']) {
  test(`the main portrait returns if a ready ${failed} layer fails, until a successful new pose`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const root = element('root')
    const app = renderer.createApp({ render: () => h(Mark, { animated: true, interactive: true }) })
    app.mount(root)
    t.after(() => app.unmount())
    const find = name => byClass(root, name)
    const portrait = find('moon')
    const other = failed === 'atlas' ? 'material' : 'atlas'
    const retained = find(`yue-${other}`)
    retained.props.onLoad()
    await nextTick()
    assert.ok(!find('motion-ready'))
    find(`yue-${failed}`).props.onLoad()
    await nextTick()
    t.mock.timers.tick(1600)
    await nextTick()
    assert.ok(find('yue-motion--idle'))
    assert.equal(find('motion-ready'), portrait)
    find(`yue-${failed}`).props.onError()
    await nextTick()
    assert.ok(!find('yue-motion--ready'))
    assert.ok(!find('motion-ready'))
    assert.equal(find('moon'), portrait)
    t.mock.timers.tick(2500)
    await nextTick()
    assert.ok(!find(`yue-${failed}`))
    find('moon-touch').props.onClick({ stopPropagation() {} })
    await nextTick()
    assert.equal(find(`yue-${other}`), retained)
    assert.ok(!find('motion-ready'))
    find(`yue-${failed}`).props.onLoad()
    await nextTick()
    assert.ok(find('yue-motion--ready'))
    assert.equal(find('motion-ready'), portrait)
    t.mock.timers.tick(950)
    await nextTick()
    assert.ok(find('yue-motion--idle'))
  })
}

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const root = element('root')
  const ticket = ref('greet-0')
  const ready = []
  const app = renderer.createApp({
    render: () => h(Motion, { action: ticket.value.split('-')[0], ticket: ticket.value, onReady: id => ready.push(id) }),
  })
  app.mount(root)
  t.after(() => app.unmount())
  const find = name => byClass(root, `yue-${name}`)
  const playing = () => !!find('motion--playing')
  return { find, playing, ready, ticket }
}

test('late expression image only releases the current pose and its stars', async (t) => {
  const { find, playing, ready, ticket } = fixture(t)
  find('material').props.onLoad()
  ticket.value = 'tap-1'
  await nextTick()
  t.mock.timers.tick(1200)
  assert.equal(playing(), false)
  assert.deepEqual(ready, [])
  find('atlas').props.onLoad()
  await nextTick()
  assert.equal(playing(), true)
  assert.deepEqual(ready, ['tap-1'])
})

test('shared star effects restart together with each pose and cancel when switching to still', async (t) => {
  const { find, playing, ready, ticket } = fixture(t)
  find('atlas').props.onLoad()
  find('material').props.onLoad()
  await nextTick()
  for (const next of ['tap-1', 'tap-2', 'wake-3']) {
    ticket.value = next
    await nextTick()
    assert.equal(playing(), false)
    t.mock.timers.tick(50)
    await nextTick()
    assert.equal(playing(), true)
    assert.equal(ready.at(-1), next)
  }
  ticket.value = 'success-4'
  await nextTick()
  assert.equal(ready.at(-1), 'success-4')
  ticket.value = 'celebrate-5'
  await nextTick()
  assert.equal(playing(), false)
  ticket.value = 'still-6'
  await nextTick()
  t.mock.timers.tick(1000)
  assert.deepEqual(ready, ['greet-0', 'tap-1', 'tap-2', 'wake-3', 'success-4', 'still-6'])
})

test('an image failure retains the other layer and retries only on the next active pose', async (t) => {
  const { find, playing, ready, ticket } = fixture(t)
  const body = find('material')
  body.props.onLoad()
  find('atlas').props.onError()
  await nextTick()
  assert.ok(!find('atlas'))
  ticket.value = 'still-1'
  await nextTick()
  t.mock.timers.tick(2000)
  assert.equal(playing(), false)
  assert.ok(!find('atlas'))
  ticket.value = 'check-2'
  await nextTick()
  assert.equal(find('material'), body)
  assert.ok(find('atlas'))
  assert.deepEqual(ready, [])
  ticket.value = 'reply-3'
  find('atlas').props.onLoad()
  await nextTick()
  assert.deepEqual(ready, ['reply-3'])
  assert.equal(playing(), true)
})

test('no partial moon is revealed while either layer is unavailable', async (t) => {
  const { find, playing, ready, ticket } = fixture(t)
  find('material').props.onError()
  find('atlas').props.onError()
  await nextTick()
  assert.equal(playing(), false)
  ticket.value = 'idle-1'
  await nextTick()
  find('atlas').props.onLoad()
  await nextTick()
  assert.ok(!find('motion--ready'))
  find('material').props.onLoad()
  await nextTick()
  assert.deepEqual(ready, ['idle-1'])
})
