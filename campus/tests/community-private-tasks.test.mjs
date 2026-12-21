import assert from 'node:assert/strict'
import { register } from 'node:module'
// eslint-disable-next-line test/no-import-node-test -- This project uses Node's built-in test runner.
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { COMMUNITY_USERS } = await import('../src/data/community.ts')
const { createLocalTasks } = await import('../src/repositories/community/local-tasks.ts')
const { createLocalCommunityRepository, COMMUNITY_STORAGE_KEY } = await import('../src/repositories/community/local.ts')
const { CommunityApiError } = await import('../src/repositories/community/contract.ts')
const { commentDto, notificationDto, taskDto } = await import('../src/repositories/community/dto.ts')
const { parseCommunitySnapshot } = await import('../src/utils/community.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { useTasksStore } = await import('../src/stores/tasks.ts')

const createdAt = '2026-10-01T10:00:00.000Z'
const publicPost = { id: 'synthetic-task', type: 'task', authorId: 'me', content: '合成任务', reward: '5元，不含代垫', location: '合成地点', deadline: '今晚', status: 'open', createdAt, editRevision: 0, likedBy: [], favoritedBy: [] }
const privateComment = { id: 'synthetic-private', postId: publicPost.id, authorId: 'u1', content: 'synthetic_private_body', audience: 'private', recipientUserId: 'me', createdAt }
function memoryStorage(snapshot) {
  const records = new Map(snapshot ? [[COMMUNITY_STORAGE_KEY, structuredClone(snapshot)]] : [])
  globalThis.uni = {
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    removeStorageSync: key => records.delete(key),
    getStorageInfoSync: () => ({ keys: [...records.keys()] }),
  }
  return records
}
function gate() {
  let release
  let entered
  const ready = new Promise(resolve => entered = resolve)
  const waiting = new Promise(resolve => release = resolve)
  return { ready, release, async hold(value) {
    entered()
    await waiting
    return value
  } }
}
function stores(repository) {
  globalThis.__campusTestCommunityRepository = repository
  setActivePinia(createPinia())
  return { community: useCommunityStore(), tasks: useTasksStore() }
}
function taskFixture() {
  let snapshot = { version: 1, currentUserId: 'me', posts: [structuredClone(publicPost)], comments: [] }
  const notifications = []
  const asUser = userId => createLocalTasks({
    read: () => structuredClone(snapshot),
    save: (next) => { snapshot = structuredClone(next) },
    user: () => COMMUNITY_USERS.find(user => user.id === userId),
    generation: () => 0,
    post: id => snapshot.posts.find(post => post.id === id),
    moderate: async () => {},
    notify: notice => notifications.push(notice),
  })
  let request = 0
  const act = (service, action, fields = {}) => service.mutate({ postId: publicPost.id, action, expectedRevision: service.get(publicPost.id).revision, ...(action === 'select' || action === 'accept' ? { expectedPostRevision: snapshot.posts[0].editRevision } : {}), ...fields }, `synthetic-${++request}`)
  return { asUser, act, notifications, snapshot: () => snapshot, editTerms: () => {
    snapshot.posts[0].editRevision++
  } }
}

test('local task: applicants, owner and outsiders see only their permitted notes and contacts through the full lifecycle', async () => {
  const f = taskFixture()
  const owner = f.asUser('me')
  const first = f.asUser('u1')
  const second = f.asUser('u2')
  const outsider = f.asUser('u3')
  await assert.rejects(f.act(owner, 'apply'), { code: 'FORBIDDEN' })
  await f.act(first, 'apply', { note: 'synthetic first applicant note' })
  await f.act(second, 'apply', { note: 'synthetic second applicant note' })
  assert.equal(owner.get(publicPost.id).applications.length, 2)
  assert.equal(first.get(publicPost.id).applications.length, 1)
  assert.deepEqual(outsider.get(publicPost.id).applications, [])
  await assert.rejects(f.act(first, 'share_contact', { kind: 'wechat', value: 'synthetic_contact' }), { code: 'FORBIDDEN' })
  const firstId = first.get(publicPost.id).applications[0].id
  await assert.rejects(f.act(second, 'select', { applicationId: firstId }), { code: 'FORBIDDEN' })
  await f.act(owner, 'select', { applicationId: firstId })
  assert.equal(first.get(publicPost.id).status, 'confirming')
  await assert.rejects(f.act(second, 'accept'), { code: 'FORBIDDEN' })
  await f.act(first, 'accept')
  await f.act(owner, 'share_contact', { kind: 'wechat', value: 'synthetic_owner' })
  await f.act(first, 'share_contact', { kind: 'phone', value: '10000000000' })
  assert.equal(owner.get(publicPost.id).contacts.length, 2)
  assert.equal(first.get(publicPost.id).contacts.length, 2)
  assert.deepEqual(second.get(publicPost.id).contacts, [])
  assert.deepEqual(outsider.get(publicPost.id).contacts, [])
  assert.equal(outsider.get(publicPost.id).selectedApplicationId, undefined)
  const detached = first.get(publicPost.id)
  detached.contacts[0].value = 'consumer change'
  assert.equal(first.get(publicPost.id).contacts[0].value, 'synthetic_owner')
  await f.act(first, 'revoke_contact')
  assert.equal(first.get(publicPost.id).contacts.length, 1)
  assert.equal(first.get(publicPost.id).contacts[0].ownerUserId, 'me')
  await f.act(first, 'request_completion')
  await assert.rejects(f.act(first, 'complete'), { code: 'FORBIDDEN' })
  await f.act(owner, 'complete')
  assert.equal(f.snapshot().posts[0].status, 'completed')
  assert.equal(first.list('accepted').items[0].id, publicPost.id)
  assert.ok(f.notifications.every(notice => notice.content === '任务状态有更新，请查看详情'))
  assert.ok(f.notifications.every(notice => !JSON.stringify(notice).includes('synthetic_owner')))
  assert.ok(parseCommunitySnapshot(f.snapshot()), 'task state survives local snapshot validation')
})

test('local task: a new partner never receives the former contacts; durable retry cannot restore revoked content', async () => {
  const f = taskFixture()
  const owner = f.asUser('me')
  const first = f.asUser('u1')
  const second = f.asUser('u2')
  await f.act(first, 'apply')
  await f.act(second, 'apply')
  await f.act(owner, 'select', { applicationId: first.get(publicPost.id).applications[0].id })
  await f.act(first, 'accept')
  const intent = { postId: publicPost.id, action: 'share_contact', expectedRevision: owner.get(publicPost.id).revision, kind: 'wechat', value: 'synthetic_old_contact' }
  await owner.mutate(intent, 'fixed-share-id')
  await f.act(first, 'release')
  await f.act(owner, 'select', { applicationId: second.get(publicPost.id).applications[0].id })
  await f.act(second, 'accept')
  assert.deepEqual(second.get(publicPost.id).contacts, [])
  assert.deepEqual((await owner.mutate(intent, 'fixed-share-id')).contacts, [], 'idempotent replay returns current permissions, not old body')
  assert.deepEqual(first.get(publicPost.id).contacts, [])
  await f.act(owner, 'cancel')
  await f.act(owner, 'reopen')
  assert.deepEqual(owner.get(publicPost.id).contacts, [])
})

test('local task: stale terms, unauthorized state changes and failed writes never advance task state', async () => {
  const f = taskFixture()
  const owner = f.asUser('me')
  const applicant = f.asUser('u1')
  await f.act(applicant, 'apply')
  const applicationId = applicant.get(publicPost.id).applications[0].id
  f.editTerms()
  await assert.rejects(f.act(owner, 'select', { applicationId, expectedPostRevision: 0 }), { code: 'CONFLICT' })
  assert.equal(owner.get(publicPost.id).status, 'open')
  await f.act(owner, 'select', { applicationId })
  f.editTerms()
  await assert.rejects(f.act(applicant, 'accept', { expectedPostRevision: 1 }), { code: 'CONFLICT' })
  assert.equal(applicant.get(publicPost.id).status, 'confirming')
  await assert.rejects(applicant.mutate({ postId: publicPost.id, action: 'decline', expectedRevision: 0 }, 'stale-id'), { code: 'CONFLICT' })
  const broken = createLocalTasks({ read: f.snapshot, save: () => {
    throw new Error('synthetic disk full')
  }, user: () => COMMUNITY_USERS[1], generation: () => 0, post: () => f.snapshot().posts[0], moderate: async () => {}, notify: () => {} })
  await assert.rejects(f.act(broken, 'decline'), /disk full/)
  assert.equal(owner.get(publicPost.id).status, 'confirming')
})

test('local comments: post ownership grants no access to a third-party private reply; counts and notifications contain no private body', async () => {
  const snapshot = { version: 1, currentUserId: 'me', posts: [structuredClone(publicPost)], comments: [
    { id: 'synthetic-public', postId: publicPost.id, authorId: 'u1', content: '合成公开评论', createdAt },
    { ...privateComment, id: 'synthetic-other-private', recipientUserId: 'u2' },
  ] }
  const records = memoryStorage(snapshot)
  const repository = createLocalCommunityRepository()
  await repository.activateAccount()
  await repository.initialize()
  assert.deepEqual((await repository.listComments(publicPost.id)).items.map(item => item.id), ['synthetic-public'])
  assert.equal(await repository.getComment('synthetic-other-private'), undefined)
  await assert.rejects(repository.createComment({ postId: publicPost.id, content: '合成越权回复', replyToCommentId: 'synthetic-other-private', audience: 'private' }, 'hidden-target'), /回复对象/)
  const created = await repository.createComment({ postId: publicPost.id, content: 'synthetic_private_to_u1', replyToCommentId: 'synthetic-public', audience: 'private' }, 'private-reply')
  assert.equal(created.recipientUserId, 'u1')
  assert.equal((await repository.getPost(publicPost.id)).commentCount, 1)
  await assert.rejects(repository.createComment({ postId: publicPost.id, content: '合成公开转换', replyToCommentId: created.id, audience: 'public' }, 'bad-public'), { code: 'INVALID_INPUT' })
  assert.ok(parseCommunitySnapshot(records.get(COMMUNITY_STORAGE_KEY)))
  const persistedNotices = records.get('nanyue:messages:v1').notifications
  assert.ok(persistedNotices.some(notice => notice.privateComment))
  assert.ok(!JSON.stringify(persistedNotices).includes('synthetic_private_to_u1'))
})

test('本机旧消息随回复撤回更新可见性，保留原帖入口', async () => {
  const snapshot = { version: 1, currentUserId: 'me', posts: [publicPost], comments: [privateComment] }
  const records = memoryStorage(snapshot)
  records.set('nanyue:messages:v1', { version: 1, notifications: [{
    id: 'local-reply',
    type: 'comment',
    recipientUserId: 'me',
    actorUserId: 'u1',
    postId: publicPost.id,
    commentId: privateComment.id,
    privateComment: true,
    createdAt,
  }] })
  const repository = createLocalCommunityRepository()
  const before = (await repository.listNotifications()).items[0]
  assert.equal(before.commentUnavailable, false)
  assert.ok(!before.content.includes(privateComment.content))
  records.set(COMMUNITY_STORAGE_KEY, { ...snapshot, comments: [] })
  const after = (await repository.listNotifications()).items[0]
  assert.equal(after.commentUnavailable, true)
  assert.equal(after.targetUnavailable, false)
  assert.equal(after.postId, publicPost.id)
})

test('comment store: hiding or switching identity while a private exact read or send is pending prevents its body returning to caches', async () => {
  for (const kind of ['read', 'send', 'identity']) {
    memoryStorage({ version: 1, currentUserId: 'me', posts: [structuredClone(publicPost)], comments: [privateComment] })
    const repository = createLocalCommunityRepository()
    const paused = gate()
    const source = kind === 'send' ? 'createComment' : 'getComment'
    repository[source] = async () => paused.hold(structuredClone(privateComment))
    const { community } = stores(repository)
    await community.activateAccount()
    await community.initialize()
    const pending = kind === 'send' ? community.addComment(publicPost.id, privateComment.content, undefined, 'pending-private', 'private') : community.loadComment(privateComment.id, publicPost.id)
    await paused.ready
    if (kind === 'identity')
      community.currentUser = { ...community.currentUser, id: 'u2' }
    else community.clearPrivateComments(publicPost.id)
    paused.release()
    await pending
    assert.ok(!community.comments.some(comment => comment.audience === 'private'), kind)
    assert.ok(!community.getComments(publicPost.id).some(comment => comment.audience === 'private'), kind)
  }
})

test('an exact reply or parent returning after a switch cannot retry or clear the new account’s private replies', async () => {
  for (const stage of ['reply', 'parent', 'denied']) {
    const paused = gate()
    const reads = []
    let user = 'me'
    const reply = { ...privateComment, parentCommentId: 'old-parent' }
    const fresh = { ...privateComment, id: 'fresh-reply', recipientUserId: 'u2' }
    const { community } = stores({
      initialize: async () => ({ id: user }),
      listComments: async () => ({ items: [fresh], hasMore: false }),
      async getComment(id) {
        reads.push([user, id])
        if (user === 'me') {
          if (stage === 'parent' && id === reply.id)
            return reply
          await paused.hold()
          if (stage !== 'denied')
            return id === reply.id ? reply : { ...privateComment, id }
        }
        throw Object.assign(new Error('reply unavailable'), { code: 'NOT_FOUND' })
      },
    })
    await community.initialize()
    const pending = community.loadComment(reply.id, publicPost.id)
    await paused.ready
    user = 'u2'
    await community.refreshCurrentUser()
    await community.loadComments(publicPost.id)
    paused.release()
    await assert.rejects(pending, { code: 'REQUEST_SUPERSEDED' })
    assert.deepEqual(reads, stage === 'parent' ? [['me', reply.id], ['me', 'old-parent']] : [['me', reply.id]])
    assert.deepEqual(community.getComments(publicPost.id), [fresh])
    assert.deepEqual(community.comments, [fresh])
  }
})

test('task store: leaving, changing identity or account revision invalidates private in-flight responses and failures clear former notes and contacts', async () => {
  for (const kind of ['hide', 'identity', 'revision', 'error']) {
    memoryStorage()
    const repository = createLocalCommunityRepository()
    const paused = gate()
    const detail = { postId: publicPost.id, status: 'in_progress', revision: 2, applications: [], contacts: [{ id: 'synthetic-contact', ownerUserId: 'u1', kind: 'wechat', value: 'synthetic_private_contact', createdAt }] }
    repository.getTask = () => paused.hold(detail)
    const { community, tasks } = stores(repository)
    await community.activateAccount()
    await community.initialize()
    const pending = tasks.loadTask(publicPost.id)
    await paused.ready
    if (kind === 'identity')
      community.currentUser = { ...community.currentUser, id: 'u2' }
    else if (kind === 'revision')
      community.accountRevision++
    else if (kind === 'hide')
      tasks.clearPrivate(publicPost.id)
    paused.release()
    await pending
    if (kind === 'error') {
      assert.equal(tasks.getDetail(publicPost.id).detail.contacts.length, 1)
      repository.getTask = async () => {
        throw new Error('synthetic permission failure')
      }
      await assert.rejects(tasks.loadTask(publicPost.id), /permission failure/)
    }
    assert.equal(tasks.getDetail(publicPost.id).detail, undefined, kind)
  }
})

test('local account erasure removes received private bodies and task participation while preserving unrelated people and allowing explicit reopening', async () => {
  const ownTask = { ...publicPost, id: 'synthetic-own-task' }
  const peerTask = { ...publicPost, authorId: 'u1', id: 'synthetic-peer-task', status: 'in_progress' }
  const unrelatedTask = { ...publicPost, authorId: 'u3', id: 'synthetic-unrelated-task', status: 'in_progress' }
  const application = (id, postId, userId) => ({ id, postId, applicant: COMMUNITY_USERS.find(user => user.id === userId), note: userId === 'me' ? 'synthetic_own_application' : 'synthetic unrelated note', status: 'accepted', createdAt, updatedAt: createdAt })
  const contact = (id, ownerUserId, value) => ({ id, ownerUserId, kind: 'wechat', value, createdAt })
  const task = (postId, userId, contacts) => ({ postId, status: 'in_progress', revision: 2, selectedApplicationId: `application-${postId}`, applications: [application(`application-${postId}`, postId, userId)], contacts })
  const records = memoryStorage({
    version: 1,
    currentUserId: 'me',
    posts: [ownTask, peerTask, unrelatedTask],
    comments: [
      { ...privateComment, id: 'synthetic-received', postId: peerTask.id, content: 'synthetic_received_private' },
      { ...privateComment, id: 'synthetic-owned-post-child', postId: ownTask.id, authorId: 'u2', audience: 'public', recipientUserId: undefined },
      { ...privateComment, id: 'synthetic-unrelated-comment', postId: unrelatedTask.id, authorId: 'u3', recipientUserId: 'u4', content: 'synthetic preserved private body' },
    ],
    tasks: {
      [ownTask.id]: task(ownTask.id, 'u2', [contact('own', 'me', 'synthetic_own_contact')]),
      [peerTask.id]: task(peerTask.id, 'me', [contact('peer', 'u1', 'synthetic_peer_contact'), contact('mine', 'me', 'synthetic_own_contact')]),
      [unrelatedTask.id]: task(unrelatedTask.id, 'u4', [contact('other', 'u3', 'synthetic_preserved_contact')]),
    },
    taskRequests: {
      'task:me:synthetic-own-request': { postId: peerTask.id, fingerprint: JSON.stringify({ value: 'synthetic_own_contact' }) },
      'task:u2:synthetic-owned-task-request': { postId: ownTask.id, fingerprint: '{}' },
      'task:u4:synthetic-preserved-request': { postId: unrelatedTask.id, fingerprint: '{}' },
    },
  })
  const mineDraft = `nanyue:reply-draft:v1:local:me:${peerTask.id}`
  const otherDraft = `nanyue:reply-draft:v1:local:u2:${peerTask.id}`
  records.set(mineDraft, { content: 'synthetic_own_draft' })
  records.set(otherDraft, { content: 'synthetic preserved draft' })
  const repository = createLocalCommunityRepository()
  await repository.activateAccount()
  await repository.initialize()
  await repository.startOwnDataDeletion()
  assert.equal((await repository.processOwnDataDeletion()).status, 'absent')
  const saved = records.get(COMMUNITY_STORAGE_KEY)
  assert.ok(parseCommunitySnapshot(saved), 'erasure leaves a valid snapshot without dangling comments or task roots')
  assert.deepEqual(saved.posts.map(post => post.id), [peerTask.id, unrelatedTask.id])
  assert.deepEqual(saved.comments.map(comment => comment.id), ['synthetic-unrelated-comment'])
  assert.equal(saved.tasks[ownTask.id], undefined)
  assert.equal(saved.tasks[peerTask.id].status, 'open')
  assert.deepEqual(saved.tasks[peerTask.id].applications, [])
  assert.deepEqual(saved.tasks[peerTask.id].contacts, [])
  assert.equal(saved.tasks[unrelatedTask.id].contacts[0].value, 'synthetic_preserved_contact')
  assert.deepEqual(Object.keys(saved.taskRequests), ['task:u4:synthetic-preserved-request'])
  assert.equal(records.has(mineDraft), false)
  assert.equal(records.has(otherDraft), true)
  assert.ok(!JSON.stringify(saved).includes('synthetic_own_'))
  assert.ok(!JSON.stringify(saved).includes('synthetic_received_private'))
  const reopened = createLocalCommunityRepository()
  reopened.clearOwnLocalCaches()
  await assert.rejects(reopened.initialize(), { code: 'ACCOUNT_REQUIRED' })
  await reopened.activateAccount()
  assert.equal((await reopened.getTask(peerTask.id)).status, 'open')
  assert.equal(await reopened.getComment('synthetic-received'), undefined)
})

test('account erasure clears the task store and personal lists before a late private response returns; account errors invalidate the session', async () => {
  memoryStorage()
  const repository = createLocalCommunityRepository()
  const delayed = gate()
  const secret = { postId: publicPost.id, status: 'in_progress', revision: 2, applications: [], contacts: [{ id: 'synthetic-contact', ownerUserId: 'u1', kind: 'wechat', value: 'synthetic_private_contact', createdAt }] }
  repository.getTask = () => delayed.hold(secret)
  repository.listMyTasks = async () => ({ items: [publicPost], hasMore: false })
  const { community, tasks } = stores(repository)
  await community.activateAccount()
  await tasks.loadMine('accepted')
  assert.equal(tasks.getMine('accepted').items.length, 1)
  const pending = tasks.loadTask(publicPost.id)
  await delayed.ready
  await community.continueOwnDataDeletion(true)
  delayed.release()
  await pending
  assert.equal(community.accountState, 'absent')
  assert.equal(tasks.getDetail(publicPost.id).detail, undefined)
  assert.deepEqual(tasks.getMine('accepted').items, [])
  await community.activateAccount()
  repository.getTask = async () => {
    throw new CommunityApiError('ACCOUNT_REQUIRED', 'synthetic removed account')
  }
  await assert.rejects(tasks.loadTask(publicPost.id), { code: 'ACCOUNT_REQUIRED' })
  assert.equal(community.accountState, 'absent')
  assert.equal(community.currentUser.id, '')
  assert.equal(tasks.getDetail(publicPost.id).detail, undefined)
})

for (const controllerMode of ['same repository', 'another repository']) {
  for (const operation of ['task application', 'private comment', 'post']) {
    test(`local account generation: a pending ${operation} cannot publish after deletion and reopening from ${controllerMode}`, async () => {
      const foreignPost = { ...publicPost, authorId: 'u1', id: 'synthetic-foreign-task' }
      const records = memoryStorage({ version: 1, currentUserId: 'me', posts: [foreignPost], comments: [] })
      const delayed = gate()
      const oldText = 'synthetic_predeletion_private_text'
      const freshText = 'synthetic_fresh_generation_text'
      const repository = createLocalCommunityRepository({ async check(request) {
        if (request.content.includes(oldText))
          await delayed.hold(undefined)
        return 'pass'
      } }, { demo: true })
      await repository.initialize()
      const publish = (text) => {
        if (operation === 'task application')
          return repository.mutateTask({ postId: foreignPost.id, action: 'apply', expectedRevision: 0, note: text }, 'synthetic-generation-request')
        if (operation === 'private comment')
          return repository.createComment({ postId: foreignPost.id, content: text, audience: 'private' }, 'synthetic-generation-request')
        return repository.createPost({ type: 'dynamic', content: text }, 'synthetic-generation-request')
      }
      const old = publish(oldText)
      await delayed.ready
      const controller = controllerMode === 'same repository' ? repository : createLocalCommunityRepository()
      await controller.startOwnDataDeletion()
      assert.equal((await controller.processOwnDataDeletion()).status, 'absent')
      assert.equal((await controller.activateAccount()).id, 'me', 'public local identity is deliberately reused')
      await publish(freshText)
      delayed.release()
      await assert.rejects(old, { code: 'CONFLICT' })
      const snapshot = records.get(COMMUNITY_STORAGE_KEY)
      assert.ok(parseCommunitySnapshot(snapshot))
      assert.ok(!JSON.stringify(snapshot).includes(oldText), 'deleted-generation text must never return to persistence or request fingerprints')
      assert.ok(JSON.stringify(snapshot).includes(freshText), 'a new request with the same ID can succeed in the new account generation')
    })
  }
}

test('cloud DTOs: legacy public comments remain readable; malformed audience fails closed; private and task notifications use generic text', () => {
  const actor = { publicUserId: 'synthetic-user', displayName: '合成同学', profileSource: 'self_reported' }
  const rawComment = { id: 'synthetic-comment', postId: 'synthetic-post', author: actor, content: '合成正文', createdAt }
  assert.equal(commentDto(rawComment).audience, 'public')
  assert.throws(() => commentDto({ ...rawComment, audience: 'private' }), { code: 'INVALID_RESPONSE' })
  assert.throws(() => commentDto({ ...rawComment, audience: 'unknown' }), { code: 'INVALID_RESPONSE' })
  const rawNotice = { id: 'synthetic-notice', recipientUserId: 'synthetic-recipient', type: 'comment_reply', actor, postId: 'synthetic-post', commentId: 'synthetic-comment', preview: 'synthetic_secret_preview', privateComment: true, createdAt }
  assert.ok(!notificationDto(rawNotice).content.includes('synthetic_secret_preview'))
  assert.equal(notificationDto({ ...rawNotice, type: 'task_update', commentId: undefined, privateComment: false }).type, 'task')
  assert.throws(() => taskDto({ postId: 'synthetic-post', status: 'in_progress', revision: -1, applications: [], contacts: [] }), { code: 'INVALID_RESPONSE' })
})
