/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { nextTick, reactive } from 'vue'
import { compileComponent, dataModule, element, renderer } from './helpers/media-component-renderer.mjs'

const { default: Account } = await import(compileComponent('../src/pages/account/index.vue', {
  '../../stores/campus-account': dataModule('export const useCampusAccount = () => globalThis.recoveryAccount'),
  '../../stores/community': dataModule('export const useCommunityStore = () => globalThis.recoveryCommunity'),
}))

function fixture(t, studentWechatLifecycle = true, options = {}) {
  const routes = []
  const submissions = []
  globalThis.uni = { navigateTo: options => routes.push(options) }
  globalThis.recoveryAccount = {
    studentWechatLifecycle,
    candidateRecoveryEnabled: false,
    ...options,
    signIn: (...args) => submissions.push(args),
  }
  const community = reactive({ backendMode: 'local', loaded: true, accountState: 'active', currentUser: { id: 'synthetic' } })
  globalThis.recoveryCommunity = community
  const root = element('root')
  const app = renderer.createApp(Account)
  app.mount(root)
  t.after(() => {
    app.unmount()
    delete globalThis.recoveryAccount
    delete globalThis.recoveryCommunity
    delete globalThis.uni
  })
  const nodes = node => [node, ...node.children.flatMap(nodes)]
  const text = () => nodes(root).map(node => node.text).join('')
  const button = label => nodes(root).find(node => node.tag === 'button' && node.text.trim() === label)
  async function click(label) {
    assert.ok(button(label), label)
    await button(label).props.onClick()
    await nextTick()
  }
  return { routes, submissions, community, text, button, click }
}

test('默认本机表单在填写前说明仅用虚构资料，免登录入口不提交账号', async (t) => {
  const { text, click, routes, submissions } = fixture(t, false, { demoAccountsEnabled: true })
  assert.match(text(), /本机演示.*虚构.*学号/s)
  await click('免登录看演示课表')
  assert.deepEqual(routes, [{ url: '/pages/academic/identity' }])
  await click('首次启用学生账号')
  assert.match(text(), /虚构.*姓名/s)
  await click('返回登录')
  await click('忘记密码')
  await click('使用重置凭证')
  assert.match(text(), /本机演示.*虚构.*学号/s)
  assert.deepEqual(submissions, [])
})

test('名单演练与正式登录分别说明范围，均不显示访客演示入口', (t) => {
  const pilot = fixture(t, false, { rosterPilot: 'b' })
  assert.match(pilot.text(), /合成名单乙端.*学号/s)
  assert.equal(pilot.button('免登录看演示课表'), undefined)
  const regular = fixture(t)
  assert.doesNotMatch(regular.text(), /合成名单|虚构|免登录看演示课表/)
})

test('退出校园账号前说明社区归属，切换环境或未开通时不沿用本机提示', async (t) => {
  const { text, community, button } = fixture(t, true, { identity: { maskedStudentNumber: '合成学生' }, schoolSession: true })
  assert.ok(button('退出江粤校园账号'))
  assert.match(text(), /退出后.*本机社区身份.*反馈.*草稿.*退出江粤校园账号/s)
  community.backendMode = 'cloud'
  await nextTick()
  assert.match(text(), /退出后.*社区.*当前微信.*退出江粤校园账号/s)
  assert.doesNotMatch(text(), /本机社区身份/)
  community.accountState = 'absent'
  await nextTick()
  assert.doesNotMatch(text(), /退出后/)
  assert.ok(button('退出江粤校园账号'))
})

test('学生未登录时可直接从领凭证说明进入重设或首次启用，不自动提交或打开本机反馈', async (t) => {
  const { text, click, routes, submissions } = fixture(t)
  await click('忘记密码')
  assert.doesNotMatch(text(), /考生号/)
  await click('如何领取凭证')
  assert.match(text(), /重置凭证.*原微信/)
  assert.match(text(), /换绑凭证.*新微信/)
  assert.match(text(), /不要在校园墙或群聊公开/)
  assert.doesNotMatch(text(), /意见反馈|考生号/)
  await click('使用重置或换绑凭证')
  assert.match(text(), /重设并登录/)
  assert.match(text(), /账号将绑定当前微信/)
  await click('返回找回密码')
  await click('如何领取凭证')
  await click('首次启用学生账号')
  assert.match(text(), /出生日期/)
  assert.deepEqual(routes, [])
  assert.deepEqual(submissions, [])
})

test('初始密码模式的凭证引导不声称将绑定微信', async (t) => {
  const { text, click } = fixture(t, false)
  await click('忘记密码')
  await click('如何领取凭证')
  assert.match(text(), /初始密码/)
  assert.doesNotMatch(text(), /换绑|原微信/)
  await click('使用重置凭证')
  assert.match(text(), /设置新密码/)
  assert.doesNotMatch(text(), /换绑|绑定当前微信/)
})

test('仅有效的共享社区账号可从帮助页询问办理方式，不传递学生信息或提交反馈', async (t) => {
  const { community, routes, button, click, submissions } = fixture(t)
  const label = '通过意见反馈询问办理方式'
  await click('忘记密码')
  await click('如何领取凭证')
  community.backendMode = 'cloud'
  for (const state of ['absent', 'unknown', 'deleting']) {
    community.accountState = state
    await nextTick()
    assert.equal(button(label), undefined)
  }
  community.accountState = 'active'
  await nextTick()
  const previous = button(label)
  assert.ok(previous)
  community.ownDataBusy = true
  previous.props.onClick()
  await nextTick()
  assert.equal(button(label), undefined)
  assert.deepEqual(routes, [])
  community.ownDataBusy = false
  await nextTick()
  await click(label)
  assert.deepEqual(routes, [{ url: '/pages/feedback/index' }])
  assert.deepEqual(submissions, [])
})
