/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import { createApi } from '../cloudfunctions/communityApi/lib/api.js'
import { userKey } from '../cloudfunctions/communityApi/lib/auth.js'
import { createStudentProvisioning } from '../cloudfunctions/communityApi/lib/student-records.js'
import { memoryDb } from '../cloudfunctions/communityApi/test-support/memory-db.js'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context)
  if (!url.endsWith('/src/repositories/community/runtime.ts') && !url.endsWith('/src/services/student-reset-admin.ts')) return result
  return { ...result, source: result.source
    .replaceAll('import.meta.env', 'globalThis.__studentAdminBuildEnv')
    .replaceAll('process.env.UNI_PLATFORM', '"mp-weixin"') }
}`)}`)
globalThis.__studentAdminBuildEnv = {
  VITE_COMMUNITY_BACKEND: 'cloud',
  VITE_CLOUDBASE_ENV_ID: 'synthetic-account-test',
  VITE_CAMPUS_STUDENT_ADMIN_ENABLED: 'true',
}
const { default: ManagePage } = await import('../src/pages/account/manage.vue')
const { default: ProfilePage } = await import('../src/pages/profile.vue')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')

const school = { appId: 'wx0000000000000001', schoolId: 'synthetic-account-school', lookupKey: 'test-only-student-account-management-hmac-key' }
const operatorWechat = 'fake-student-account-admin'
const originalWechat = 'fake-student-original-wechat'
const replacementWechat = 'fake-student-new-wechat'
const seed = { studentRef: 'synthetic-a', name: '合成学生甲', studentNumber: 'A001TEST01', initialPassword: 'Fake-enrollment-initial', termId: '2026-2027-1' }
const password = 'Fake-personal-password'
const changedPassword = 'Fake-new-personal-password'
const issue = 'issueStudentAccountResetCredential'

async function fixture({ activate = true, actor = operatorWechat } = {}) {
  const db = memoryDb()
  const provisioning = createStudentProvisioning(db, school)
  const handler = createApi(db, { studentAccounts: school, studentResetAdminUserKeys: [userKey(operatorWechat)] })
  const call = (openid, action, input = {}) => handler({ action, input }, openid, school.appId)
  const account = await provisioning.provisionStudent({ ...seed, eligibleUntil: Date.now() + 86400000 })
  assert.equal(account.created, true)
  const fields = { studentNumber: seed.studentNumber }
  let token
  if (activate) {
    const response = await call(originalWechat, 'activateStudentAccount', { ...fields, name: seed.name, initialPassword: seed.initialPassword, newPassword: password })
    assert.equal(response.ok, true)
    token = response.data.token
  }

  const calls = []
  const clipboard = []
  const prompts = []
  const storage = new Map()
  let confirmation = true
  let intercept
  globalThis.wx = {
    cloud: {
      init: ({ env }) => assert.equal(env, 'synthetic-account-test'),
      async callFunction({ name, data }) {
        assert.equal(name, 'communityApi')
        calls.push(structuredClone(data))
        const request = () => call(actor, data.action, data.input)
        return { result: intercept ? await intercept(data, request) : await request() }
      },
    },
  }
  globalThis.uni = {
    getStorageSync: key => storage.get(key) ?? '',
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    setStorageSync: (key, item) => storage.set(key, item),
    removeStorageSync: key => storage.delete(key),
    showActionSheet: async () => ({ tapIndex: 0 }),
    showModal: async (prompt) => {
      prompts.push(prompt)
      return { confirm: confirmation }
    },
    setClipboardData: ({ data, success }) => {
      clipboard.push(data)
      success()
    },
    showToast: () => undefined,
  }
  setActivePinia(createPinia())
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  function page(Component = ManagePage) {
    const hooks = {}
    globalThis.__campusTestHooks = hooks
    const scope = effectScope()
    const view = scope.run(() => Component.setup({}, { expose: () => {} }))
    return { hooks, view, close: () => {
      hooks.onUnload?.()
      scope.stop()
    } }
  }
  async function find(p) {
    await p.hooks.onShow()
    p.view.updateStudentNumber(seed.studentNumber.toLowerCase())
    await p.view.findStudent()
  }
  function reset(wechat, resetCredential) {
    return call(wechat, 'resetStudentPassword', { ...fields, resetCredential, newPassword: changedPassword })
  }
  return {
    page,
    find,
    calls,
    prompts,
    clipboard,
    storage,
    reset,
    session: (wechat, sessionToken = token) => call(wechat, 'getStudentAccountSession', { sessionToken }),
    setActor: value => actor = value,
    confirm: value => confirmation = value,
    intercept: value => intercept = value,
  }
}

test('admin navigation requires the distinct server capability and direct access fails closed', async () => {
  const f = await fixture({ activate: false, actor: originalWechat })
  const profile = f.page(ProfilePage)
  const manager = f.page()
  try {
    await profile.view.refreshProfile()
    await tick()
    assert.equal(profile.view.canManageStudents.value, false)
    await f.find(manager)
    assert.equal(manager.view.access.value, 'denied')
    assert.equal(manager.view.target.value, undefined)
    assert.ok(f.calls.every(call => call.action === 'getStudentAccountAdminAccess'))
    f.setActor(operatorWechat)
    await profile.view.refreshProfile()
    await tick()
    assert.equal(profile.view.canManageStudents.value, true)
    profile.hooks.onHide()
    assert.equal(profile.view.canManageStudents.value, false)
    await f.find(manager)
    assert.deepEqual(manager.view.target.value, { state: 'not_activated', maskedStudentNumber: 'A0****01', canReset: false, canRebind: false, canRevoke: true })
    await manager.view.operate('reset')
    assert.equal(f.calls.filter(call => call.action === issue).length, 0)
  }
  finally {
    manager.close()
    profile.close()
  }
})

test('administrator confirms and copies one credential, and it resets only from the original WeChat', async () => {
  const f = await fixture()
  const p = f.page()
  try {
    await f.find(p)
    assert.equal(p.view.target.value.state, 'ready')
    f.confirm(false)
    await p.view.operate('reset')
    assert.equal(f.calls.filter(call => call.action === issue).length, 0)
    f.confirm(true)
    await p.view.operate('reset')
    const code = p.view.receipt.value.resetCredential
    assert.equal(f.prompts.at(-1).content.includes(seed.studentNumber), false)
    assert.equal(f.prompts.at(-1).content.includes('A0****01'), true)
    assert.match(code, /^[\w-]{24}$/)
    assert.deepEqual(f.clipboard, [])
    await p.view.copyCredential()
    assert.deepEqual(f.clipboard, [code])
    assert.equal(f.storage.size, 0)
    assert.deepEqual((await f.session(originalWechat)).data, { authenticated: false })
    assert.equal((await f.reset(replacementWechat, code)).error.code, 'INVALID_CREDENTIALS')
    assert.equal((await f.reset(originalWechat, code)).ok, true)
    assert.equal((await f.reset(originalWechat, code)).error.code, 'INVALID_CREDENTIALS')
    p.view.finishReceipt()
    assert.equal(p.view.receipt.value, undefined)
    assert.equal(p.view.studentNumber.value, '')
  }
  finally {
    p.close()
  }
})

test('explicit switch-WeChat credential moves access, and subsequent revocation closes the new session', async () => {
  const f = await fixture()
  const p = f.page()
  try {
    await f.find(p)
    await p.view.operate('rebind')
    const code = p.view.receipt.value.resetCredential
    assert.equal(f.calls.find(call => call.action === issue).input.allowRebind, true)
    const moved = await f.reset(replacementWechat, code)
    assert.equal(moved.ok, true)
    assert.equal((await f.session(replacementWechat, moved.data.token)).data.authenticated, true)
    p.view.finishReceipt()
    await f.find(p)
    await p.view.operate('revoke')
    assert.equal(p.view.target.value.state, 'ineligible')
    assert.equal(p.view.target.value.canRevoke, false)
    assert.equal(p.view.message.value, '已撤销账号资格。')
    assert.deepEqual((await f.session(replacementWechat, moved.data.token)).data, { authenticated: false })
    await f.find(p)
    assert.equal(p.view.target.value.canReset, false)
  }
  finally {
    p.close()
  }
})

test('lost reset response retries the same operation without revealing the one-time credential again', async () => {
  const f = await fixture()
  const p = f.page()
  try {
    await f.find(p)
    f.intercept(async ({ action }, run) => {
      const response = await run()
      if (action === issue)
        throw new Error('synthetic response lost after commit')
      return response
    })
    await p.view.operate('reset')
    assert.equal(p.view.receipt.value, undefined)
    assert.match(p.view.error.value, /请重试/)
    f.intercept(undefined)
    await p.view.operate('reset')
    const requests = f.calls.filter(call => call.action === issue)
    assert.equal(requests.length, 2)
    assert.equal(requests[0].input.requestId, requests[1].input.requestId)
    assert.equal(p.view.receipt.value, undefined)
    assert.match(p.view.message.value, /只显示一次/)
  }
  finally {
    p.close()
  }
})

test('backgrounding while the response is pending clears the account and ignores a later credential', async () => {
  const f = await fixture()
  const p = f.page()
  try {
    await f.find(p)
    let release
    let arrived
    const delay = new Promise(resolve => release = resolve)
    const responseReady = new Promise(resolve => arrived = resolve)
    f.intercept(async ({ action }, run) => {
      const response = await run()
      if (action === issue) {
        arrived()
        await delay
      }
      return response
    })
    const operation = p.view.operate('reset')
    await responseReady
    p.hooks.onHide()
    f.setActor(originalWechat)
    await p.hooks.onShow()
    release()
    await operation
    assert.equal(p.view.access.value, 'denied')
    assert.equal(p.view.receipt.value, undefined)
    assert.equal(p.view.studentNumber.value, '')
    assert.equal(p.view.target.value, undefined)
  }
  finally {
    p.close()
  }
})
