const { Buffer } = require('node:buffer')
const { createHash } = require('node:crypto')

const fixtureId = '_qa_private_replies_v1'
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const identifier = value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value)

async function runPrivateScenario({ db, createApi, config, state, check, scenario }) {
  const identities = ['owner_admin', 'sender', 'recipient'].map(role => `${config.prefix}private_${role}`)
  const accounts = identities.map(who => `u_${digest([who])}`)
  const scope = digest([config.environment, config.functionName, config.prefix, 'private-replies-v1'])
  const publicBody = '合成E验收公开帖子，应在其他账号擦除后保留'
  const rootBody = '合成E验收公开回应'
  const bodies = [0, 1, 2].map(index => `qa_private_${digest([config.prefix, index]).slice(0, 18)}`)
  let job = await db.get('requests', fixtureId)
  const time = job?.businessTime ?? state.now
  // Real createApi; no feature, WeChat, storage or subscription adapters.
  const api = createApi(db, { now: () => time, moderation: { check: async () => 'pass' } })
  async function call(who, action, input = {}) {
    state.stage = action
    const response = await api({ action, input }, who)
    if (response?.ok !== true) {
      state.businessCode = response?.error?.code
      throw new Error('QA_BUSINESS_REJECTED')
    }
    return response.data
  }
  async function denied(who, action, input, code, stage) {
    state.stage = action
    const response = await api({ action, input }, who)
    check(response?.ok === false && response.error?.code === code, stage)
  }
  function structure() {
    check(job?._qaRun === config.prefix && job.version === 1 && job.scope === scope
      && !Object.keys(job).some(key => !['_id', '_qaRun', 'version', 'scope', 'accountKeys', 'businessTime', 'phase', 'userIds', 'postId', 'rootId', 'privateIds'].includes(key))
      && Number.isSafeInteger(job.businessTime) && job.businessTime > 0 && job.businessTime <= state.now
      && JSON.stringify(job.accountKeys) === JSON.stringify(accounts)
      && ['preparing', 'seeded', 'read_verified', 'erasing', 'erased'].includes(job.phase), 'E_FIXTURE_SCOPE')
    check(job.phase !== 'preparing', 'E_SEED_INCOMPLETE_NO_REPLAY')
    check(Array.isArray(job.userIds) && job.userIds.length === 3 && job.userIds.every(identifier)
      && new Set(job.userIds).size === 3 && identifier(job.postId) && identifier(job.rootId)
      && job.postId.startsWith('post_') && job.rootId.startsWith('comment_')
      && Array.isArray(job.privateIds) && job.privateIds.length === 3 && new Set(job.privateIds).size === 3
      && job.privateIds.every(id => identifier(id) && id.startsWith('private_comment_')), 'E_FIXTURE_IDENTIFIERS')
  }
  async function owners(allowErasedSender = false) {
    for (let index = 0; index < 3; index++) {
      const user = await db.get('users', accounts[index])
      if (index === 1 && allowErasedSender && !user)
        continue
      check(user?._qaRun === config.prefix && user.openid === identities[index] && user.publicUserId === job.userIds[index]
        && (index !== 0 || user.role === 'admin'), 'E_ACCOUNT_BINDING')
    }
  }
  async function visibleFixture() {
    await owners()
    const post = await db.get('posts', job.postId)
    const root = await db.get('comments', job.rootId)
    check(post?._qaRun === config.prefix && post.visibility === 'active' && post.authorUserId === job.userIds[0]
      && post.content === publicBody && post.commentCount === 1, 'E_PUBLIC_POST_BINDING')
    check(root?._qaRun === config.prefix && root.visibility === 'active' && root.audience === 'public'
      && root.authorUserId === job.userIds[2] && root.postId === job.postId && root.content === rootBody, 'E_PUBLIC_ROOT_BINDING')
    for (let index = 0; index < 3; index++) {
      const row = await db.get('private_comments', job.privateIds[index])
      check(row?._qaRun === config.prefix && row.visibility === 'active' && row.audience === 'private'
        && row.authorUserId === job.userIds[1] && row.privateRecipientUserId === job.userIds[2]
        && row.postId === job.postId && row.replyToCommentId === job.rootId && row.content === bodies[index]
        && row.createdAt === job.businessTime, 'E_PRIVATE_ROW_BINDING')
      check(await db.get('comments', row._id) === undefined, 'E_PRIVATE_NOT_IN_PUBLIC_TABLE')
    }
  }

  if (scenario === 'privateSeed') {
    if (job) {
      structure()
      check(['seeded', 'read_verified'].includes(job.phase), 'E_SEED_CANNOT_RECREATE_ERASED_ACCOUNT')
      await visibleFixture()
      return { seeded: true, reentered: true, privateRows: 3, publicComments: 1, privateStorageVerified: true }
    }
    // Persist intent first. A partial/unknown seed is never automatically replayed.
    job = { version: 1, scope, accountKeys: accounts, businessTime: time, phase: 'preparing' }
    await db.set('requests', fixtureId, job)
    job = await db.get('requests', fixtureId)
    check(job?._qaRun === config.prefix && job.scope === scope && job.phase === 'preparing', 'E_SEED_INTENT')
    const users = []
    for (let index = 0; index < identities.length; index++) {
      await call(identities[index], 'activateMyCommunityAccount', { confirm: true })
      const user = await db.get('users', accounts[index])
      check(user?._qaRun === config.prefix && user.openid === identities[index], 'E_ENROLLMENT')
      users.push(user)
    }
    await db.set('users', accounts[0], { ...users[0], role: 'admin' })
    const post = await call(identities[0], 'createPost', { category: 'dynamic', content: publicBody, clientRequestId: 'qa-private-post' })
    const root = await call(identities[2], 'createComment', { postId: post.id, content: rootBody, clientRequestId: 'qa-private-root' })
    await denied(identities[1], 'createComment', { postId: post.id, content: bodies[0], audience: 'private', replyToCommentId: root.id, clientRequestId: 'qa-private-public-denied' }, 'INVALID_INPUT', 'E_PUBLIC_ACTION_PRIVATE_REJECTED')
    const ids = []
    for (let index = 0; index < 3; index++) {
      const comment = await call(identities[1], 'createPrivateComment', { postId: post.id, content: bodies[index], audience: 'private', replyToCommentId: root.id, clientRequestId: `qa-private-${index}` })
      check(comment.audience === 'private' && comment.recipientUserId === users[2].publicUserId, 'E_DERIVED_RECIPIENT')
      ids.push(comment.id)
    }
    job = { ...job, phase: 'seeded', userIds: users.map(user => user.publicUserId), postId: post.id, rootId: root.id, privateIds: ids }
    structure()
    await visibleFixture()
    const legacy = await call(identities[1], 'listComments', { postId: post.id, limit: 10 })
    check(legacy.items.length === 1 && legacy.items[0].id === root.id && !legacy.hasMore, 'E_LEGACY_PUBLIC_ONLY')
    await denied(identities[1], 'getComment', { commentId: ids[0] }, 'NOT_FOUND', 'E_LEGACY_EXACT_PRIVATE_DENIED')
    await db.set('requests', fixtureId, job)
    return { seeded: true, reentered: false, privateRows: 3, publicComments: 1, privateStorageVerified: true }
  }

  structure()
  if (scenario === 'privateRead') {
    check(['seeded', 'read_verified'].includes(job.phase), 'E_READ_PHASE')
    await visibleFixture()
    const oldestFirst = [job.rootId, ...job.privateIds].sort()
    const newestFirst = [...oldestFirst].reverse()
    for (const who of identities.slice(1)) {
      for (let index = 0; index < 3; index++) {
        const row = await call(who, 'getComment', { commentId: job.privateIds[index], includePrivate: true })
        check(row.audience === 'private' && row.content === bodies[index], 'E_PARTICIPANT_EXACT')
      }
      const first = await call(who, 'listComments', { postId: job.postId, limit: 2, includePrivate: true })
      check(first.items.length === 2 && first.hasMore === true && typeof first.cursor === 'string' && first.cursor.startsWith('newest.'), 'E_PRIVATE_FIRST_PAGE')
      const second = await call(who, 'listComments', { postId: job.postId, limit: 2, includePrivate: true, cursor: first.cursor })
      check(second.items.length === 2 && second.hasMore === false
        && JSON.stringify([...first.items, ...second.items].map(row => row.id)) === JSON.stringify(newestFirst)
        && [...first.items, ...second.items].every(row => Date.parse(row.createdAt) === job.businessTime), 'E_SAME_TIME_PAGES')
    }
    // An in-flight older client continues after the first item in ascending order.
    const legacyCursor = Buffer.from(JSON.stringify({ time: job.businessTime, id: oldestFirst[0] })).toString('base64url')
    const readOlderClient = cursor => call(identities[2], 'listComments', { postId: job.postId, limit: 2, includePrivate: true, cursor })
    const legacyPage = await readOlderClient(legacyCursor)
    check(legacyPage.hasMore === true && typeof legacyPage.cursor === 'string' && !legacyPage.cursor.startsWith('newest.')
      && JSON.stringify(legacyPage.items.map(row => row.id)) === JSON.stringify(oldestFirst.slice(1, 3)), 'E_LEGACY_SAME_TIME_PAGE')
    const legacyEnd = await readOlderClient(legacyPage.cursor)
    check(legacyEnd.hasMore === false && legacyEnd.items.length === 1 && legacyEnd.items[0].id === oldestFirst[3], 'E_LEGACY_SAME_TIME_END')
    for (const id of job.privateIds)
      await denied(identities[0], 'getComment', { commentId: id, includePrivate: true }, 'NOT_FOUND', 'E_OWNER_ADMIN_PRIVATE_DENIED')
    const outsider = await call(identities[0], 'listComments', { postId: job.postId, limit: 2, includePrivate: true })
    check(outsider.items.length === 1 && outsider.items[0].id === job.rootId && !outsider.hasMore, 'E_OWNER_ADMIN_LIST_REDACTED')
    const reportFilter = { targetId: job.privateIds[0], reporterUserId: job.userIds[1] }
    let reports = await db.scan('reports', { filter: reportFilter, limit: 2 })
    if (!reports.length) {
      await call(identities[1], 'reportContent', { targetType: 'comment', targetId: job.privateIds[0], reason: 'privacy' })
      reports = await db.scan('reports', { filter: reportFilter, limit: 2 })
    }
    check(reports.length === 1 && reports[0]._qaRun === config.prefix && reports[0].targetPreview === ''
      && !bodies.some(body => JSON.stringify(reports[0]).includes(body)), 'E_REPORT_NO_PRIVATE_SNAPSHOT')
    const queue = await call(identities[0], 'listReports', { limit: 2 })
    check(queue.items.length === 1 && queue.items[0].target.preview === bodies[0]
      && !JSON.stringify(queue).includes(bodies[1]) && !JSON.stringify(queue).includes(bodies[2]), 'E_REPORT_ONLY_SINGLE_PREVIEW')
    await denied(identities[0], 'getComment', { commentId: job.privateIds[0], includePrivate: true }, 'NOT_FOUND', 'E_REPORT_DOES_NOT_GRANT_GENERAL_READ')
    await db.set('requests', fixtureId, { ...job, phase: 'read_verified' })
    return { participants: 2, nonparticipantAdministrators: 1, exactReads: 6, sameTimePages: 4, legacyContinuationPages: 2, singleReportPreviewVerified: true, privateSnapshotStored: false }
  }

  check(scenario === 'privateErasure' && ['read_verified', 'erasing', 'erased'].includes(job.phase), 'E_ERASURE_PHASE')
  await owners(true)
  let status = await call(identities[1], 'getOwnDataDeletionStatus')
  if (status.status === 'active') {
    check(job.phase === 'read_verified', 'E_ERASURE_UNKNOWN_START_NO_REPLAY')
    await visibleFixture()
    job = { ...job, phase: 'erasing' }
    await db.set('requests', fixtureId, job)
    status = await call(identities[1], 'startOwnDataDeletion', { confirm: true })
    check(status.status === 'deleting' && status.hasMore === true, 'E_ERASURE_STARTED')
  }
  let batches = 0
  for (; status.status === 'deleting' && status.hasMore && batches < 4; batches++)
    status = await call(identities[1], 'processOwnDataDeletion')
  check(['deleting', 'absent'].includes(status.status), 'E_ERASURE_STATUS')
  if (status.status !== 'absent') {
    check(status.hasMore === true, 'E_ERASURE_CONTINUATION')
    return { completed: false, hasMore: true, batches, fixtureLedgerRetained: true, mediaAndSubscriptionsVerified: false }
  }
  check(status.hasMore === false && await db.get('users', accounts[1]) === undefined, 'E_ERASURE_ACCOUNT_REMOVED')
  for (const id of job.privateIds) {
    const row = await db.get('private_comments', id)
    check(row?._qaRun === config.prefix && row.visibility === 'deleted' && row.content === '' && row.authorUserId === 'user_deleted'
      && !bodies.some(body => JSON.stringify(row).includes(body)), 'E_ERASURE_PRIVATE_BODY')
  }
  check(await db.count('requests', { ownerUserId: job.userIds[1] }) === 0, 'E_ERASURE_REQUEST_COPIES')
  check(await db.count('notifications', { 'actor.publicUserId': job.userIds[1] }) === 0
    && await db.count('notifications', { recipientUserId: job.userIds[1] }) === 0, 'E_ERASURE_NOTICE_COPIES')
  const post = await call(identities[0], 'getPost', { postId: job.postId })
  const root = await call(identities[2], 'getComment', { commentId: job.rootId })
  check(post.content === publicBody && post.commentCount === 1 && root.content === rootBody, 'E_ERASURE_OTHER_PUBLIC_CONTENT_PRESERVED')
  await owners(true)
  if (job.phase !== 'erased')
    await db.set('requests', fixtureId, { ...job, phase: 'erased' })
  return { completed: true, hasMore: false, batches, privateTombstones: 3, requestAndNotificationCopiesRemoved: true, otherPublicContentPreserved: true, fixtureLedgerRetained: true, mediaAndSubscriptionsVerified: false }
}

module.exports = { runPrivateScenario }
