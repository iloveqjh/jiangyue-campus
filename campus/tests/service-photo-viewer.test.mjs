/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import { byClass, compileComponent, element, renderer } from './helpers/media-component-renderer.mjs'

const { default: Viewer } = await import(compileComponent('../src/components/ServicePhotoViewer.vue'))

function photoEvent(node, detail) {
  const dataset = { session: node.props['data-session'], photo: node.props['data-photo'] }
  return { currentTarget: { dataset }, detail }
}

function fixture(t) {
  const urls = ['first', 'second']
  const active = ref(urls[0])
  const root = element('root')
  const app = renderer.createApp({
    render: () => h(Viewer, { urls, 'activeUrl': active.value, 'onUpdate:activeUrl': url => active.value = url }),
  })
  app.mount(root)
  t.after(() => app.unmount())
  const find = name => byClass(root, `photo-viewer-${name}`)
  const actions = () => find('footer').children.filter(node => node.tag === 'button')
  return { active, find, actions }
}

test('closing the service album ignores a delayed swipe and image failure from its old swiper', async (t) => {
  const { active, find, actions } = fixture(t)
  const swiper = find('swiper')
  const firstImage = find('image')
  swiper.props.onChange(photoEvent(swiper, { current: 1, source: 'touch' }))
  await nextTick()
  assert.equal(active.value, 'second')
  find('header').children[0].props.onTap()
  await nextTick()
  assert.equal(active.value, '')
  swiper.props.onChange(photoEvent(swiper, { current: 0, source: 'touch' }))
  firstImage.props.onError(photoEvent(firstImage))
  await nextTick()
  assert.equal(active.value, '')
  active.value = 'first'
  await nextTick()
  firstImage.props.onError(photoEvent(firstImage))
  swiper.props.onChange(photoEvent(swiper, { current: 1, source: 'touch' }))
  await nextTick()
  assert.equal(active.value, 'first')
  assert.equal(actions()[1].props.disabled, false)
  const current = find('image')
  current.props.onError(photoEvent(current))
  await nextTick()
  assert.equal(actions()[1].props.disabled, true)
})

test('a late error from the enlarged service photo cannot mark the next photo as failed', async (t) => {
  const { active, find, actions } = fixture(t)
  actions()[1].props.onTap()
  await nextTick()
  const enlarged = find('image')
  assert.equal(enlarged.props.src, 'first')
  actions()[2].props.onTap()
  await nextTick()
  assert.equal(active.value, 'second')
  enlarged.props.onError(photoEvent(enlarged))
  await nextTick()
  assert.equal(actions()[1].props.disabled, false)
  assert.equal(actions()[2].props.disabled, true)
  assert.equal(find('count').text, '2 / 2')
})

test('a zoomed photo ignores a stale swipe and a real decode failure still permits paging', async (t) => {
  const { active, find, actions } = fixture(t)
  const previous = find('swiper')
  actions()[1].props.onTap()
  await nextTick()
  previous.props.onChange(photoEvent(previous, { current: 1, source: 'touch' }))
  assert.equal(active.value, 'first')
  const enlarged = find('image')
  enlarged.props.onError(photoEvent(enlarged))
  await nextTick()
  assert.equal(actions()[1].props.disabled, true)
  const swiper = find('swiper')
  swiper.props.onChange(photoEvent(swiper, { current: 1, source: 'touch' }))
  await nextTick()
  assert.equal(active.value, 'second')
  assert.equal(actions()[1].props.disabled, false)
})
