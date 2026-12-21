/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { default: ProfileEditor } = await import('../src/pages/profile/edit.vue')
const { useCommunityStore } = await import('../src/stores/community.ts')
const existingAvatar = 'data:image/jpeg;base64,/9j/0Q=='
const selectedAvatar = Uint8Array.from([255, 216, 255, 224, 255, 217])

async function setup({ profile, read = () => profile, respond, wx }) {
  let backCount = 0
  let readCount = 0
  const submissions = []
  globalThis.uni = {
    getStorageSync: () => '',
    setStorageSync() {},
    showToast() {},
    navigateBack: () => backCount++,
  }
  globalThis.wx = wx
  globalThis.__campusTestCommunityRepository = {
    mode: 'local',
    initialize: async () => ++readCount === 1 ? profile : read(),
    updateProfile: async (input) => {
      submissions.push(input)
      return respond(input)
    },
  }
  setActivePinia(createPinia())
  const store = useCommunityStore()
  await store.initialize()
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const view = scope.run(() => ProfileEditor.setup({}, { expose() {} }))
  globalThis.__campusTestHooks.onLoad({ required: '1' })
  await view.loadProfile()
  return { view, store, submissions, backCount: () => backCount, close: () => scope.stop() }
}

test('required profile resumes only after a new avatar and nickname are confirmed for a legacy account', async (t) => {
  const profile = { id: 'legacy', nickname: '旧昵称', avatar: existingAvatar, major: '合成专业', profileSource: 'self_reported', profileSetupRequired: true }
  let acknowledged = false
  const page = await setup({ profile, respond: input => ({ ...profile, nickname: input.nickname, avatar: input.avatar, ...(acknowledged ? { profileSetupRequired: undefined, profileSetupComplete: true } : {}) }) })
  t.after(page.close)
  assert.equal(page.view.form.nickname, '')
  assert.equal(page.view.avatarSource.value, '')
  assert.equal(page.view.form.major, '合成专业')
  assert.equal(profile.nickname, '旧昵称')
  page.view.form.nickname = '新昵称'
  await page.view.save()
  assert.equal(page.submissions.length, 0)
  assert.match(page.view.avatarNote.value, /选择头像/)
  page.view.avatarDraft.value = selectedAvatar
  await page.view.save()
  assert.equal(page.submissions[0].completeProfileSetup, true)
  assert.equal(page.submissions[0].nickname, '新昵称')
  assert.equal(page.backCount(), 0)
  assert.match(page.view.avatarNote.value, /尚未确认/)
  acknowledged = true
  await page.view.save()
  assert.equal(page.backCount(), 1)
})

test('a completed account can fill its missing avatar while retaining the current nickname', async (t) => {
  const profile = { id: 'complete', nickname: '自选昵称', profileSource: 'self_reported', profileSetupRequired: true, profileSetupComplete: true }
  const page = await setup({ profile, respond: input => ({ ...profile, nickname: input.nickname, avatar: input.avatar, profileSetupRequired: undefined }) })
  t.after(page.close)
  assert.equal(page.view.form.nickname, '自选昵称')
  page.view.avatarDraft.value = selectedAvatar
  await page.view.save()
  assert.equal(page.submissions[0].completeProfileSetup, undefined)
  assert.equal(page.submissions[0].nickname, '自选昵称')
  assert.equal(page.backCount(), 1)
})

test('required native setup cannot save a WeChat nickname cleared by platform moderation', async (t) => {
  const profile = { id: 'native', nickname: '旧昵称', profileSource: 'self_reported', profileSetupRequired: true }
  const page = await setup({ profile, respond: () => profile, wx: { canIUse: () => true } })
  t.after(page.close)
  page.view.avatarDraft.value = selectedAvatar
  page.view.form.nickname = '等待验证的昵称'
  await page.view.save({ detail: { value: { nickname: '' } } })
  assert.equal(page.submissions.length, 0)
  assert.equal(page.backCount(), 0)
  assert.match(page.view.nicknameNote.value, /请填写/)
})

test('required native setup submits the form nickname even if the model did not receive it', async (t) => {
  const profile = { id: 'native', nickname: '旧昵称', profileSource: 'self_reported', profileSetupRequired: true }
  const page = await setup({
    profile,
    respond: input => ({ ...profile, nickname: input.nickname, avatar: input.avatar, profileSetupRequired: undefined, profileSetupComplete: true }),
    wx: { canIUse: () => true },
  })
  t.after(page.close)
  page.view.avatarDraft.value = selectedAvatar
  page.view.form.nickname = '旧输入'
  await page.view.save()
  assert.equal(page.submissions.length, 0)
  await page.view.save({ detail: { value: { nickname: '微信推荐昵称' } } })
  assert.equal(page.submissions[0].nickname, '微信推荐昵称')
  assert.equal(page.backCount(), 1)
})

test('required entry returns without saving once another device has confirmed the profile', async (t) => {
  const profile = { id: 'legacy', nickname: '旧昵称', profileSource: 'self_reported', profileSetupRequired: true }
  const current = { ...profile, nickname: '另一台设备上的昵称', avatar: existingAvatar, profileSetupRequired: undefined, profileSetupComplete: true }
  const page = await setup({ profile, read: () => current })
  t.after(page.close)
  assert.equal(page.store.currentUser.nickname, current.nickname)
  assert.equal(page.backCount(), 1)
  assert.deepEqual(page.submissions, [])
})

test('required entry retries an unavailable refresh and shows an avatar removed on another device', async (t) => {
  const profile = { id: 'complete', nickname: '自选昵称', avatar: existingAvatar, profileSource: 'self_reported', profileSetupComplete: true }
  const current = { ...profile, avatar: undefined, profileSetupRequired: true }
  let available = false
  const page = await setup({
    profile,
    read: () => {
      if (!available)
        throw new Error('合成网络故障')
      return current
    },
  })
  t.after(page.close)
  assert.match(page.view.profileLoadIssue.value, /重试/)
  assert.equal(page.view.fieldsDisabled.value, true)
  available = true
  await page.view.loadProfile()
  assert.equal(page.view.profileLoadIssue.value, '')
  assert.equal(page.view.fieldsDisabled.value, false)
  assert.equal(page.view.form.nickname, profile.nickname)
  assert.equal(page.view.avatarSource.value, '')
  assert.equal(page.backCount(), 0)
  assert.deepEqual(page.submissions, [])
})

test('older profile refresh cannot overwrite the response from a concurrent save', async (t) => {
  const profile = { id: 'legacy', nickname: '旧昵称', profileSource: 'self_reported', profileSetupRequired: true }
  let delayed
  const page = await setup({ profile, read: () => delayed || profile, respond: input => ({ ...profile, nickname: input.nickname }) })
  t.after(page.close)
  let finishRead
  delayed = new Promise((resolve) => {
    finishRead = resolve
  })
  const pending = page.store.refreshCurrentUser()
  await page.store.updateCurrentUser({ nickname: '刚保存的昵称' })
  finishRead(profile)
  await pending
  assert.equal(page.store.currentUser.nickname, '刚保存的昵称')
})
