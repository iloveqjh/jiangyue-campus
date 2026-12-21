const process = require('node:process')
const { createImsClient } = require('./lib/media/ims-client')
const { createImsRelayHandler } = require('./lib/media/ims-relay')

// Event function for server-to-server calls only. The deployment must deny
// client invocation and have no public gateway or trigger.
exports.main = createImsRelayHandler({
  client: createImsClient({
    region: process.env.COMMUNITY_MEDIA_IMS_REGION,
    bizType: process.env.COMMUNITY_MEDIA_IMS_BIZ_TYPE,
  }),
  functionName: process.env.COMMUNITY_MEDIA_IMS_RELAY_FUNCTION,
  secret: process.env.COMMUNITY_MEDIA_IMS_RELAY_SECRET,
  environment: process.env.COMMUNITY_MEDIA_ENV_ID,
  urlHost: process.env.COMMUNITY_MEDIA_REVIEW_URL_HOST,
})
