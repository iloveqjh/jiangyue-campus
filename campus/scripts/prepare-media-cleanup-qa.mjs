import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { verifyCloudFunctionPackage } from './cloud-function-package.mjs'
import { preparePrivateQaDirectory } from './prepare-same-env-ab.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const handlerPath = 'tools/media-cleanup-qa/handler.cjs'
const sha = value => createHash('sha256').update(value).digest('hex')

function committedHandler(repository, sourceCommit) {
  const git = args => execFileSync('git', ['--no-replace-objects', '-C', repository, ...args], { maxBuffer: 128 * 1024, stdio: ['pipe', 'pipe', 'pipe'] })
  const entry = git(['ls-tree', '-z', sourceCommit, '--', handlerPath]).toString('utf8')
  if (!/^100(?:644|755) blob [a-f\d]{40}\ttools\/media-cleanup-qa\/handler\.cjs\0$/.test(entry))
    throw new Error('QA_HANDLER_MUST_BE_COMMITTED_FILE')
  return git(['show', `${sourceCommit}:${handlerPath}`])
}

function inventory(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name)
    const info = lstatSync(file)
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile()))
      throw new Error('QA_PACKAGE_LINK_REFUSED')
    const relative = prefix + entry.name
    return info.isDirectory() ? inventory(file, `${relative}/`) : [{ path: relative, sha256: sha(readFileSync(file)) }]
  }).sort((a, b) => a.path.localeCompare(b.path))
}

// Offline only: no SDK import, credentials lookup, npm install or cloud calls.
export function prepareMediaCleanupQa(environment, candidate, { sourceCommit, manifestPath, manifestSha256, repository = root, clock = Date.now } = {}) {
  if (!/^[\w-]{6,128}$/.test(environment || '') || !candidate || !/^[a-f\d]{40}$/i.test(sourceCommit || '') || !manifestPath || !/^[a-f\d]{64}$/i.test(manifestSha256 || ''))
    throw new Error('QA_REQUIRES_TARGET_AND_TRUSTED_PACKAGE')
  const verified = verifyCloudFunctionPackage(candidate, { sourceCommit, manifestPath, manifestSha256, repository })
  if (!verified.ok || !verified.dependencyContentVerified)
    throw new Error('QA_REQUIRES_FULLY_VERIFIED_PACKAGE')
  const handler = committedHandler(repository, verified.sourceCommit)
  const issuedAt = clock()
  if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0 || !Number.isSafeInteger(issuedAt + 30 * 60_000))
    throw new Error('QA_CLOCK_INVALID')
  const scope = randomBytes(6).toString('hex')
  const authorization = randomBytes(32).toString('hex')
  const config = { environment, functionName: `communityMediaCleanupQa${scope}`, prefix: `qa_media_${scope}_`, sourceCommit: verified.sourceCommit, issuedAt, expiresAt: issuedAt + 30 * 60_000 }
  config.tokenHash = sha(JSON.stringify([config.environment, config.functionName, config.prefix, config.sourceCommit, config.issuedAt, config.expiresAt, authorization]))
  const run = mkdtempSync(path.join(preparePrivateQaDirectory(repository), 'media-cleanup-qa-'))
  const directory = path.join(run, config.functionName)
  mkdirSync(directory)
  for (const entry of ['lib', 'vendor', 'node_modules', 'package.json', 'package-lock.json'])
    cpSync(path.join(candidate, entry), path.join(directory, entry), { recursive: true, dereference: false, errorOnExist: true, force: false })
  writeFileSync(path.join(directory, 'cleanup-handler.cjs'), handler, { flag: 'wx' })
  const entry = `const cloud = require('wx-server-sdk')\nconst { createCleanupQaHandler } = require('./cleanup-handler.cjs')\nconst { createDatabase } = require('./lib/db')\nconst { createMediaStore } = require('./lib/media/store')\nconst { createMediaCleanup } = require('./lib/media/cleanup')\nconst { createScheduledRun } = require('./lib/platform/scheduled')\nconst { createInternalWorker } = require('./lib/platform/worker')\nconst { hash } = require('./lib/validation')\nconst config = ${JSON.stringify(config)}\ncloud.init({ env: config.environment })\nexports.main = createCleanupQaHandler({ rawDb: cloud.database({env:config.environment}), createDatabase, createMediaStore, createMediaCleanup, createScheduledRun, createInternalWorker, hash, getWXContext: () => cloud.getWXContext(), config })\n`
  writeFileSync(path.join(directory, 'index.js'), entry, { flag: 'wx' })
  writeFileSync(path.join(directory, 'config.json'), '{"permissions":{"openapi":[]}}\n', { flag: 'wx' })
  const files = inventory(directory)
  if (files.some(row => /(?:^|\/)(?:\.env[^/]*|[^/]*\.log|operator-secret\.json)$/.test(row.path)))
    throw new Error('QA_PACKAGE_PRIVATE_FILE_REFUSED')
  const manifestBytes = `${JSON.stringify(files, null, 2)}\n`
  writeFileSync(path.join(run, 'package-manifest.json'), manifestBytes, { flag: 'wx' })
  writeFileSync(path.join(run, 'operator-secret.json'), `${JSON.stringify({ authorization })}\n`, { flag: 'wx', mode: 0o600 })
  const plan = { ...config, referenceManifestSha256: verified.referenceManifestSha256, handlerSha256: sha(handler), generatedManifestSha256: sha(manifestBytes), generatedManifestGrantsApproval: false, function: { runtime: 'Nodejs20.19', handler: 'index.main', type: 'Event', timeout: 30, memorySize: 256, clientInvoke: false, triggers: [], publicGateway: false }, resources: ['media_assets', 'posts', 'requests'].map(logical => ({ logical, physical: config.prefix + logical, clientRule: { read: false, write: false }, indexes: logical === 'media_assets' ? [{ name: 'environment_inventory', keys: [['environment', '1'], ['_id', '1']] }] : [] })), scenarios: ['health', 'seed', 'next', 'cleanup'], synthetic: true, cleanupMode: 'dry-run', storageIo: false, subscriptionSent: false, requiredServerEnvironmentVariables: [], scheduledTriggerVerified: false, approval: 'not-approved', deletionApproved: false, deployed: false }
  const planPath = path.join(run, 'plan.json')
  writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, { flag: 'wx' })
  return { run, directory, planPath, functionName: config.functionName, prefix: config.prefix, expiresAt: config.expiresAt, packageFiles: files.length, containsRawToken: false, approval: 'not-approved', deployed: false }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [environment, candidate, sourceCommit, manifestPath, manifestSha256, ...extra] = process.argv.slice(2)
    if (extra.length)
      throw new Error('QA_INPUT_INVALID')
    console.log(JSON.stringify(prepareMediaCleanupQa(environment, candidate, { sourceCommit, manifestPath, manifestSha256 }), null, 2))
  }
  catch {
    console.error('QA_PREPARATION_FAILED: provide the explicit environment and trusted source/manifest reference; private values were not printed.')
    process.exitCode = 1
  }
}
