/* eslint-disable test/no-import-node-test -- Uses the project's Node test runner. */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { isMainThread, Worker, workerData } from 'node:worker_threads'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import { compileComponent, dataModule, gate } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

if (isMainThread) {
  for (const mode of ['review', 'legacy-route', 'review-disabled']) {
    test(`material discussion editor in ${mode}`, () => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: mode })
      worker.once('error', reject)
      worker.once('exit', code => code === 0 ? resolve() : reject(new Error(`discussion editor worker exit ${code}`)))
    }))
  }
}
else {
  await verifyEditor(workerData)
}

async function verifyEditor(mode) {
  register('./helpers/store-integration-loader.mjs', import.meta.url)
  globalThis.__discussionBuild = {
    VITE_COMMUNITY_BACKEND: 'cloud',
    VITE_COMMUNITY_QA_MODE: '1',
    VITE_COMMUNITY_QA_FUNCTION_NAME: 'communityQaAbPlaceReviewsDemo',
    VITE_COMMUNITY_QA_CACHE_SCOPE: 'synthetic-place-review-scope',
    VITE_CLOUDBASE_ENV_ID: 'synthetic-place-reviews',
    VITE_MATERIAL_PROPOSALS_ENABLED: '1',
    VITE_MATERIAL_PROPOSAL_TRIAL: '1',
    VITE_MATERIAL_DISCUSSIONS_ENABLED: '1',
    VITE_MATERIAL_DISCUSSION_REVIEWS_ENABLED: mode === 'review-disabled' ? '0' : '1',
  }
  register(dataModule('export async function load(url, context, nextLoad) {\n'
    + ' const result = await nextLoad(url, context)\n'
    + ' if (/\\/(?:runtime|discussions|proposal-entry)\\.ts$/.test(url))\n'
    + '   return { ...result, source: result.source.replaceAll("import.meta.env", "globalThis.__discussionBuild") }\n'
    + ' return result\n}'))
  process.env.UNI_PLATFORM = 'mp-weixin'
  const hooks = globalThis.__campusTestHooks = {}
  const hooksModule = dataModule(['onLoad', 'onShow', 'onUnload'].map(name =>
    `export const ${name} = callback => { globalThis.__campusTestHooks.${name} = callback }`).join('\n'))
  const { default: Page } = await import(compileComponent('../src/pages/materials/discuss.vue', {
    '@dcloudio/uni-app': hooksModule,
  }))
  const user = { id: 'synthetic-student', nickname: '同学甲', role: 'user', profileSource: 'self_reported' }
  let foregroundCheck
  globalThis.__campusTestCommunityRepository = {
    mode: 'cloud',
    getOwnDataDeletionStatus: async () => foregroundCheck ? foregroundCheck.hold({ status: 'active' }) : { status: 'active' },
    initialize: async () => user,
  }
  const titles = []
  let navigations = 0
  globalThis.uni = {
    setNavigationBarTitle: ({ title }) => titles.push(title),
    navigateBack: () => navigations++,
  }

  const submissions = []
  const staged = []
  let networkFailures = 0
  let lostReceipts = 0
  let onLostReceipt
  let rateLimit = false
  let stagingConflict = false
  let delayedReply
  globalThis.wx = { cloud: {
    init({ env }) { assert.equal(env, 'synthetic-place-reviews') },
    async callFunction({ name, data }) {
      assert.equal(name, 'communityQaAbPlaceReviewsDemo')
      if (data.action === 'stageMaterialDiscussionPhoto') {
        assert.equal(mode, 'review')
        assert.ok(JSON.stringify(data).length < 100_000)
        staged.push(structuredClone(data.input))
        if (data.input.index === 3 && networkFailures > 0) {
          networkFailures--
          throw new Error('synthetic bridge unavailable')
        }
        return { result: { ok: true, data: { digest: String(data.input.index).repeat(64) } } }
      }
      assert.equal(data.action, 'createMaterialDiscussion')
      submissions.push(structuredClone(data.input))
      if (lostReceipts > 0) {
        lostReceipts--
        onLostReceipt?.()
        throw new Error('synthetic publish receipt lost')
      }
      if (rateLimit) {
        rateLimit = false
        return { result: { ok: false, error: { code: 'RATE_LIMITED' } } }
      }
      if (stagingConflict) {
        stagingConflict = false
        return { result: { ok: false, error: { code: 'CONFLICT', message: '评价照片已变化或上传未完成，请重试。' } } }
      }
      const answer = { result: { ok: true, data: { id: 'synthetic-discussion' } } }
      return delayedReply ? delayedReply.hold(answer) : answer
    },
  } }

  const scope = effectScope()
  setActivePinia(createPinia())
  const page = scope.run(() => Page.setup({}, { expose() {} }))
  try {
    hooks.onLoad({ materialId: 'synthetic-place', ...(mode !== 'legacy-route' && { placeReview: '1' }) })
    hooks.onShow()
    await tick()
    assert.equal(page.eligible.value, true)
    assert.equal(page.placeReview.value, mode === 'review')
    assert.deepEqual(titles, mode === 'review' ? ['写评价'] : [])
    await page.publish()
    assert.equal(submissions.length, 0)

    if (mode !== 'review') {
      page.rating.value = 4
      await page.publish()
      assert.equal(submissions.length, 0)
      page.content.value = '  这是原来的文字评论  '
      await page.publish()
      assert.equal(submissions.length, 1)
      assert.equal(submissions[0].materialId, 'synthetic-place')
      assert.equal(submissions[0].content, '这是原来的文字评论')
      assert.equal(Object.hasOwn(submissions[0], 'rating'), false)
      assert.equal(Object.hasOwn(submissions[0], 'photos'), false)
      assert.equal(navigations, 1)
      return
    }

    page.rating.value = 4
    assert.equal(page.hasDraft.value, true)
    const initialPhotoScope = page.photoScope.value
    foregroundCheck = gate()
    hooks.onShow()
    await foregroundCheck.ready
    assert.equal(page.checking.value, true)
    assert.equal(page.eligible.value, true)
    assert.equal(page.rating.value, 4)
    assert.equal(page.photoScope.value, initialPhotoScope)
    foregroundCheck.release()
    foregroundCheck = undefined
    await tick()
    assert.equal(page.checking.value, false)

    await page.publish()
    assert.equal(submissions[0].content, '')
    assert.equal(submissions[0].rating, 4)
    assert.equal(Object.hasOwn(submissions[0], 'photos'), false)
    assert.equal(page.rating.value, undefined)
    assert.equal(page.photoScope.value, initialPhotoScope + 1)

    page.rating.value = 5
    page.content.value = '带照片的合成探店评价'
    page.photoEditor.value = {
      async capture() {
        throw new Error('第 2 张照片没处理完，可重试。')
      },
    }
    await page.publish()
    assert.equal(submissions.length, 1)
    assert.match(page.error.value, /第 2 张/u)
    assert.equal(page.rating.value, 5)
    assert.equal(page.content.value, '带照片的合成探店评价')

    const photos = Array.from({ length: 9 }).fill(`data:image/jpeg;base64,/9j/${'A'.repeat(98_300)}`)
    page.photoEditor.value = { capture: async () => photos }
    networkFailures = 2
    await page.publish()
    assert.match(page.error.value, /第 4 张照片未上传/u)
    assert.equal(submissions.length, 1)
    assert.deepEqual(staged.map(row => row.index), [0, 1, 2, 3, 3])
    assert.equal(page.content.value, '带照片的合成探店评价')
    assert.equal(page.photoScope.value, initialPhotoScope + 1)

    rateLimit = true
    await page.publish()
    assert.match(page.error.value, /频繁/u)
    assert.equal(page.rating.value, 5)
    assert.equal(page.photoScope.value, initialPhotoScope + 1)
    await page.publish()
    assert.deepEqual(submissions[1], submissions[2])
    assert.equal(Object.hasOwn(submissions[2], 'photos'), false)
    assert.deepEqual(submissions[2].stagedPhotoDigests, photos.map((_, index) => String(index).repeat(64)))
    assert.deepEqual(staged.map(row => row.index), [0, 1, 2, 3, 3, 3, 4, 5, 6, 7, 8])
    assert.ok(staged.every(row => row.clientRequestId === submissions[2].clientRequestId && row.photo === photos[row.index]))
    assert.equal(submissions[2].rating, 5)
    assert.equal(page.content.value, '')
    assert.equal(page.rating.value, undefined)
    assert.equal(navigations, 2)

    page.photoEditor.value = { capture: async () => photos.slice(0, 1) }
    page.content.value = '上传草稿被另一端替换'
    stagingConflict = true
    await page.publish()
    assert.match(page.error.value, /评价照片已变化/u)
    await page.publish()
    assert.notEqual(submissions[3].clientRequestId, submissions[4].clientRequestId)
    assert.deepEqual(staged.slice(-2).map(row => row.index), [0, 0])
    assert.equal(navigations, 3)

    page.content.value = '九张都传完后发布回包丢失'
    page.photoEditor.value = { capture: async () => photos }
    const stageCount = staged.length
    lostReceipts = 1
    await page.publish()
    assert.equal(submissions.length, 7)
    assert.deepEqual(submissions[5], submissions[6])
    assert.equal(staged.length, stageCount + photos.length)
    assert.equal(navigations, 4)

    page.photoEditor.value = { capture: async () => [] }
    page.content.value = '持续断网，手动重试'
    lostReceipts = 2
    await page.publish()
    assert.match(page.error.value, /未能确认/u)
    assert.equal(page.content.value, '持续断网，手动重试')
    assert.equal(submissions.length, 9)
    await page.publish()
    assert.deepEqual(submissions[7], submissions[8])
    assert.deepEqual(submissions[8], submissions[9])
    assert.equal(navigations, 5)

    page.content.value = '旧身份的一次慢请求'
    delayedReply = gate()
    const pending = page.publish()
    await delayedReply.ready
    page.community.currentUser = { ...user, id: 'another-student' }
    page.content.value = '新身份继续编辑'
    delayedReply.release()
    await pending
    assert.equal(page.content.value, '新身份继续编辑')
    assert.equal(navigations, 5)

    delayedReply = undefined
    page.content.value = '等网络恢复时退出'
    lostReceipts = 1
    onLostReceipt = () => setImmediate(() => hooks.onUnload())
    const beforeLeaving = submissions.length
    await page.publish()
    assert.equal(submissions.length, beforeLeaving + 1)
    assert.equal(navigations, 5)
  }
  finally {
    hooks.onUnload()
    scope.stop()
  }
}
