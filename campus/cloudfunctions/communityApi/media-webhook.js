const process = require('node:process')
const cloud = require('wx-server-sdk')
const { createDatabase } = require('./lib/db')
const { createFeatures, isPgMediaTrial } = require('./lib/features')
const { createMediaWebhook } = require('./lib/platform/webhook')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = createDatabase(cloud.database(), { pgDocument: isPgMediaTrial(process.env) })
// In-flight WeChat reviews still need their original callback after the API switches providers.
const { media, mediaReview } = createFeatures({ db, cloud, env: { ...process.env, COMMUNITY_MEDIA_REVIEW_PROVIDER: 'wechat' } })

// Separate Event function with HTTP access; JSON + encrypted safe mode only.
// No cloud identity/event headers are reflected in the response or logs.
exports.main = createMediaWebhook({ review: mediaReview, service: media.service })
