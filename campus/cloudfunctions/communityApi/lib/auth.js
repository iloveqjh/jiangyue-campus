const { randomUUID } = require('node:crypto')
const { defaultNickname } = require('./profile-name')
const { ApiError, fail, hash } = require('./validation')

function owner(user, content) {
  if (content.authorUserId !== user.publicUserId && user.role !== 'admin')
    fail('FORBIDDEN', '无权修改他人的内容。')
}
function admin(user) {
  if (user.role !== 'admin')
    fail('FORBIDDEN', '需要管理员权限。')
}
function active(content) {
  if (!content || content.status !== 'active')
    fail('NOT_FOUND', '原内容已不存在或不可见。')
  return content
}
function userKey(openid) {
  if (typeof openid !== 'string' || !openid || openid.length > 128)
    fail('UNAUTHORIZED', '无法确认微信身份。')
  return `u_${hash(openid)}`
}
function usable(user) {
  if (!user)
    fail('ACCOUNT_REQUIRED', '请先确认开通校园社区。')
  if (user.deletion)
    fail('ACCOUNT_DELETING', '云端数据正在删除，请继续完成删除。')
  return user
}
async function currentUser(db, openid) {
  return usable(await db.get('users', userKey(openid)))
}
async function activateUser(db, openid, now) {
  const key = userKey(openid)
  const publicUserId = `user_${randomUUID().replace(/-/g, '')}`
  return db.transaction(async (tx) => {
    const existing = await tx.get('users', key)
    if (existing)
      return usable(existing)
    const user = { _id: key, openid, publicUserId, displayName: defaultNickname, usesDefaultNickname: true, major: '', className: '', profileSource: 'self_reported', role: 'user', createdAt: now, updatedAt: now }
    await tx.set('users', key, user)
    return user
  })
}
async function freshUser(reader, user) {
  const fresh = await reader.get('users', user._id)
  if (!fresh || fresh.openid !== user.openid || fresh.publicUserId !== user.publicUserId)
    fail('UNAUTHORIZED', '微信身份已变化，请重新进入。')
  return usable(fresh)
}
async function writeUser(tx, user) {
  const fresh = await freshUser(tx, user)
  // CloudBase uses snapshot isolation. A role read alone is not a write lock:
  // make this permission document part of the conflict/write set so a role
  // revocation cannot commit separately from a stale privileged mutation.
  await tx.set('users', fresh._id, fresh)
  return fresh
}
// Resolve public identities only on the server; the document key never enters DTOs.
async function findUserAccount(db, publicUserId) {
  const rows = await db.list('users', { publicUserId }, { limit: 2 })
  if (rows.length !== 1 || rows[0].deletion)
    fail('NOT_FOUND', '对方的校园账号已停用。')
  return rows[0]
}
async function readableAccount(db, publicUserId) {
  if (typeof publicUserId !== 'string' || !publicUserId)
    return false
  try {
    await findUserAccount(db, publicUserId)
    return true
  }
  catch (error) {
    if (error instanceof ApiError && error.code === 'NOT_FOUND')
      return false
    throw error
  }
}
function accountVisibility(db, includeProfiles = false) {
  // A full 20-item page also fetches a continuation row. Fit that row
  // into the same query and keep the duplicate-detection limit below 50.
  const batchSize = 24
  const checked = new Map()
  function account(publicUserId) {
    if (!checked.has(publicUserId)) {
      checked.set(publicUserId, Promise.resolve().then(async () => {
        if (typeof publicUserId !== 'string' || !publicUserId)
          return
        try {
          return await findUserAccount(db, publicUserId)
        }
        catch (error) {
          if (!(error instanceof ApiError) || error.code !== 'NOT_FOUND')
            throw error
        }
      }))
    }
    return checked.get(publicUserId)
  }
  async function readable(publicUserId) {
    return !!await account(publicUserId)
  }
  readable.account = account
  readable.preload = async (publicIds) => {
    const ids = [...new Set(publicIds.filter(id => typeof id === 'string' && id && !checked.has(id)))]
    for (let start = 0; start < ids.length; start += batchSize) {
      const group = ids.slice(start, start + batchSize)
      const limit = group.length * 2 + 1
      const accounts = await db.accountsByPublicIds(group, limit, includeProfiles)
      // This index is not unique. A full response may conceal another matching
      // document, so use the existing limit-two check for each ambiguous group.
      if (accounts.length >= limit) {
        await Promise.all(group.map(readable))
        continue
      }
      const eligible = new Map()
      for (const row of accounts)
        eligible.set(row.publicUserId, !eligible.has(row.publicUserId) && !row.deletion ? row : undefined)
      for (const id of group)
        checked.set(id, eligible.get(id))
    }
  }
  return readable
}
async function writeRecipientAccount(tx, recipient) {
  const current = await tx.get('users', recipient._id)
  if (!current || current.deletion || current.publicUserId !== recipient.publicUserId)
    fail('NOT_FOUND', '对方的校园账号已停用。')
  // Fence deletion-start and final account removal against late copies/notices.
  await tx.set('users', current._id, current)
  return current
}
module.exports = { owner, admin, active, currentUser, freshUser, writeUser, userKey, activateUser, findUserAccount, readableAccount, accountVisibility, writeRecipientAccount }
