/* eslint-disable test/no-import-node-test -- Runs against the actual Pinia stores with a synthetic provider. */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const encodedModule = source => JSON.stringify(`data:text/javascript,${encodeURIComponent(source)}`)
const proposalFlags = encodedModule('export const materialProposalsEnabled = true; export const materialProposalWorkshop = false')
const transport = encodedModule('export const cloudTransport = (...args) => globalThis.__proposalBadgeTransport(...args)')
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/src/stores/proposal-review-badge.ts')) {
      if (specifier === '../repositories/materials/proposal-entry')
        return { url: ${proposalFlags}, shortCircuit: true }
      if (specifier === '../repositories/community/runtime')
        return { url: ${transport}, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  }
`)}`)

const { useCommunityStore } = await import('../src/stores/community.ts')
const { useMessagesStore } = await import('../src/stores/messages.ts')
const { useProposalReviewBadge } = await import('../src/stores/proposal-review-badge.ts')
const result = hasPending => ({ ok: true, data: { hasPending } })

function fixture(t) {
  const dots = []
  let unread = true
  let pending = true
  const calls = []
  globalThis.uni = {
    showTabBarRedDot: ({ index }) => dots.push({ index, visible: true }),
    hideTabBarRedDot: ({ index }) => dots.push({ index, visible: false }),
  }
  globalThis.__campusTestCommunityRepository = {
    mode: 'cloud',
    listNotifications: async () => ({
      items: [{ id: 'reply', type: 'comment', createdAt: '2026-12-02T00:00:00Z', readAt: unread ? undefined : '2026-12-02T00:01:00Z' }],
      unreadCount: Number(unread),
      hasMore: false,
    }),
    markNotificationsRead: async () => { unread = false },
  }
  const provider = { read: async () => result(pending) }
  globalThis.__proposalBadgeTransport = (action, data) => {
    calls.push({ action, data })
    return provider.read()
  }
  const pinia = createPinia()
  setActivePinia(pinia)
  const community = useCommunityStore()
  community.loaded = true
  community.accountState = 'active'
  const review = useProposalReviewBadge()
  const messages = useMessagesStore()
  t.after(() => disposePinia(pinia))
  return {
    calls,
    dots,
    messages,
    provider,
    review,
    setPending: value => pending = value,
    switchUser: (id, role) => {
      community.accountRevision++
      community.currentUser = { id, role }
    },
  }
}

test('ordinary unread and pending recommendations drive one tab dot independently', async (t) => {
  const f = fixture(t)
  f.switchUser('reviewer', 'admin')
  await f.review.refresh()
  assert.equal(f.review.hasPending, true)
  assert.deepEqual(f.calls, [{ action: 'getMaterialProposalReviewBadge', data: {} }])
  assert.equal(f.messages.totalUnreadCount, 0)
  assert.deepEqual(f.dots.at(-1), { index: 4, visible: true })

  await f.messages.load()
  f.setPending(false)
  f.review.refreshAfterReview()
  await tick()
  assert.equal(f.review.hasPending, false)
  assert.equal(f.messages.totalUnreadCount, 1)
  assert.equal(f.dots.at(-1).visible, true)

  f.setPending(true)
  await f.review.refresh()
  await f.messages.markAsRead('reply')
  assert.equal(f.messages.totalUnreadCount, 0)
  assert.equal(f.dots.at(-1).visible, true)

  f.setPending(false)
  f.review.refreshAfterReview()
  await tick()
  assert.equal(f.dots.at(-1).visible, false)
})

test('closed accounts, pre-review reads and account changes cannot leak an old pending dot', async (t) => {
  const f = fixture(t)
  f.switchUser('student', 'user')
  await f.review.refresh()
  assert.equal(f.calls.length, 0)
  f.switchUser('reviewer', 'admin')
  f.review.setForeground(true)
  await f.review.refresh()
  assert.equal(f.review.hasPending, true)

  f.provider.read = async () => {
    throw new Error('temporary network fault')
  }
  await f.review.refresh()
  assert.equal(f.review.hasPending, true)

  let finishOld
  const delayed = () => new Promise((resolve) => {
    finishOld = resolve
  })
  f.provider.read = delayed
  const oldRead = f.review.refresh()
  await tick()
  f.provider.read = async () => result(false)
  f.review.refreshAfterReview()
  await tick()
  finishOld(result(true))
  await oldRead
  assert.equal(f.review.hasPending, false)

  f.provider.read = delayed
  const oldAccount = f.review.refresh()
  await tick()
  f.switchUser('student', 'user')
  const count = f.calls.length
  await f.review.refresh()
  finishOld(result(true))
  await oldAccount
  assert.equal(f.calls.length, count)
  assert.equal(f.review.hasPending, false)
  assert.equal(f.dots.at(-1).visible, false)
})
