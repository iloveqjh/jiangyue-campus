import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { verifyCloudFunctionPackage } from './cloud-function-package.mjs'
import { preparePrivateQaDirectory } from './prepare-same-env-ab.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const handlerPath = 'tools/platform-readiness/handler.cjs'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

function committedHandler(repository, sourceCommit) {
  const git = args => execFileSync('git', ['--no-replace-objects', '-C', repository, ...args], { maxBuffer: 128 * 1024, stdio: ['pipe', 'pipe', 'pipe'] })
  const entry = git(['ls-tree', '-z', sourceCommit, '--', handlerPath]).toString('utf8')
  if (!/^100(?:644|755) blob [a-f\d]{40}\ttools\/platform-readiness\/handler\.cjs\0$/.test(entry))
    throw new Error('READINESS_HANDLER_MUST_BE_COMMITTED_FILE')
  return git(['show', `${sourceCommit}:${handlerPath}`])
}

function inventory(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name)
    const info = lstatSync(file)
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile()))
      throw new Error('READINESS_PACKAGE_LINK_REFUSED')
    const relative = prefix + entry.name
    return info.isDirectory() ? inventory(file, `${relative}/`) : [{ path: relative, sha256: sha(readFileSync(file)) }]
  }).sort((a, b) => a.path.localeCompare(b.path))
}

// Offline preparation only. Candidate files are verified as bytes and copied;
// neither this script nor verification imports/executes their JavaScript.
export function preparePlatformReadiness(environment, appId, candidate, { sourceCommit, manifestPath, manifestSha256, repository = root, clock = Date.now } = {}) {
  if (!/^[\w-]{6,128}$/.test(environment || '') || !/^wx[\da-f]{16}$/i.test(appId || '')
    || !candidate || !/^[a-f\d]{40}$/i.test(sourceCommit || '') || !manifestPath || !/^[a-f\d]{64}$/i.test(manifestSha256 || '')) {
    throw new Error('READINESS_REQUIRES_TARGET_AND_TRUSTED_PACKAGE')
  }
  const verified = verifyCloudFunctionPackage(candidate, { sourceCommit, manifestPath, manifestSha256, repository })
  if (!verified.ok || !verified.dependencyContentVerified)
    throw new Error('READINESS_REQUIRES_FULLY_VERIFIED_PACKAGE')
  const handler = committedHandler(repository, verified.sourceCommit)
  const issuedAt = clock()
  if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0 || !Number.isSafeInteger(issuedAt + 30 * 60_000))
    throw new Error('READINESS_CLOCK_INVALID')
  const scope = randomBytes(6).toString('hex')
  const authorization = randomBytes(32).toString('hex')
  const config = { environment, appId, scope, functionName: `communityPlatformReady${scope}`, issuedAt, expiresAt: issuedAt + 30 * 60_000 }
  config.tokenHash = sha(JSON.stringify([config.environment, config.functionName, config.appId, config.scope, config.issuedAt, config.expiresAt, authorization]))
  const run = mkdtempSync(path.join(preparePrivateQaDirectory(repository), 'platform-readiness-'))
  const directory = path.join(run, config.functionName)
  mkdirSync(directory)
  for (const entry of ['lib', 'vendor', 'node_modules', 'package.json', 'package-lock.json'])
    cpSync(path.join(candidate, entry), path.join(directory, entry), { recursive: true, dereference: false, errorOnExist: true, force: false })
  writeFileSync(path.join(directory, 'readiness-handler.cjs'), handler, { flag: 'wx' })
  const entry = `const cloud = require('wx-server-sdk')\nconst { createPlatformReadinessHandler } = require('./readiness-handler.cjs')\nconst { createWechatRawClient } = require('./lib/subscriptions/wechat-client')\nconst { createWechatModeration } = require('./lib/moderation')\nconst config = ${JSON.stringify(config)}\ncloud.init({ env: config.environment })\nexports.main = createPlatformReadinessHandler({ cloud, config, appSecret: process.env.COMMUNITY_WECHAT_APP_SECRET, createClient: createWechatRawClient, createModeration: createWechatModeration })\n`
  writeFileSync(path.join(directory, 'index.js'), entry, { flag: 'wx' })
  writeFileSync(path.join(directory, 'config.json'), '{"permissions":{"openapi":[]}}\n', { flag: 'wx' })
  const files = inventory(directory)
  if (files.some(row => /(?:^|\/)(?:\.env[^/]*|[^/]*\.log|operator-secret\.json)$/.test(row.path)))
    throw new Error('READINESS_PACKAGE_PRIVATE_FILE_REFUSED')
  const manifestBytes = `${JSON.stringify(files, null, 2)}\n`
  writeFileSync(path.join(run, 'package-manifest.json'), manifestBytes, { flag: 'wx' })
  writeFileSync(path.join(run, 'operator-secret.json'), `${JSON.stringify({ authorization })}\n`, { flag: 'wx', mode: 0o600 })
  const plan = {
    environment,
    appId,
    functionName: config.functionName,
    issuedAt,
    expiresAt: config.expiresAt,
    sourceCommit: verified.sourceCommit,
    referenceManifestSha256: verified.referenceManifestSha256,
    handlerSha256: sha(handler),
    generatedManifestSha256: sha(manifestBytes),
    generatedManifestGrantsApproval: false,
    requiredServerEnvironmentVariables: ['COMMUNITY_WECHAT_APP_SECRET'],
    function: { runtime: 'Nodejs20.19', handler: 'index.main', type: 'Event', timeout: 15, memorySize: 256, clientInvoke: false, triggers: [], publicGateway: false },
    invocation: 'native-target-mini-program-context-and-ticket; client-invocation-rule-needs-separate-approval',
    scenarios: ['subscriptionCategories', 'selectedTemplates', 'textModeration'],
    databaseAccess: false,
    subscriptionSent: false,
    noAutomaticRetries: 'metadata GET',
    eligibility: 'not-assessed',
    approval: 'not-approved',
    deployed: false,
  }
  const planPath = path.join(run, 'plan.json')
  writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, { flag: 'wx' })
  return { run, directory, planPath, functionName: config.functionName, expiresAt: config.expiresAt, packageFiles: files.length, containsRawToken: false, approval: 'not-approved', deployed: false }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [environment, appId, candidate, sourceCommit, manifestPath, manifestSha256, ...extra] = process.argv.slice(2)
    if (extra.length)
      throw new Error('READINESS_INPUT_INVALID')
    console.log(JSON.stringify(preparePlatformReadiness(environment, appId, candidate, { sourceCommit, manifestPath, manifestSha256 }), null, 2))
  }
  catch {
    console.error('READINESS_PREPARATION_FAILED: provide the explicit target and independently trusted package reference; no private values were printed.')
    process.exitCode = 1
  }
}
