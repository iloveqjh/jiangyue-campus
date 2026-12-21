// Run in communityApi with Node 24, --out result.json [--source candidate-root].
// Use --unmerged only with an older source that lacks request coalescing.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { Socket } = require('node:net')
const { dirname, join, resolve } = require('node:path')
const process = require('node:process')
const { parseArgs } = require('node:util')
const { loadDb } = require('./community-load-db')
const { scenario } = require('./community-load-fixture')

const { values } = parseArgs({ options: { source: { type: 'string' }, out: { type: 'string' }, unmerged: { type: 'boolean' } } })
const lib = values.source ? resolve(values.source, 'cloudfunctions/communityApi/lib') : resolve(__dirname, '../lib')
const output = resolve(values.out)
assert.ok(output.endsWith('.json'))
function blocked() {
  throw new Error('Network disabled during local burst')
}
Socket.prototype.connect = blocked
globalThis.fetch = blocked
const { createApi } = require(join(lib, 'api.js'))
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const now = 1_800_000_000_000
const series = (n, make) => Array.from({ length: n }, (_, i) => make(i))

function prepare() {
  const { db, table, put } = loadDb()
  const [{ user: owner }, { user: writer }] = scenario(lib, 100).tasks
  put('users', owner)
  put('users', writer)
  const author = { publicUserId: owner.publicUserId, displayName: owner.displayName }
  put('posts', { _id: 'source', authorUserId: owner.publicUserId, author, category: 'dynamic', content: '合成原帖', visibility: 'active', commentCount: 0, createdAt: now - 100, updatedAt: now - 100 })
  let verdict = 'pass'
  let checks = 0
  const moderation = {
    async check() {
      checks++
      return verdict
    },
  }
  const api = createApi(db, { moderation, profileSetupRequired: true, now: () => now })
  const post = (clientRequestId, content = '合成帖子') => api({ action: 'createPost', input: { category: 'dynamic', clientRequestId, content } }, writer.openid)
  const comment = (clientRequestId, content = '合成跟帖') => api({ action: 'createComment', input: { postId: 'source', clientRequestId, content } }, writer.openid)
  return { post, comment, table, checks: () => checks, review: value => (verdict = value) }
}

async function burst(same) {
  const f = prepare()
  const report = {}
  for (const [kind, limit, content] of [['post', 10, '合成帖子'], ['comment', 40, '合成跟帖']]) {
    const before = f.checks()
    const id = i => same ? 'same-id' : `distinct-${i}`
    const responses = await Promise.all(series(1000, i => f[kind](id(i), i % 2 ? content : ` ${content} `)))
    const accepted = responses.filter(result => result.ok)
    const denied = responses.filter(result => result.error?.code === 'RATE_LIMITED')
    const ids = new Set(accepted.map(result => result.data.id))
    assert.equal(accepted.length, same && !values.unmerged ? 1000 : limit)
    assert.equal(denied.length, 1000 - accepted.length)
    assert.equal(ids.size, same ? 1 : limit)
    assert.equal(f.checks() - before, same && !values.unmerged ? 1 : limit)
    const first = responses.findIndex(result => result.ok)
    assert.deepEqual(await f[kind](id(first)), responses[first])
    assert.equal(f.checks() - before, same && !values.unmerged ? 1 : limit)
    report[kind] = { sent: responses.length, accepted: accepted.length, rateLimited: denied.length, distinct: ids.size, checks: f.checks() - before }
  }
  assert.equal(f.table('requests').size, report.post.distinct + report.comment.distinct)
  assert.equal(f.table('posts').size, report.post.distinct + 1)
  assert.equal(f.table('comments').size, report.comment.distinct)
  assert.equal(f.table('notifications').size, report.comment.distinct)
  assert.equal(f.table('posts').get('source').commentCount, report.comment.distinct)
  return report
}

async function conflicts() {
  const f = prepare()
  const results = await Promise.all([f.post('mixed', '合成正文甲'), f.post('mixed', '合成正文乙')])
  assert.equal(results.filter(result => result.ok).length, 1)
  assert.equal(results.filter(result => result.error?.code === 'CONFLICT').length, 1)
  const { tasks, api } = scenario(lib, 100)
  const { event, user } = tasks.find(task => task.event.action === 'createPost')
  const reversed = { ...event.input, mediaAssetIds: [...event.input.mediaAssetIds].reverse() }
  const media = await Promise.all([event.input, reversed].map(input => api({ action: event.action, input }, user.openid)))
  assert.equal(media.filter(result => result.ok).length, 1)
  assert.equal(media.filter(result => result.error?.code === 'CONFLICT').length, 1)
  const accepted = media.findIndex(result => result.ok)
  assert.deepEqual(media[accepted].data.media.map(item => item.id), [event.input, reversed][accepted].mediaAssetIds)
  f.review('error')
  const failures = await Promise.all(series(4, () => f.post('unavailable')))
  assert.ok(failures.every(result => result.error?.code === 'MODERATION_UNAVAILABLE'))
  assert.equal(f.table('requests').size, 1)
  f.review('pass')
  const recovered = await f.post('unavailable')
  assert.equal(recovered.ok, true)
  f.table('posts').get(recovered.data.id).visibility = 'hidden'
  assert.equal((await f.post('unavailable')).error.code, 'POST_HIDDEN')
  return { bodyConflict: true, imageOrderConflict: true, failedThenRetried: true, hiddenOnReplay: true }
}

async function main() {
  const report = {
    node: process.version,
    time: new Date().toISOString(),
    api: digest(join(lib, 'api.js')),
    script: digest(__filename),
    mode: 'Local createApi, one account per stage, one instance, simulated moderation, no external database',
    distinct: await burst(false),
    same: await burst(true),
    conflicts: await conflicts(),
  }
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' })
  console.warn(report)
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
