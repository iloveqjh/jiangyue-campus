import assert from 'node:assert/strict'
import { register } from 'node:module'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { useCommunityStore } = await import('../src/stores/community.ts')
const { useFollowedAffairs } = await import('../src/stores/followed-affairs.ts')

test('followed affairs persist per account; opening the new revision acknowledges it only for the current reader', async () => {
  setActivePinia(createPinia())
  globalThis.__campusTestCommunityRepository = { mode: 'cloud', environment: 'test-campus' }
  const storage = new Map()
  globalThis.uni = {
    getStorageSync: key => storage.get(key) ? JSON.parse(storage.get(key)) : '',
    setStorageSync: (key, value) => storage.set(key, JSON.stringify(value)),
  }
  const community = useCommunityStore()
  community.currentUser = { id: 'reader-a' }
  community.accountState = 'active'
  const followed = useFollowedAffairs()
  const original = { id: 'notice-1', kind: 'affair', revision: 1 }
  await followed.toggle(original)
  assert.deepEqual(followed.entries, [{ id: original.id, seen: 1 }])
  community.currentUser = { id: 'reader-b' }
  assert.deepEqual(followed.entries, [])
  followed.acknowledge({ ...original, revision: 2 })
  community.currentUser = { id: 'reader-a' }
  assert.equal(followed.entries[0].seen, 1)
  followed.acknowledge({ ...original, revision: 2 })
  assert.equal(followed.entries[0].seen, 2)
  await followed.toggle(original)
  assert.deepEqual(followed.entries, [])
})
