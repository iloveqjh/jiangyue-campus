const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { memoryDb } = require('../test-support/memory-db')

async function twoStudents() {
  let now = 1_800_000_000_000
  const api = createApi(memoryDb(), {
    now: () => ++now,
    feedEnabled: true,
    feedKey: 'synthetic-campus-wall-task-feed-key',
    lifecycleEnabled: true,
    trashRetentionMs: 60000,
    moderation: { check: async () => 'pass' },
  })
  async function activate(name) {
    const request = (action, input = {}) => api({ action, input }, name)
    async function call(action, input = {}) {
      const response = await request(action, input)
      assert.equal(response.ok, true, `${name}/${action}: ${JSON.stringify(response.error)}`)
      return response.data
    }
    const account = await call('activateMyCommunityAccount', { confirm: true })
    return { call, request, id: account.publicUserId }
  }
  const owner = await activate('synthetic-wall-student-a')
  const helper = await activate('synthetic-wall-student-b')
  const post = await owner.call('createPost', {
    category: 'task',
    content: '请顺路带一份合成讲义到阅览室。',
    location: '演示阅览室',
    reward: '当面致谢',
    deadline: '今天下午',
    clientRequestId: 'publish-handout',
  })
  return { owner, helper, post }
}

async function unreadTask(student, actor, post) {
  const inbox = await student.call('listNotifications')
  const unread = inbox.items.filter(item => !item.readAt)
  assert.equal(unread.length, 1)
  assert.equal(inbox.unreadCount, 1)
  const [notice] = unread
  assert.equal(notice.type, 'task_update')
  assert.equal(notice.postId, post.id)
  assert.equal(notice.actor.publicUserId, actor.id)
  assert.equal(notice.recipientUserId, student.id)
  assert.equal(notice.targetUnavailable, false)
  await student.call('markNotificationsRead', { ids: [notice.id] })
  assert.equal((await student.call('listNotifications')).unreadCount, 0)
  const original = await student.call('getPost', { postId: notice.postId })
  const task = await student.call('getTask', { postId: original.id })
  assert.equal(original.id, task.postId)
  assert.equal(original.progressStatus, task.status)
  return { original, task }
}

function mutate(student, task, action, fields = {}) {
  return student.call('mutateTask', {
    postId: task.postId,
    action,
    expectedRevision: task.revision,
    clientRequestId: `journey-${action}`,
    ...fields,
  })
}

test('two students follow the task channel, their own inboxes and the same application through handoff and completion', async () => {
  const { owner, helper, post } = await twoStudents()
  const feed = await helper.call('listFeedV2', { category: 'task' })
  assert.deepEqual(feed.items.map(item => [item.id, item.progressStatus]), [[post.id, 'open']])
  const offered = await helper.call('getTask', { postId: feed.items[0].id })
  const fields = { note: '合成申请：我可以在闭馆前顺路带到。' }
  const applied = await mutate(helper, offered, 'apply', fields)
  const retry = await mutate(helper, offered, 'apply', fields)
  assert.deepEqual(retry, applied)
  assert.equal((await helper.call('listNotifications')).unreadCount, 0)

  const application = await unreadTask(owner, helper, post)
  assert.equal(application.task.status, 'open')
  assert.equal(application.task.applications.length, 1)
  const [pending] = application.task.applications
  assert.equal(pending.id, applied.applications[0].id)
  assert.equal(pending.note, fields.note)
  assert.equal(pending.status, 'pending')
  await mutate(owner, application.task, 'select', { applicationId: pending.id, expectedPostRevision: application.original.editRevision })

  const invitation = await unreadTask(helper, owner, post)
  assert.equal(invitation.task.status, 'confirming')
  assert.equal(invitation.task.selectedApplicationId, pending.id)
  const accepted = await mutate(helper, invitation.task, 'accept', { expectedPostRevision: invitation.original.editRevision })
  assert.equal((await unreadTask(owner, helper, post)).task.status, 'in_progress')
  await mutate(helper, accepted, 'request_completion')
  const handoff = await unreadTask(owner, helper, post)
  assert.equal(handoff.task.status, 'awaiting_completion')
  await mutate(owner, handoff.task, 'complete')

  const finished = await unreadTask(helper, owner, post)
  assert.equal(finished.task.status, 'completed')
  assert.equal(finished.task.selectedApplicationId, pending.id)
  const acceptedList = await helper.call('listMyTasks', { role: 'accepted' })
  assert.deepEqual(acceptedList.items.map(item => [item.id, item.progressStatus]), [[post.id, 'completed']])
  const channel = await helper.call('listFeedV2', { category: 'task' })
  assert.equal(channel.items.find(item => item.id === post.id)?.progressStatus, 'completed')
})

test('an old task notice reports the unavailable original after its author moves the post to the recycle bin', async () => {
  const { owner, helper, post } = await twoStudents()
  const open = await helper.call('getTask', { postId: post.id })
  const applied = await mutate(helper, open, 'apply')
  const ownerView = await owner.call('getTask', { postId: post.id })
  const invited = await mutate(owner, ownerView, 'select', { applicationId: applied.applications[0].id, expectedPostRevision: post.editRevision })
  const [invitation] = (await helper.call('listNotifications')).items
  assert.equal(invitation.targetUnavailable, false)
  await mutate(owner, invited, 'cancel')
  await owner.call('changePostLifecycle', { postId: post.id, action: 'trash', expectedRevision: post.lifecycleRevision ?? 0, clientRequestId: 'trash-task' })

  const inbox = await helper.call('listNotifications')
  const stale = inbox.items.find(item => item.id === invitation.id)
  assert.equal(stale.postId, post.id)
  assert.equal(stale.targetUnavailable, true)
  assert.equal(stale.postPreview, '原内容已不可见')
  const staleDetail = await helper.request('getTask', { postId: stale.postId })
  assert.equal(staleDetail.error?.code, 'NOT_FOUND')
  assert.match(staleDetail.error.message, /任务不存在或不可见/)
  assert.equal((await helper.call('listMyTasks', { role: 'applied' })).items.length, 0)
})
