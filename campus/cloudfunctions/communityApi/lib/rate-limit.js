const { freshUser } = require('./auth')
const { fail } = require('./validation')

// Per-user fixed one-minute windows, stored on the user inside the mutation transaction.
// Idempotent retries return before reaching this guard. No in-memory global rate counters.
async function rateLimit(tx, user, kind, now) {
  const limits = { 'post': 10, 'comment': 40, 'report': 15, 'moderation-post': 10, 'moderation-comment': 40, 'moderation-edit': 30, 'moderation-profile': 10, 'moderation-material': 10, 'moderation-feedback': 10, 'moderation-resolution': 30, 'moderation-restore': 30, 'moderation-material-proposal-submit': 6, 'moderation-material-proposal-return': 15 }
  const fresh = await freshUser(tx, user)
  limits['post-lifecycle'] = 20
  limits['post-draft-close'] = 10
  const window = Math.floor(now / 60000)
  const previous = fresh.limits?.[kind]
  const count = previous?.window === window ? previous.count + 1 : 1
  if (!limits[kind] || count > limits[kind])
    fail('RATE_LIMITED', '操作较频繁，请稍后重试。')
  await tx.set('users', user._id, { ...fresh, limits: { ...fresh.limits, [kind]: { window, count } } })
}
module.exports = { rateLimit }
