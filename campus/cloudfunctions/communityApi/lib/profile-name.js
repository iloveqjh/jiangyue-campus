const defaultNickname = '资料待完善'

function isSystemNickname(publicUserId, displayName) {
  if (displayName === defaultNickname)
    return true
  if (!/^user_[a-f\d]{32}$/.test(publicUserId))
    return false
  const suffix = publicUserId.slice(-6)
  const decimal = String(Number.parseInt(suffix, 16) % 10000).padStart(4, '0')
  return displayName === `江粤同学${suffix}` || displayName === `江粤同学 ${decimal}`
}

function usesDefaultNickname(user) {
  return user.usesDefaultNickname === true
    || (user.usesDefaultNickname === undefined && isSystemNickname(user.publicUserId, user.displayName))
}

module.exports = { defaultNickname, isSystemNickname, usesDefaultNickname }
