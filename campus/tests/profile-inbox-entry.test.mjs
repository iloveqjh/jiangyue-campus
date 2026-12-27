/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { Comment, effectScope, h, proxyRefs } from 'vue'
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { default: Profile } = await import('../src/pages/profile.vue')
const { default: ProfileContent } = await import('../src/pages/profile/content.vue')
const { default: ProfileEditor } = await import('../src/pages/profile/edit.vue')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { useMessagesStore } = await import('../src/stores/messages.ts')
async function compilePage(name) {
  const path = new URL(`../src/pages/${name}.vue`, import.meta.url)
  const { descriptor } = parse(readFileSync(path, 'utf8'))
  const template = compileTemplate({
    id: name,
    source: descriptor.template.content,
    filename: path.pathname,
    compilerOptions: {
      bindingMetadata: compileScript(descriptor, { id: name }).bindings,
      isCustomElement: tag => ['view', 'text', 'image'].includes(tag),
    },
  })
  assert.deepEqual(template.errors, [])
  const code = template.code.replaceAll('"vue"', JSON.stringify(import.meta.resolve('vue')))
  return (await import(`data:text/javascript,${encodeURIComponent(code)}`)).render
}
const pages = {
  profile: [Profile, await compilePage('profile')],
  content: [ProfileContent, await compilePage('profile/content')],
  edit: [ProfileEditor, await compilePage('profile/edit')],
}
function descendants(node) {
  return [node, ...(Array.isArray(node.children) ? node.children.flatMap(descendants) : [])]
}
function text(node) {
  return descendants(node).map(child => child.type !== Comment && typeof child.children === 'string' ? child.children.trim() : '').join('')
}

function fixture(t, page = 'profile', mode = 'local') {
  setActivePinia(createPinia())
  globalThis.__campusTestCommunityRepository = { ...createLocalCommunityRepository(), mode }
  globalThis.__campusTestHooks = {}
  const routes = []
  globalThis.uni = { getStorageSync: () => '', navigateTo: ({ url }) => routes.push(url) }
  const community = useCommunityStore()
  const messages = useMessagesStore()
  const scope = effectScope()
  t.after(() => scope.stop())
  const [component, render] = pages[page]
  const profile = proxyRefs(scope.run(() => component.setup({}, { expose() {} })))
  async function renderedNodes() {
    let result
    await renderToString(h({ render() {
      const tree = render(profile, [], {}, profile, {}, {})
      result = descendants(tree)
      return h('view')
    } }))
    return result
  }
  return { profile, community, messages, routes, renderedNodes, hooks: globalThis.__campusTestHooks }
}

test('从个人中心上方打开消息，保留内容栏目，未读数与个人内容不可用状态分别处理', async (t) => {
  const { community, messages, routes, renderedNodes } = fixture(t)
  const inboxButton = nodes => nodes.find(node => node.type === 'button' && node.props?.class?.includes('inbox-entry'))
  const contentButtons = nodes => nodes.filter(node => node.type === 'button' && ['我的发布', '我的收藏'].includes(node.props?.['aria-label']))
  community.accountState = 'active'
  messages.loaded = true
  messages.unreadCount = 105
  const nodes = await renderedNodes()
  const inbox = inboxButton(nodes)
  const content = contentButtons(nodes)
  const hasDot = button => descendants(button).some(child => child.props?.class === 'inbox-dot')
  assert.deepEqual(content.map(node => node.props['aria-label']), ['我的发布', '我的收藏'])
  assert.ok(nodes.indexOf(inbox) < nodes.indexOf(content[0]))
  assert.ok(text(inbox).startsWith('我的消息'))
  assert.ok(hasDot(inbox))
  assert.equal(inbox.props['aria-label'], '我的消息，105 条未读')
  await inbox.props.onClick()
  assert.deepEqual(routes, ['/pages/messages'])
  await content[0].props.onClick()
  await content[1].props.onClick()
  assert.deepEqual(routes.slice(1), ['/pages/profile/content?kind=posts', '/pages/profile/content?kind=favorites'])

  messages.unreadCount = 0
  assert.equal(hasDot(inboxButton(await renderedNodes())), false)
  messages.unreadCount = 12
  messages.storageIssue = '消息读取失败'
  assert.equal(hasDot(inboxButton(await renderedNodes())), true)
  messages.storageIssue = ''
  community.accountState = 'absent'
  let available = await renderedNodes()
  assert.deepEqual(contentButtons(available), [])
  await inboxButton(available).props.onClick()
  community.accountState = 'active'
  community.ownDataError = '个人资料读取失败'
  available = await renderedNodes()
  assert.deepEqual(contentButtons(available), [])
  await inboxButton(available).props.onClick()
  assert.deepEqual(routes.slice(3), ['/pages/messages', '/pages/messages'])
})

test('我的发布和收藏刷新失败时只显示一次重试，重试期间隐藏旧内容与分页', async (t) => {
  const { profile, community, renderedNodes, hooks } = fixture(t, 'content')
  community.accountState = 'active'
  t.mock.method(community, 'refreshOwnDataStatus', async () => ({ status: 'active' }))
  const loadPosts = t.mock.method(community, 'load', async () => {})
  const loadFavorites = t.mock.method(community, 'loadFavorites', async () => {})
  const nextPosts = t.mock.method(community, 'loadMore', async () => {})
  const nextFavorites = t.mock.method(community, 'loadMoreFavorites', async () => {})
  for (const tab of ['posts', 'favorites']) {
    hooks.onLoad({ kind: tab })
    profile.confirmed = true
    profile.verifying = false
    const state = tab === 'posts' ? community.getPostQuery({ mine: true }) : community.favorites
    state.items = [{ id: 'synthetic-private-post' }]
    state.hasMore = true
    state.error = '本次读取未完成'
    const nodes = await renderedNodes()
    const errors = nodes.filter(node => node.props?.title === '内容加载失败')
    assert.equal(errors.length, 1)
    assert.equal(nodes.some(node => ['refresh-error', 'post-list', 'page-status'].includes(node.props?.class)), false)
    hooks.onReachBottom()
    assert.equal(nextPosts.mock.callCount() + nextFavorites.mock.callCount(), 0)
    const retry = errors[0].children.default().find(node => node.type === 'button')
    await retry.props.onClick()
    assert.deepEqual(tab === 'posts' ? loadPosts.mock.calls[0].arguments : loadFavorites.mock.calls[0].arguments, tab === 'posts' ? [{ mine: true }] : [true])
    state.error = ''
    state.loading = true
    const loading = await renderedNodes()
    assert.ok(loading.some(node => node.props?.tone === 'loading'))
    assert.equal(loading.some(node => ['post-list', 'page-status'].includes(node.props?.class)), false)
    state.loading = false
    community.ownDataBusy = true
    assert.equal((await renderedNodes()).some(node => node.props?.class === 'post-list'), false)
    community.ownDataBusy = false
    assert.ok((await renderedNodes()).some(node => node.props?.class === 'post-list'))
  }
})

for (const kind of ['posts', 'favorites']) {
  test(`${kind} 返回上一页后，迟到的账号核验不再发起内容读取`, async (t) => {
    const { community, hooks } = fixture(t, 'content')
    const status = Promise.withResolvers()
    t.mock.method(community, 'refreshOwnDataStatus', () => status.promise)
    const load = t.mock.method(community, kind === 'posts' ? 'load' : 'loadFavorites', async () => {})
    hooks.onLoad({ kind })
    const pending = hooks.onShow()
    hooks.onUnload?.()
    status.resolve({ status: 'active' })
    await pending
    assert.equal(load.mock.callCount(), 0)
  })

  test(`${kind} 换号后隐藏旧列表并停止分页，点重试后重新核验`, async (t) => {
    const { community, hooks, renderedNodes } = fixture(t, 'content')
    community.accountState = 'active'
    const verify = t.mock.method(community, 'refreshOwnDataStatus', async () => ({ status: 'active' }))
    const state = kind === 'posts' ? community.getPostQuery({ mine: true }) : community.favorites
    t.mock.method(community, kind === 'posts' ? 'load' : 'loadFavorites', async () => {
      state.items = [{ id: `synthetic-${community.accountRevision}` }]
      state.hasMore = true
    })
    const more = t.mock.method(community, kind === 'posts' ? 'loadMore' : 'loadMoreFavorites', async () => {})
    hooks.onLoad({ kind })
    await hooks.onShow()
    const ids = async () => (await renderedNodes()).flatMap(node => node.props?.post ? [node.props.post.id] : [])
    assert.deepEqual(await ids(), ['synthetic-0'])
    community.accountRevision++
    hooks.onReachBottom()
    assert.equal(more.mock.callCount(), 0)
    assert.deepEqual(await ids(), [])
    const stateNode = (await renderedNodes()).find(node => node.props?.title === '个人内容暂不可用')
    const retry = stateNode.children.default().find(node => node.type === 'button')
    await retry.props.onClick()
    assert.equal(verify.mock.callCount(), 2)
    assert.deepEqual(await ids(), ['synthetic-1'])
  })
}

test('从我的编辑资料，换号清空草稿后可原地重新读取，旧昵称不会带入新账号', async (t) => {
  const home = fixture(t)
  home.community.loaded = true
  home.community.accountState = 'active'
  home.community.currentUser = { id: 'a', nickname: '合成甲', avatar: 'synthetic-avatar' }
  const edit = (await home.renderedNodes()).find(node => node.props?.['aria-label'] === '编辑资料')
  await edit.props.onClick()
  assert.deepEqual(home.routes, ['/pages/profile/edit'])

  const { profile, community, renderedNodes } = fixture(t, 'edit')
  community.loaded = true
  community.accountState = 'active'
  community.currentUser = home.community.currentUser
  await profile.loadProfile()
  profile.form.nickname = '甲的未保存输入'
  community.accountRevision++
  community.currentUser = { id: 'b', nickname: '合成乙' }
  assert.equal(profile.form.nickname, '')
  assert.equal(profile.fieldsDisabled, true)
  const retry = (await renderedNodes()).find(node => node.type === 'button' && text(node) === '重新读取资料')
  assert.ok(retry)
  await retry.props.onClick()
  assert.equal(profile.form.nickname, '合成乙')
  assert.equal(profile.fieldsDisabled, false)
})

for (const mode of ['local', 'cloud']) {
  test(`填写社区资料前就能分清头像昵称的展示范围与学生认证 · ${mode}`, async (t) => {
    const { profile, renderedNodes } = fixture(t, 'edit', mode)
    for (const entry of ['required', 'setup', 'edit']) {
      profile.required = entry === 'required'
      profile.setup = entry === 'setup'
      const nodes = await renderedNodes()
      const picker = nodes.findIndex(node => node.type === 'button' && node.props?.class === 'avatar-action')
      assert.ok(picker > 0)
      const before = nodes.slice(0, picker).map(node => node.props?.description ?? (node.type === 'text' ? text(node) : '')).join('')
      if (mode === 'local') {
        assert.match(before, /本机演示.*这台设备/, entry)
        assert.doesNotMatch(before, /公开|校园帖子/)
      }
      else {
        assert.match(before, /头像和昵称.*帖子.*评论/, entry)
        assert.doesNotMatch(before, /本机演示|仅存本机/)
      }
      assert.match(text(nodes[0]), /不代表学校认证.*课表/)
    }
  })
}
