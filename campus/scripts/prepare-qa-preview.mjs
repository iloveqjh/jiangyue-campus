import { randomBytes } from 'node:crypto'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

// Preparation only: no .env writes, compile, upload, SDK calls or deployment.
// The operator must first identify a client-facing isolated BUSINESS API.
// A management scenario probe is deliberately incompatible with this preview.
export function prepareQaPreview(environment, functionName, cacheScope = randomBytes(16).toString('hex')) {
  if (!/^[\w-]{6,128}$/.test(environment || '') || !/^communityQaAb[A-Za-z0-9]{6,40}$/.test(functionName || '')
    || !/^[\w-]{16,96}$/.test(cacheScope || '')) {
    throw new Error('QA_PREVIEW_SETTINGS_INVALID')
  }
  return {
    status: 'pending-business-api-confirmation',
    readyForClient: false,
    warning: 'Preparation only. Do not point this preview at a management scenario probe. Confirm isolated client BUSINESS API, real WeChat identity restrictions and matching backend before compiling. No upload or release is performed.',
    proposedBuildEnvironment: {
      VITE_COMMUNITY_BACKEND: 'cloud',
      VITE_CLOUDBASE_ENV_ID: environment,
      VITE_COMMUNITY_QA_MODE: '1',
      VITE_COMMUNITY_QA_FUNCTION_NAME: functionName,
      VITE_COMMUNITY_QA_CACHE_SCOPE: cacheScope,
    },
    repositoryCacheIdentity: `${environment}::qa:${functionName}:${cacheScope}`,
    prerequisites: ['isolated-client-business-api-confirmed', 'test-identities-and-expiry-confirmed', 'C-and-D-disabled', 'separate-local-preview-output', 'never-use-for-production-upload'],
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [environment, functionName, ...extra] = process.argv.slice(2)
    if (extra.length)
      throw new Error('QA_PREVIEW_SETTINGS_INVALID')
    console.log(JSON.stringify(prepareQaPreview(environment, functionName), null, 2))
  }
  catch {
    console.error('QA preview plan unavailable. Provide an explicit environment and isolated business API name; no input values printed.')
    process.exitCode = 1
  }
}
