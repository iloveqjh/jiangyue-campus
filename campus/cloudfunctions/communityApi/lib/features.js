const process = require('node:process')
const { PG_MEDIA_TRIAL_ENV } = require('./media/pg-storage')
const { readShopConfig } = require('./shops')
const { createSubscriptionIntegration, privacyStages, readSubscriptionConfig } = require('./subscriptions/integration')

const mediaActions = [
  'getMediaCapabilities',
  'reserveMediaUpload',
  'finishMediaUpload',
  'getMediaStatus',
  'cancelMediaUpload',
  'resolveMediaAccess',
  'uploadMediaChunk',
  'inspectMediaUpload',
  'readMediaChunk',
  'readMediaFirstChunk',
  'verifyMediaFile',
]
const subscriptionActions = [
  'prepareSubscription',
  'recordSubscription',
  'revokeSubscription',
  'getSubscriptionStatus',
]

function jsonObject(raw) {
  try {
    if (typeof raw !== 'string' || raw.length > 16_384)
      return {}
    const value = JSON.parse(raw)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  }
  catch { return {} }
}

function positiveNumber(raw) {
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

// Configuration never grants a caller identity or manufactures template/review
// eligibility. Review and internal triggers require trusted server adapters.
function isPgTrialRuntime(env) {
  return (env.TCB_ENV || env.SCF_NAMESPACE) === PG_MEDIA_TRIAL_ENV
}

function isPgMediaTrial(env) {
  return env.COMMUNITY_MEDIA_STORAGE_MODE === 'pg-trial'
    && env.COMMUNITY_MEDIA_ENV_ID === PG_MEDIA_TRIAL_ENV
    && isPgTrialRuntime(env)
}

function createMediaFeatures({ db, cloud, env = process.env, review, verifyTrigger, stopRequested }) {
  const mediaCapabilities = jsonObject(env.COMMUNITY_MEDIA_CAPABILITIES_JSON)
  const mediaPolicy = jsonObject(env.COMMUNITY_MEDIA_POLICY_JSON)
  const environment = env.COMMUNITY_MEDIA_ENV_ID || ''
  const pgTrial = isPgMediaTrial(env)
  if (env.COMMUNITY_MEDIA_STORAGE_MODE === 'pg-trial' && !pgTrial)
    throw new Error('PG_MEDIA_TRIAL_ENV_MISMATCH')

  const { createCosStorage } = require('./media/cos-storage')
  const { createImsClient, MAX_IMS_IMAGE_BYTES } = require('./media/ims-client')
  const { createImsRelayClient, readImsRelaySettings } = require('./media/ims-relay')
  const { createImsReview } = require('./media/ims-review')
  const { createPgStorage } = require('./media/pg-storage')
  const { createMediaRuntime } = require('./media/runtime')
  const { createWechatMediaReview, MAX_WECHAT_IMAGE_BYTES } = require('./media/wechat-review')
  const fileIDPrefix = env.COMMUNITY_MEDIA_FILE_ID_PREFIX
  const verified = mediaCapabilities.versionedStorageVerified === true
  let mediaStorage
  if (pgTrial) {
    const { createPgRoleToken } = require('./media/pg-role-token')
    mediaStorage = createPgStorage({
      environment,
      bucket: env.COMMUNITY_MEDIA_PG_BUCKET,
      fileIDPrefix,
      verified,
      getAccessToken: createPgRoleToken({ environment, env }),
    })
  }
  else {
    mediaStorage = createCosStorage({
      environment,
      bucket: env.COMMUNITY_MEDIA_COS_BUCKET,
      region: env.COMMUNITY_MEDIA_COS_REGION,
      fileIDPrefix,
      verified,
    })
  }
  const provider = env.COMMUNITY_MEDIA_REVIEW_PROVIDER || 'wechat'
  const cloudMediaClient = pgTrial && env.COMMUNITY_MEDIA_WECHAT_CLIENT === 'cloud'
    ? require('./media/wechat-cloud-client').createWechatCloudMediaClient({ cloud })
    : undefined
  const wechatReview = provider === 'wechat'
    ? createWechatMediaReview({
        db,
        policy: mediaPolicy,
        cloud,
        storage: mediaStorage,
        environment: env.COMMUNITY_MEDIA_ENV_ID || '',
        appId: env.COMMUNITY_WECHAT_APP_ID,
        appSecret: env.COMMUNITY_WECHAT_APP_SECRET,
        token: env.COMMUNITY_WECHAT_PUSH_TOKEN,
        encodingAESKey: env.COMMUNITY_WECHAT_PUSH_AES_KEY,
        fileIDPrefix: env.COMMUNITY_MEDIA_FILE_ID_PREFIX,
        urlHost: env.COMMUNITY_MEDIA_REVIEW_URL_HOST,
        ttlSeconds: positiveNumber(env.COMMUNITY_MEDIA_REVIEW_URL_SECONDS) || 600,
        transportVerified: mediaCapabilities.reviewTransportVerified === true,
        client: cloudMediaClient,
      })
    : undefined
  const relay = provider === 'ims' ? readImsRelaySettings(env) : undefined
  const imsReview = provider === 'ims'
    ? createImsReview({
        db,
        policy: mediaPolicy,
        storage: mediaStorage,
        client: relay
          ? createImsRelayClient({ cloud, ...relay })
          : createImsClient({ region: env.COMMUNITY_MEDIA_IMS_REGION, bizType: env.COMMUNITY_MEDIA_IMS_BIZ_TYPE }),
        environment: env.COMMUNITY_MEDIA_ENV_ID || '',
        fileIDPrefix: env.COMMUNITY_MEDIA_FILE_ID_PREFIX,
        transportVerified: mediaCapabilities.imsTransportVerified === true,
        useSignedUrl: relay !== undefined,
      })
    : undefined
  const mediaReview = review || wechatReview || imsReview
  const reviewLimit = provider === 'ims' ? MAX_IMS_IMAGE_BYTES : MAX_WECHAT_IMAGE_BYTES
  const media = createMediaRuntime({
    db,
    cloud,
    storage: mediaStorage,
    environment: env.COMMUNITY_MEDIA_ENV_ID || '',
    policy: mediaPolicy,
    capabilities: { ...mediaCapabilities, upload: mediaCapabilities.upload === true && mediaStorage.configured && mediaCapabilities.lifecycleVerified === true
      && Number.isSafeInteger(mediaPolicy.maxBytes) && mediaPolicy.maxBytes <= reviewLimit },
    fileIDPrefix: env.COMMUNITY_MEDIA_FILE_ID_PREFIX,
    accessKey: env.COMMUNITY_MEDIA_ACCESS_KEY,
    review: review || (mediaReview?.configured ? mediaReview : undefined),
    verifyTrigger,
    stopRequested,
    maxFunctionMs: positiveNumber(env.COMMUNITY_MEDIA_FUNCTION_MS),
    lateWriteGraceMs: positiveNumber(env.COMMUNITY_MEDIA_LATE_WRITE_GRACE_MS),
  })
  return { media, mediaReview }
}

function createSubscriptions({ db, cloud, env = process.env }) {
  const { createWechatSubscriptionSender } = require('./subscriptions/wechat-client')
  const { createDueQuery } = require('./subscriptions/worker')
  const config = readSubscriptionConfig(env)
  const sender = createWechatSubscriptionSender({ appId: config.appId, appSecret: env.COMMUNITY_WECHAT_APP_SECRET, miniprogramState: env.COMMUNITY_SUBSCRIPTION_MINIPROGRAM_STATE || 'trial' })
  return createSubscriptionIntegration(db, {
    ...config,
    enabled: config.enabled && sender.configured,
    dispatchEnabled: config.dispatchEnabled && sender.configured,
    send: sender.configured ? sender.send : undefined,
    listDue: cloud?.database ? createDueQuery(cloud.database()) : undefined,
  })
}

function createAssistantFeatures(env) {
  const { readApprovedSources } = require('./campus-agent')
  const { createDeepSeekCompletion, createDeepSeekSelector } = require('./campus-assistant')
  return {
    assistantSelector: createDeepSeekSelector(env),
    assistantApprovedSources: readApprovedSources(jsonObject(env.CAMPUS_ASSISTANT_AGENT_SOURCES)),
    assistantAgentCompletion: env.CAMPUS_ASSISTANT_AGENT_ENABLED === '1' ? createDeepSeekCompletion(env) : undefined,
    campusNoticeModelEnabled: env.CAMPUS_NOTICE_MODEL_ENABLED === '1',
  }
}

function materialDraftCompletion(env) {
  return env.CAMPUS_MATERIAL_DRAFT_AI_ENABLED === '1'
    ? require('./material-draft-ai').createMaterialDraftCompletion(env)
    : undefined
}

function materialProposalDraftCompletion(env) {
  return env.MATERIAL_PROPOSALS_ENABLED === '1' && env.MATERIAL_PROPOSAL_AI_ENABLED === '1'
    ? require('./material-proposal-ai').createMaterialProposalDraftCompletion(env)
    : undefined
}

function createFeatures(options) {
  const env = options.env ?? process.env
  return {
    ...createMediaFeatures(options),
    subscriptions: createSubscriptions(options),
    ...createAssistantFeatures(env),
    profileSetupRequired: env.COMMUNITY_PROFILE_SETUP_REQUIRED === '1',
    materialDraftCompletion: materialDraftCompletion(env),
    materialDiscussionsEnabled: env.MATERIAL_DISCUSSIONS_ENABLED === '1',
    materialProposalsEnabled: env.MATERIAL_PROPOSALS_ENABLED === '1',
    materialProposalAIEnabled: env.MATERIAL_PROPOSAL_AI_ENABLED === '1',
    materialProposalDraftCompletion: materialProposalDraftCompletion(env),
  }
}

function deferredActions(names, resolve) {
  return Object.fromEntries(names.map(name => [name, (input, user) => resolve().actions[name](input, user)]))
}

// Keep the existing action names and privacy stages visible before starting a
// provider. An unavailable provider must never look like missing user data.
function createRequestFeatures({ db, cloud, env = process.env, moderation }) {
  let media
  let subscriptions
  let assistant
  const resolveMedia = () => media ??= createMediaFeatures({ db, cloud, env }).media
  const resolveSubscriptions = () => subscriptions ??= createSubscriptions({ db, env })
  const resolveAssistant = () => assistant ??= createAssistantFeatures(env)

  return {
    moderation,
    shops: readShopConfig(env),
    profileSetupRequired: env.COMMUNITY_PROFILE_SETUP_REQUIRED === '1',
    campusNoticeModelEnabled: env.CAMPUS_NOTICE_MODEL_ENABLED === '1',
    materialDiscussionsEnabled: env.MATERIAL_DISCUSSIONS_ENABLED === '1',
    materialProposalsEnabled: env.MATERIAL_PROPOSALS_ENABLED === '1',
    materialProposalAIEnabled: env.MATERIAL_PROPOSAL_AI_ENABLED === '1',
    media: {
      actions: deferredActions(mediaActions, resolveMedia),
      get store() { return resolveMedia().store },
      get environment() { return resolveMedia().environment },
      get policy() { return resolveMedia().policy },
      get reviewProvider() { return resolveMedia().reviewProvider },
      get capabilities() { return resolveMedia().capabilities },
      get objects() { return resolveMedia().objects },
      eraseRow: (tx, collection, row, user, now) => resolveMedia().eraseRow(tx, collection, row, user, now),
    },
    subscriptions: {
      actions: deferredActions(subscriptionActions, resolveSubscriptions),
      privacyStages,
      isEnabled: () => resolveSubscriptions().isEnabled(),
      isCommentEnabled: () => resolveSubscriptions().isCommentEnabled(),
      enqueueNotification: (tx, notice, metadata) => resolveSubscriptions().enqueueNotification(tx, notice, metadata),
      eraseRow: (tx, collection, row, user) => resolveSubscriptions().eraseRow(tx, collection, row, user),
    },
    get assistantSelector() { return resolveAssistant().assistantSelector },
    get assistantApprovedSources() { return resolveAssistant().assistantApprovedSources },
    get assistantAgentCompletion() { return resolveAssistant().assistantAgentCompletion },
    get materialDraftCompletion() { return materialDraftCompletion(env) },
    get materialProposalDraftCompletion() { return materialProposalDraftCompletion(env) },
  }
}

module.exports = { createFeatures, createMediaFeatures, createRequestFeatures, createSubscriptions, isPgMediaTrial, isPgTrialRuntime, jsonObject }
