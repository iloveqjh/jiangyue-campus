import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { reactive } from 'vue'
import { activateUser } from '../cloudfunctions/communityApi/lib/auth.js'
import { createProductFeedbackActions } from '../cloudfunctions/communityApi/lib/product-feedback.js'
import { memoryDb } from '../cloudfunctions/communityApi/test-support/memory-db.js'
import { byClass, compileComponent, dataModule, element, gate, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

const { default: Pictures } = await import(compileComponent('../src/pages/feedback/FeedbackPictures.vue'))
const cloudPicturesUrl = compileComponent('../src/pages/feedback/FeedbackPictures.vue', {
  '../../repositories/community/runtime': dataModule('export const communityBackend = "cloud"; export const cloudTransport = async () => ({ ok: true, data: { access: true } })'),
  './repository': dataModule('export const createProductFeedbackMediaPorts = () => ({ read: globalThis.uni.feedbackReadPort })'),
})

test('opening a feedback screenshot from an already rendered ticket observes reassignment', async (t) => {
  let assigned = true
  const urls = []
  const prior = globalThis.uni
  globalThis.uni = { previewImage: options => urls.push(options) }
  const repository = {
    readLocalImage(id, ticket) {
      if (!assigned || ticket !== 'synthetic-ticket')
        throw new Error('已经转交给其他维护者')
      return `synthetic-local-${id}`
    },
  }
  const surface = element('root')
  const app = renderer.createApp(Pictures, { repository, scopeKey: 'isolated', readonly: true, feedbackId: 'synthetic-ticket', assetIds: ['first', 'second'] })
  app.mount(surface)
  t.after(() => {
    app.unmount()
    globalThis.uni = prior
  })
  await tick()
  await byClass(surface, 'photo').props.onTap()
  assert.deepEqual(urls, [{ current: 'synthetic-local-first', urls: ['synthetic-local-first', 'synthetic-local-second'] }])
  assigned = false
  await byClass(surface, 'photo').props.onTap()
  await tick()
  assert.equal(urls.length, 1, 'a fresh opening must check access again')
  assert.equal(byClass(surface, 'photo'), undefined)
})

test('shared feedback preview discards an in-progress opening when the page is hidden', async (t) => {
  const { default: CloudPictures } = await import(cloudPicturesUrl)
  const pending = gate()
  const opened = []
  const released = []
  let readingAgain = false
  const priorWx = globalThis.wx
  const priorUni = globalThis.uni
  globalThis.wx = { getFileSystemManager: () => ({}) }
  globalThis.uni = {
    previewImage: options => opened.push(options),
    feedbackReadPort: {
      resolve: async ({ postId, assetId }) => {
        assert.equal(postId, 'synthetic-ticket')
        return { locator: assetId }
      },
      download: async () => readingAgain ? pending.hold('second-read') : 'first-read',
      release: path => released.push(path),
    },
  }
  const surface = element('root')
  const app = renderer.createApp(CloudPictures, { repository: {}, scopeKey: 'isolated', readonly: true, feedbackId: 'synthetic-ticket', assetIds: ['first'] })
  const vm = app.mount(surface)
  t.after(() => {
    app.unmount()
    globalThis.wx = priorWx
    globalThis.uni = priorUni
  })
  await tick()
  readingAgain = true
  const opening = byClass(surface, 'photo').props.onTap()
  await pending.ready
  for (const hide of vm.$.onHide) hide()
  pending.release()
  await opening
  await tick()
  assert.deepEqual(opened, [])
  assert.deepEqual(released.sort(), ['first-read', 'second-read'])
  assert.equal(byClass(surface, 'photo'), undefined)
})

function containsText(node, text) {
  return node.text.includes(text) || node.children.some(child => containsText(child, text))
}

const scenarios = {
  single: 'a denied screenshot on a readable ticket preserves the body and other screenshots',
  transfer: 'a denied screenshot on a transferred ticket removes the whole rendered detail',
  hide: 'a ticket recheck cannot restore private content while the page is hidden',
  switch: 'a ticket recheck cannot restore the prior account after switching identity',
}
for (const [scenario, title] of Object.entries(scenarios)) {
  test(title, async (t) => {
    const db = memoryDb()
    const actions = createProductFeedbackActions(db, {
      moderation: { check: async () => 'pass' },
      productFeedbackMedia: { async attach() {} },
    })
    const student = await activateUser(db, 'fixture-student', 1)
    const [first, second] = await Promise.all(['fixture-first', 'fixture-second'].map(async (name) => {
      const account = await activateUser(db, name, 1)
      account.role = 'admin'
      await db.set('users', account._id, account)
      return account
    }))
    const row = await actions.submitProductFeedback({ category: 'bug', content: '合成正文', contact: 'demo@example.invalid', sourcePage: '/pages/profile', appVersion: '2.0.0', clientRequestId: 'open', mediaAssetIds: ['original'] }, student)
    const feedbackId = row.id
    const appended = await actions.appendProductFeedback({ feedbackId, content: '合成补充', mediaAssetIds: ['followup'], expectedRevision: row.revision, clientRequestId: 'append' }, student)
    const assigned = await actions.assignProductFeedback({ feedbackId, expectedRevision: appended.revision, clientRequestId: 'claim' }, first)
    const priorUni = globalThis.uni
    const priorWx = globalThis.wx
    const pending = gate()
    let reads = 0
    let missing = ''
    const opened = []
    const community = reactive({ initialize: async () => {}, accountState: 'active', accountRevision: 1, currentUser: first.publicUserId })
    globalThis.wx = { getFileSystemManager: () => ({}) }
    globalThis.uni = {
      previewImage: options => opened.push(options),
      community,
      feedbackRepository: {
        mode: 'cloud',
        actor: () => ({ id: community.currentUser, isMaintainer: true }),
        listQueue: async () => ({ items: [], hasMore: false }),
        listMaintainers: async () => ({ items: [], hasMore: false }),
        async get(id) {
          assert.equal(id, feedbackId)
          if (++reads === 2)
            await pending.hold()
          return actions.getProductFeedback({ feedbackId }, first)
        },
      },
      feedbackReadPort: {
        async resolve({ postId, assetId }) {
          assert.equal(postId, feedbackId)
          const ticket = await actions.getProductFeedback({ feedbackId }, first)
          if (assetId === missing || ![...ticket.mediaAssetIds, ...ticket.entries.flatMap(entry => entry.mediaAssetIds)].includes(assetId))
            throw Object.assign(new Error('单图暂不可读'), { code: 'MEDIA_UNAVAILABLE' })
          return { locator: assetId }
        },
        download: async id => `fixture-${id}`,
        release() {},
      },
    }
    const { default: Page } = await import(compileComponent('../src/pages/feedback/index.vue', {
      './FeedbackPictures.vue': cloudPicturesUrl,
      './repository': dataModule('export const createProductFeedbackRepository = () => globalThis.uni.feedbackRepository'),
      '../../stores/community': dataModule('export const useCommunityStore = () => globalThis.uni.community'),
    }))
    const surface = element('root')
    const app = renderer.createApp(Page)
    app.component('picker', { render: () => null })
    t.after(() => {
      app.unmount()
      globalThis.uni = priorUni
      globalThis.wx = priorWx
    })
    const vm = app.mount(surface)
    vm.$.onLoad[0]({ id: feedbackId })
    await vm.$.onShow[0]()
    await tick()
    assert.equal(byClass(surface, 'body-text').text, row.content)
    assert.ok(containsText(surface, row.contact))
    const followup = byClass(surface, 'entry')
    assert.ok(byClass(followup, 'photo'))
    if (scenario === 'transfer')
      await actions.assignProductFeedback({ feedbackId, expectedRevision: assigned.revision, clientRequestId: 'transfer', assigneeUserId: second.publicUserId }, first)
    else
      missing = 'followup'
    await byClass(scenario === 'transfer' ? surface : followup, 'photo').props.onTap()
    await tick()
    assert.equal(reads, 2, 'the explicit denied tap rechecks the ticket once')
    assert.equal(byClass(surface, 'body-text'), undefined)
    assert.equal(byClass(surface, 'photo'), undefined)
    assert.equal(containsText(surface, row.contact), false)
    if (scenario === 'hide')
      vm.$.onHide[0]()
    if (scenario === 'switch')
      community.currentUser = second.publicUserId
    pending.release()
    await tick()
    assert.deepEqual(opened, [])
    if (scenario === 'transfer') {
      assert.equal(byClass(surface, 'body-text'), undefined)
      assert.equal(byClass(surface, 'photo'), undefined)
      assert.equal(containsText(surface, row.contact), false)
      assert.ok(byClass(surface, 'error'))
      assert.equal((await actions.getProductFeedback({ feedbackId }, second)).contact, row.contact)
    }
    else if (scenario === 'single') {
      assert.equal(byClass(surface, 'body-text').text, row.content)
      assert.ok(containsText(surface, row.contact))
      assert.ok(byClass(surface, 'photo'))
      assert.equal(byClass(byClass(surface, 'entry'), 'photo'), undefined)
      assert.ok(byClass(byClass(surface, 'entry'), 'notice'))
      assert.equal(reads, 2, 'the failed background image does not start another ticket read')
    }
    else {
      assert.equal(byClass(surface, 'body-text'), undefined)
      assert.equal(byClass(surface, 'photo'), undefined)
      assert.equal(containsText(surface, row.contact), false)
      assert.equal(reads, 2)
    }
  })
}
