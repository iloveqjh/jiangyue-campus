/* eslint-disable test/no-import-node-test -- Uses the project's Node test runner. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { reactive } from 'vue'
import { byClass, compileComponent, dataModule, element, gate, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

const drafts = new URL('../src/pages/materials/proposal-draft.ts', import.meta.url).href
const proposals = dataModule(`
  export { localProposalDraft as draftMaterialProposal, maxProposalNoticeLength } from '${drafts}'
  export const materialProposalsEnabled = true, materialProposalDraftEnabled = true
  export const materialPlacePhotosEnabled = false, materialProposalWorkshop = false, materialProposalCloudDraftEnabled = false
  export { proposalDestination } from '${new URL('../src/pages/materials/proposals.ts', import.meta.url).href}'
  export const materialProposals = {}, withWorkshopPublication = undefined
  let next = 0
  export const newProposalRequestId = () => String(++next)
`)
const { materialProposals: repository } = await import(proposals)
const { default: Student } = await import(compileComponent('../src/pages/materials/propose.vue', {
  './proposals': proposals,
  './place-proposal.mjs': new URL('../src/pages/materials/place-proposal.mjs', import.meta.url).href,
  '../../stores/community': dataModule('export const useCommunityStore = () => globalThis.__proposalAccount'),
}))
const { default: Review } = await import(compileComponent('../src/pages/materials/ProposalReview.vue', {
  './proposals': proposals,
  '../../repositories/materials/index': dataModule('export const materialsRepository = {}'),
  '../../stores/proposal-review-badge': dataModule('export const useProposalReviewBadge = () => ({ refreshAfterReview() {} })'),
}))

const row = { id: 'sample', title: '模拟校赛', kind: 'affair', note: '', sourceUrl: 'https://example.org/demo', revision: 1, status: 'pending', createdAt: 1 }

async function mount(t, component = Student) {
  globalThis.document = { activeElement: null }
  globalThis.uni = { pageScrollTo() {}, showModal: async () => ({ confirm: false }) }
  globalThis.__proposalAccount = reactive({
    loaded: true,
    accountState: 'active',
    accountRevision: 1,
    currentUser: { id: 'sample-a' },
    initialize() {},
    refreshOwnDataStatus() {},
    handleAccountError() {},
  })
  repository.list = async () => ({ items: [row], hasMore: false })
  const root = element('root')
  const app = renderer.createApp(component, component === Review ? { isCurrent: () => true } : {})
  const instance = app.mount(root).$
  t.after(() => {
    app.unmount()
    delete globalThis.document
    delete globalThis.__proposalAccount
    delete globalThis.uni
  })
  instance.onShow?.[0]()
  await tick()
  return { root, page: instance.setupState, instance }
}

test('学生整理长文后手动补链接和清空链接，提示随表单变动，取消再次整理保留手改', async (t) => {
  const { page, root } = await mount(t)
  page.draftOpen = true
  page.draftNotice = `校园编程比赛报名\n报名截止到周五 18:00。\n${'开放给所有在校生。'.repeat(250)}`
  await page.organizeProposal()
  const hint = () => byClass(root, 'draft-status')?.text ?? ''
  assert.match(hint(), /补上公开来源/u)
  page.form.title = '我核对过的比赛名称'
  page.form.note = '手动核对备注'
  page.form.sourceUrl = row.sourceUrl
  await tick()
  assert.doesNotMatch(hint(), /补上公开来源/u)
  assert.equal(page.canSubmit, true)
  page.draftOpen = true
  page.draftNotice = '另一场比赛报名\n请在本周四前报名。'
  await page.organizeProposal()
  assert.deepEqual({ ...page.form }, { kind: row.kind, title: '我核对过的比赛名称', sourceUrl: row.sourceUrl, note: '手动核对备注' })
  page.form.sourceUrl = ''
  await tick()
  assert.match(hint(), /补上公开来源/u)
  assert.equal(page.canSubmit, false)
  page.form.sourceUrl = row.sourceUrl
  repository.submit = t.mock.fn(async () => row)
  await page.submit()
  const { clientRequestId, ...fields } = repository.submit.mock.calls[0].arguments[0]
  assert.ok(clientRequestId)
  assert.deepEqual(fields, { kind: row.kind, title: '我核对过的比赛名称', sourceUrl: row.sourceUrl, note: '手动核对备注' })
})

test('多链接原文选中一个来源后提示更新，重新整理等待确认时切号不回填旧稿', async (t) => {
  const { page, root } = await mount(t)
  page.draftOpen = true
  page.draftNotice = '模拟校赛\n参考材料 https://example.org/demo 和 https://example.org/more'
  await page.organizeProposal()
  assert.match(byClass(root, 'draft-status').text, /选一条/u)
  byClass(root, 'source-option').props.onClick()
  await tick()
  assert.equal(page.form.sourceUrl, row.sourceUrl)
  assert.doesNotMatch(byClass(root, 'draft-status').text, /选一条/u)
  const modal = gate()
  globalThis.uni.showModal = () => modal.hold({ confirm: true })
  page.draftOpen = true
  const organizing = page.organizeProposal()
  await modal.ready
  globalThis.__proposalAccount.currentUser.id = 'sample-b'
  page.form.title = '第二位同学的新稿'
  modal.release()
  await organizing
  assert.equal(page.form.title, '第二位同学的新稿')
  assert.equal(page.form.sourceUrl, '')
  assert.equal(page.draftNotice, '')
  assert.equal(byClass(root, 'source-option'), undefined)
})

test('地点投稿自动提取到单个来源，或换类型后沿用私密备注时，提交前直接可见', async (t) => {
  const { page, root } = await mount(t)
  page.selectKind('service')
  page.draftOpen = true
  page.draftNotice = '服务名称：模拟打印服务\n位置：模拟南门\n来源链接：https://example.org/demo'
  await tick()
  await page.organizeProposal()
  assert.equal(page.form.sourceUrl, row.sourceUrl)
  assert.equal(page.extraOpen, true)
  assert.ok(byClass(root, 'proposal-form').children.some(node => node.props.id === 'proposal-additional'))
  page.form.sourceUrl = ''
  page.form.note = '核实时间待定'
  page.selectKind('nearby')
  await tick()
  assert.equal(page.extraOpen, true)
})

test('连续提交只发送一次，弱网重试保留手改和请求号，切号后迟到的回执不改新草稿', async (t) => {
  const { page } = await mount(t)
  const lost = gate()
  const retry = gate()
  const sends = []
  repository.submit = async (input) => {
    sends.push(input)
    if (sends.length === 1) {
      await lost.hold()
      throw new Error('合成超时')
    }
    return retry.hold(row)
  }
  Object.assign(page.form, { title: row.title, note: '手动核对备注', sourceUrl: row.sourceUrl })
  const first = page.submit()
  await lost.ready
  await page.submit()
  assert.equal(sends.length, 1)
  lost.release()
  await first
  assert.equal(page.form.note, '手动核对备注')
  const second = page.submit()
  await retry.ready
  assert.deepEqual(sends[1], sends[0])
  globalThis.__proposalAccount.currentUser.id = 'sample-b'
  assert.equal(page.form.note, '')
  page.form.title = '另一位同学的新稿'
  retry.release()
  await second
  assert.equal(page.form.title, '另一位同学的新稿')
  assert.equal(page.tab, 'submit')
  assert.deepEqual(page.records, [])
})

test('投稿成功回到回执顶部，离开后收到回执不会滚动其他页面', async (t) => {
  const { page, instance } = await mount(t)
  const scroll = t.mock.method(globalThis.uni, 'pageScrollTo')
  repository.submit = async () => row
  Object.assign(page.form, { title: row.title, sourceUrl: row.sourceUrl })
  await page.submit()
  await tick()
  assert.equal(page.tab, 'mine')
  assert.equal(scroll.mock.calls.length, 1)
  assert.equal(scroll.mock.calls[0].arguments[0].scrollTop, 0)
  page.selectTab('submit')
  Object.assign(page.form, { title: row.title, sourceUrl: row.sourceUrl })
  const delayed = gate()
  repository.submit = () => delayed.hold(row)
  const send = page.submit()
  await delayed.ready
  instance.onHide[0]()
  delayed.release()
  await send
  await tick()
  assert.equal(scroll.mock.calls.length, 1)
})

test('撤回确认框跨到下一次显示后，迟到的确认不能发出撤回请求', async (t) => {
  const { page, instance } = await mount(t)
  page.selectTab('mine')
  await tick()
  const modal = gate()
  globalThis.uni.showModal = () => modal.hold({ confirm: true })
  repository.withdraw = t.mock.fn(async () => ({ ...row, status: 'withdrawn' }))
  const waiting = page.withdraw(page.records[0])
  await modal.ready
  instance.onHide[0]()
  instance.onShow[0]()
  await tick()
  modal.release()
  await waiting
  assert.equal(repository.withdraw.mock.callCount(), 0)
  assert.equal(page.busy, false)
  globalThis.uni.showModal = async () => ({ confirm: true })
  await page.withdraw(page.records[0])
  assert.equal(repository.withdraw.mock.callCount(), 1)
})

test('退回稿只预填可编辑内容，核对提交后生成新回执并保留原退回稿', async (t) => {
  const { root, page } = await mount(t)
  const returned = { ...row, status: 'returned', revision: 2, note: '周五截止', reason: '请补充具体日期' }
  const resubmitted = { ...row, id: 'resubmission', note: '模拟日期 1 月 8 日' }
  const history = [returned]
  repository.list = async () => ({ items: history.slice(), hasMore: false })
  repository.submit = t.mock.fn(async () => {
    history.unshift(resubmitted)
    return resubmitted
  })
  page.selectTab('mine')
  await tick()
  await byClass(root, 'revise-proposal').props.onClick()
  assert.equal(page.tab, 'submit')
  assert.equal(page.revisionReason, returned.reason)
  assert.deepEqual({ ...page.form }, { kind: row.kind, title: row.title, sourceUrl: row.sourceUrl, note: returned.note })
  assert.equal(repository.submit.mock.callCount(), 0)
  page.form.note = resubmitted.note
  await page.submit()
  await tick()
  assert.equal(repository.submit.mock.callCount(), 1)
  const { clientRequestId, ...sent } = repository.submit.mock.calls[0].arguments[0]
  assert.ok(clientRequestId)
  assert.deepEqual(sent, { kind: row.kind, title: row.title, sourceUrl: row.sourceUrl, note: resubmitted.note })
  assert.deepEqual(page.records.map(item => [item.id, item.status]), [['resubmission', 'pending'], ['sample', 'returned']])
  assert.equal(page.revisionReason, '')
  assert.equal(returned.note, '周五截止')
})

test('审核回执只说明审核结果，点查看资料状态仍按原资料编号跳转', async (t) => {
  const { root, page } = await mount(t)
  const approved = { ...row, status: 'published', materialId: 'demo-activity', revision: 2 }
  repository.list = async () => ({ items: [approved], hasMore: false })
  globalThis.uni.navigateTo = t.mock.fn()
  page.selectTab('mine')
  await tick()
  const receipt = byClass(root, 'receipt')
  assert.equal(byClass(receipt, 'receipt-status').text, '审核通过')
  const action = byClass(receipt, 'ny-link')
  assert.equal(action.text.trim(), '查看资料状态')
  action.props.onClick()
  assert.equal(globalThis.uni.navigateTo.mock.calls[0].arguments[0].url, '/pages/student-affairs/detail?id=demo-activity')
})

test('空照片编辑器无需确认，单独选了照片必须确认才能载入退回稿', async (t) => {
  const { page } = await mount(t)
  const returned = { ...row, kind: 'service', status: 'returned', reason: '请更新资料' }
  repository.list = async () => ({ items: [returned], hasMore: false })
  page.selectTab('mine')
  await tick()
  const modal = t.mock.method(globalThis.uni, 'showModal')
  page.photoEditor = { hasSelection: true }
  await page.reviseProposal(page.records[0])
  assert.equal(modal.mock.callCount(), 1)
  assert.equal(page.tab, 'mine')
  page.photoEditor = { hasSelection: false }
  await page.reviseProposal(page.records[0])
  assert.equal(modal.mock.callCount(), 1)
  assert.equal(page.tab, 'submit')
  assert.equal(page.form.title, row.title)
})

test('保留已填草稿，切换账号或刷新回执后不载入旧退回稿', async (t) => {
  const { page } = await mount(t)
  const returned = { ...row, status: 'returned', kind: 'course-resource', note: '只给原审核人读的备注' }
  repository.list = async () => ({ items: [returned], hasMore: false })
  page.draftNotice = '还没整理的另一份材料'
  page.selectTab('mine')
  await tick()
  const prior = page.records[0]
  await page.reviseProposal(prior)
  assert.equal(page.tab, 'mine')
  assert.equal(page.draftNotice, '还没整理的另一份材料')
  const modal = gate()
  globalThis.uni.showModal = () => modal.hold({ confirm: true })
  const waiting = page.reviseProposal(prior)
  await modal.ready
  globalThis.__proposalAccount.currentUser.id = 'sample-b'
  page.form.title = '乙的新稿'
  modal.release()
  await waiting
  await page.reviseProposal(prior)
  assert.deepEqual({ ...page.form }, { kind: 'affair', title: '乙的新稿', sourceUrl: '', note: '' })
  assert.equal(page.revisionReason, '')
  assert.equal(page.busy, false)
})

test('回执更新后迟到的替换确认无效，地点重投只带回文字和原有选填内容', async (t) => {
  const { root, page } = await mount(t)
  const old = { ...row, status: 'returned', reason: '任务已结束' }
  const place = { ...row, id: 'revised', title: '模拟地点', sourceUrl: '', note: '待核实', status: 'returned', kind: 'service', reason: '请重新核对时间', placeDetails: { location: '示例楼', hours: '示例时段' } }
  repository.list = async () => ({ items: [old], hasMore: false })
  page.form.title = '未提交'
  page.selectTab('mine')
  await tick()
  const modal = gate()
  globalThis.uni.showModal = () => modal.hold({ confirm: true })
  const waiting = page.reviseProposal(page.records[0])
  await modal.ready
  repository.list = async () => ({ items: [place], hasMore: false })
  await page.readHistory()
  modal.release()
  await waiting
  assert.equal(page.form.title, '未提交')
  globalThis.uni.showModal = async () => ({ confirm: true })
  await page.reviseProposal(page.records[0])
  await tick()
  assert.equal(page.form.title, place.title)
  assert.equal(page.form.note, place.note)
  assert.equal(page.placeForm.location, '示例楼')
  assert.equal(page.placeForm.hours, '示例时段')
  assert.equal(page.placeDetailsOpen, true)
  assert.equal(page.extraOpen, true)
  assert.ok(byClass(root, 'proposal-form').children.some(node => node.text.includes('重投只带回文字')))
  globalThis.__proposalAccount.currentUser.id = 'sample-b'
  assert.equal(page.revisionReason, '')
  assert.equal(page.placeForm.location, '')
  assert.equal(page.form.note, '')
})

test('重新确认账号失败时旧列表暂不可撤回，恢复后可正常撤回', async (t) => {
  const { page, instance } = await mount(t)
  page.selectTab('mine')
  await tick()
  instance.onHide[0]()
  const account = globalThis.__proposalAccount
  account.refreshOwnDataStatus = async () => {
    throw new Error('合成断网')
  }
  instance.onShow[0]()
  await tick()
  assert.match(page.accountError, /断网/u)
  repository.withdraw = t.mock.fn(async () => ({ ...row, status: 'withdrawn' }))
  globalThis.uni.showModal = async () => ({ confirm: true })
  await page.withdraw(page.records[0])
  assert.equal(repository.withdraw.mock.callCount(), 0)
  account.refreshOwnDataStatus = async () => {}
  await page.refresh()
  await page.withdraw(page.records[0])
  assert.equal(repository.withdraw.mock.callCount(), 1)
})

test('审核员重复点击退回，已填原因不会被清空，弱网重试沿用同一请求号', async (t) => {
  const { root, page } = await mount(t, Review)
  const open = byClass(root, 'review-controls').children.find(child => child.text.trim() === '退回')
  open.props.onClick()
  page.returnReason = '请补充本周具体报名时间'
  await tick()
  const requests = []
  repository.return = async (input) => {
    requests.push(input)
    if (requests.length === 1)
      throw new Error('合成回执丢失')
  }
  await page.returnProposal()
  assert.match(page.error, /丢失/u)
  open.props.onClick()
  assert.equal(page.returnReason, '请补充本周具体报名时间')
  await page.returnProposal()
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1], requests[0])
})

test('快捷审核保留手改标题，空简介不回填私密备注，连点发布只发一次', async (t) => {
  const { root, page } = await mount(t, Review)
  repository.list = async () => ({ items: [{ ...row, note: '仅供审核的合成备注' }], hasMore: false })
  await page.load()
  await tick()
  const publish = byClass(root, 'review-controls').children.find(child => child.text.trim() === '核对并发布')
  publish.props.onClick()
  page.publicTitle = '核实后的公开标题'
  assert.equal(page.publicSummary, '')
  const response = gate()
  repository.publishAffair = t.mock.fn(async () => response.hold('synthetic-id'))
  const pending = page.publishProposal()
  await response.ready
  await page.publishProposal()
  assert.equal(repository.publishAffair.mock.callCount(), 1)
  const [, input] = repository.publishAffair.mock.calls[0].arguments
  assert.equal(input.title, '核实后的公开标题')
  assert.equal(input.summary, '')
  response.release()
  await pending
})

test('快捷审核展示的私密备注不能一键填入公开字段，另写的公开简介仍可发布', async (t) => {
  const { root, page } = await mount(t, Review)
  const note = '仅给审核员的合成核对提示'
  repository.list = async () => ({ items: [{ ...row, note }], hasMore: false })
  await page.load()
  await tick()
  assert.equal(byClass(root, 'review-note').text, note)
  const open = byClass(root, 'review-controls').children.find(child => child.text.trim() === '核对并发布')
  open.props.onClick()
  await tick()
  const actions = byClass(byClass(root, 'review-publish'), 'review-controls').children
  const controls = actions.filter(item => item.tag === 'button')
  assert.deepEqual(controls.map(item => item.text.trim()), ['取消', '确认公开发布'])
  assert.equal(page.publicTitle, row.title)
  assert.equal(page.publicSummary, '')
  const sent = []
  repository.publishAffair = async (_, input) => {
    sent.push(input)
    return 'synthetic-affair'
  }
  const expected = '周五报名，详见公开通知'
  page.publicSummary = expected
  await controls[1].props.onClick()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].summary, expected)
  assert.ok(!JSON.stringify(sent[0]).includes(note))
})
