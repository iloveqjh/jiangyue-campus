const process = require('node:process')
const cloud = require('wx-server-sdk')
const { createApi } = require('./lib/api')
const { createDatabase } = require('./lib/db')
const { createRequestFeatures, isPgTrialRuntime } = require('./lib/features')
const { createWechatModeration } = require('./lib/moderation')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = createDatabase(cloud.database(), { pgDocument: isPgTrialRuntime(process.env) })
let api

exports.main = async (event) => {
  api ??= createApi(db, createRequestFeatures({ db, cloud, moderation: createWechatModeration(cloud) }))
  const { OPENID, APPID } = cloud.getWXContext()
  return api(event, OPENID, APPID)
}
