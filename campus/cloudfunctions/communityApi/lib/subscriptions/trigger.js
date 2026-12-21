const { fail } = require('../validation')

// The deployment adapter supplies an authenticated trigger verifier. A client
// controlled event.Type/TriggerName is not proof of an internal invocation.
function createSubscriptionWorkerHandler({ integration, verifyTrigger, getWXContext = () => ({}) }) {
  return async (event, context) => {
    if (getWXContext()?.OPENID || typeof verifyTrigger !== 'function' || await verifyTrigger(event, context) !== true)
      fail('FORBIDDEN', '内部任务不可从客户端调用。')
    return integration.drain({ limit: 3 })
  }
}

module.exports = { createSubscriptionWorkerHandler }
