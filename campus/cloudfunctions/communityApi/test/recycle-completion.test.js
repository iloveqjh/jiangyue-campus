const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { currentUser } = require('../lib/auth')
const { createRecycleActions } = require('../lib/recycle')
const { memoryDb } = require('../test-support/memory-db')

async function fixture() {
  const db = memoryDb()
  let now = 1_800_000_000_000
  const api = createApi(db, { now: () => now, moderation: { check: async () => 'pass' } })
  const actors = {}
  for (const name of ['owner', 'other', 'admin']) {
    assert.equal((await api({ action: 'activateMyCommunityAccount', input: { confirm: true } }, name)).ok, true)
    actors[name] = await currentUser(db, name)
  }
  actors.admin.role = 'admin'
  await db.set('users', actors.admin._id, actors.admin)
  db.recyclePosts = async (owner, { until, cursor, limit }) => [...(db.collections.get('posts')?.values() ?? [])]
    .filter(row => row.authorUserId === owner && ['trashed', 'hidden'].includes(row.visibility) && row.trash?.at >= 0 && row.trash.at <= until
      && (!cursor || row.trash.at < cursor.time || (row.trash.at === cursor.time && row._id < cursor.id)))
    .sort((a, b) => b.trash.at - a.trash.at || (a._id < b._id ? 1 : a._id > b._id ? -1 : 0))
    .slice(0, limit)
    .map(row => structuredClone(row))
  const settings = { write: true, retentionMs: 1000, key: 'synthetic-recycle-secret-32-characters-long' }
  const actions = createRecycleActions(db, settings, () => now)
  async function post(id, extra = {}) {
    const row = { _id: id, authorUserId: actors.owner.publicUserId, category: 'dynamic', content: '合成本人回收正文', createdAt: now - 10000, visibility: 'trashed', lifecycleRevision: 1, moderationRevision: 0, trash: { at: now - 1, until: now + 1000, moderationRevision: 0 }, privateComment: 'never-project-comment', taskContact: 'never-project-contact', fileID: 'never-project-storage', ...extra }
    await db.set('posts', id, row)
    return row
  }
  return { db, actors, settings, actions, post, advance: ms => now += ms, now: () => now }
}

test('recycle API returns the signed-in owner’s rows only and respects the lifecycle switch', async () => {
  const { db, now, actors, settings, post } = await fixture()
  await post('owned')
  const api = createApi(db, { now, lifecycleEnabled: true, feedKey: settings.key, trashRetentionMs: settings.retentionMs })
  const event = { action: 'listMyTrashedPosts', input: { authorUserId: actors.owner.publicUserId } }
  assert.deepEqual((await api(event, 'other')).data.items, [])
  const page = (await api(event, 'owner')).data
  assert.deepEqual(page.items.map(row => row.id), ['owned'])
  assert.equal(page.items[0].canRestore, true)
  assert.doesNotMatch(JSON.stringify(page), /never-project|authorUserId|fileID/)
  const disabled = createApi(db, { now, lifecycleEnabled: false })
  assert.equal((await disabled(event, 'owner')).ok, false)
})

test('recycle lists only the current owner, including legacy recovery rows, and projects no private relationships', async () => {
  const f = await fixture()
  await f.post('new')
  await f.post('old', { visibility: 'hidden' })
  await f.post('other', { authorUserId: f.actors.other.publicUserId })
  await f.post('only-hidden', { visibility: 'hidden', trash: undefined })
  const result = await f.actions.listMyTrashedPosts({ authorUserId: f.actors.other.publicUserId }, f.actors.owner)
  assert.deepEqual(result.items.map(row => row.id), ['old', 'new'])
  assert.doesNotMatch(JSON.stringify(result), /never-project|authorUserId|fileID/)
  assert.equal(result.items[0].canRestore, true)
  assert.deepEqual((await f.actions.listMyTrashedPosts({}, f.actors.admin)).items, [])
})

test('recycle binds encrypted continuation to identity, purpose, limit and a frozen upper time', async () => {
  const f = await fixture()
  await f.post('z')
  await f.post('y')
  await f.post('x')
  const first = await f.actions.listMyTrashedPosts({ limit: 1 }, f.actors.owner)
  assert.deepEqual(first.items.map(row => row.id), ['z'])
  assert.ok(first.cursor.startsWith('2.'))
  const altered = first.cursor.slice(0, -1) + (first.cursor.endsWith('a') ? 'b' : 'a')
  for (const [input, actor] of [[{ limit: 1, cursor: altered }, f.actors.owner], [{ limit: 2, cursor: first.cursor }, f.actors.owner], [{ limit: 1, cursor: first.cursor }, f.actors.other]])
    await assert.rejects(f.actions.listMyTrashedPosts(input, actor), { code: 'CONFLICT' })
  f.advance(5)
  await f.post('newer')
  const second = await f.actions.listMyTrashedPosts({ limit: 1, cursor: first.cursor }, f.actors.owner)
  const third = await f.actions.listMyTrashedPosts({ limit: 1, cursor: second.cursor }, f.actors.owner)
  assert.deepEqual([...first.items, ...second.items, ...third.items].map(row => row.id), ['z', 'y', 'x'])
  assert.equal(third.hasMore, false)
  f.advance(900000)
  await assert.rejects(f.actions.listMyTrashedPosts({ limit: 1, cursor: first.cursor }, f.actors.owner), { code: 'CONFLICT' })
})

test('recycle explains expiry and intervening administrator decisions without granting restoration', async () => {
  const f = await fixture()
  await f.post('expired', { trash: { at: f.now() - 100, until: f.now(), moderationRevision: 0 } })
  await f.post('moderated', { moderationRevision: 2 })
  const items = (await f.actions.listMyTrashedPosts({}, f.actors.owner)).items
  assert.equal(items.find(row => row.id === 'expired').blockedReason, 'expired')
  assert.equal(items.find(row => row.id === 'moderated').blockedReason, 'moderated')
  assert.ok(items.every(row => row.canRestore === false))
})

test('recycle final recheck refuses a row restored while the indexed query was in flight', async () => {
  const f = await fixture()
  const row = await f.post('racing')
  const getMany = f.db.getMany.bind(f.db)
  f.db.getMany = async (collection, ids) => {
    await f.db.set('posts', row._id, { ...row, visibility: 'active', trash: undefined })
    return getMany(collection, ids)
  }
  await assert.rejects(f.actions.listMyTrashedPosts({}, f.actors.owner), { code: 'CONFLICT' })
})

test('recycle account deletion fences an already started list before body delivery', async () => {
  const f = await fixture()
  await f.post('private')
  const query = f.db.recyclePosts
  f.db.recyclePosts = async (...args) => {
    const rows = await query(...args)
    await f.db.set('users', f.actors.owner._id, { ...f.actors.owner, deletion: { stage: 0 } })
    return rows
  }
  await assert.rejects(f.actions.listMyTrashedPosts({}, f.actors.owner), { code: 'ACCOUNT_DELETING' })
})

test('recycle fails closed without feature configuration or for invalid paging', async () => {
  const f = await fixture()
  for (const settings of [{ ...f.settings, write: false }, { ...f.settings, retentionMs: undefined }, { ...f.settings, key: undefined }])
    await assert.rejects(createRecycleActions(f.db, settings, f.now).listMyTrashedPosts({}, f.actors.owner), { code: 'FORBIDDEN' })
  for (const limit of [0, 51, 1.5])
    await assert.rejects(f.actions.listMyTrashedPosts({ limit }, f.actors.owner), { code: 'INVALID_INPUT' })
})
