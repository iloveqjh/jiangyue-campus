import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import qaNamespace from '../tools/same-env-ab/namespace.cjs'
import { verifyCloudFunctionPackage } from './cloud-function-package.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const { tables } = qaNamespace

export function preparePrivateQaDirectory(projectRoot) {
  const parent = path.join(projectRoot, 'output/same-env-ab.local')
  const physicalRoot = realpathSync(projectRoot)
  // Git refuses paths beyond a Unix symlink before consulting ignore rules.
  // Inspect existing ancestors first so both platforms reject the actual link;
  // do not create directories until the ignore/tracked checks have passed.
  let existing = projectRoot
  for (const part of path.relative(projectRoot, parent).split(path.sep)) {
    existing = path.join(existing, part)
    const entry = lstatSync(existing, { throwIfNoEntry: false })
    if (entry && (entry.isSymbolicLink() || !entry.isDirectory()))
      throw new Error('QA_PRIVATE_DIRECTORY_LINK_REFUSED')
    if (entry && path.relative(path.join(physicalRoot, path.relative(projectRoot, existing)), realpathSync(existing)) !== '')
      throw new Error('QA_PRIVATE_DIRECTORY_ESCAPED')
  }
  const ignored = spawnSync('git', ['-C', projectRoot, 'check-ignore', '--no-index', '--quiet', '--', 'output/same-env-ab.local/operator-secret.json'], { stdio: 'pipe' })
  const tracked = spawnSync('git', ['-C', projectRoot, 'ls-files', '--error-unmatch', '--', 'output/same-env-ab.local'], { stdio: 'pipe' })
  if (ignored.status !== 0 || tracked.status !== 1)
    throw new Error('QA_PRIVATE_DIRECTORY_NOT_IGNORED')
  let current = projectRoot
  for (const part of path.relative(projectRoot, parent).split(path.sep)) {
    current = path.join(current, part)
    const entry = lstatSync(current, { throwIfNoEntry: false })
    if (entry && (entry.isSymbolicLink() || !entry.isDirectory()))
      throw new Error('QA_PRIVATE_DIRECTORY_LINK_REFUSED')
    if (!entry)
      mkdirSync(current)
    if (path.relative(path.join(physicalRoot, path.relative(projectRoot, current)), realpathSync(current)) !== '')
      throw new Error('QA_PRIVATE_DIRECTORY_ESCAPED')
  }
  return parent
}

function files(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix + entry.name
    const absolute = path.join(directory, entry.name)
    if (lstatSync(absolute).isSymbolicLink())
      throw new Error('QA_PACKAGE_LINK_REFUSED')
    return entry.isDirectory() ? files(absolute, `${relative}/`) : [relative]
  })
}

// Preparation only: fresh ignored output; never contacts a cloud API or enables
// a production route. The raw token is a local operator secret outside the zip.
export function prepareSameEnvAb(environment, candidate, { sourceCommit, manifestPath, manifestSha256 } = {}) {
  if (!/^[\w-]{6,128}$/.test(environment || '') || !candidate)
    throw new Error('QA_PACKAGE_INPUT_INVALID')
  if (!/^[a-f\d]{40}$/i.test(sourceCommit || '') || !manifestPath || !/^[a-f\d]{64}$/i.test(manifestSha256 || ''))
    throw new Error('QA_REQUIRES_TRUSTED_PACKAGE_REFERENCE')
  const verified = verifyCloudFunctionPackage(candidate, { sourceCommit, manifestPath, manifestSha256 })
  if (!verified.ok || !verified.dependencyContentVerified)
    throw new Error('QA_REQUIRES_FULLY_VERIFIED_PACKAGE')
  const scope = randomBytes(6).toString('hex')
  const functionName = `communityQaAb${scope}`
  const prefix = `qa_ab_${scope}_`
  const token = randomBytes(32).toString('hex')
  const config = { environment, functionName, prefix, tokenHash: sha(token), expiresAt: Date.now() + 12 * 3600000 }
  const parent = preparePrivateQaDirectory(root)
  const run = mkdtempSync(path.join(parent, 'run-'))
  const directory = path.join(run, functionName)
  mkdirSync(directory)
  for (const entry of ['lib', 'vendor', 'node_modules', 'package.json', 'package-lock.json'])
    cpSync(path.join(candidate, entry), path.join(directory, entry), { recursive: true, dereference: true })
  const tools = path.join(root, 'tools/same-env-ab')
  if (!existsSync(path.join(tools, 'handler.cjs')))
    throw new Error('QA_HANDLER_MISSING')
  for (const entry of readdirSync(tools).filter(name => name.endsWith('.cjs')))
    cpSync(path.join(tools, entry), path.join(directory, entry))
  const entry = `const cloud = require('wx-server-sdk')\nconst { createApi } = require('./lib/api')\nconst { createDatabase } = require('./lib/db')\nconst { createQaHandler } = require('./handler.cjs')\nconst config = ${JSON.stringify(config)}\ncloud.init({ env: config.environment })\nexports.main = createQaHandler({ rawDb: cloud.database({env:config.environment}), createApi, createDatabase, config, getWXContext: () => cloud.getWXContext() })\n`
  writeFileSync(path.join(directory, 'index.js'), entry, { flag: 'wx' })
  writeFileSync(path.join(directory, 'config.json'), '{"permissions":{"openapi":[]}}\n', { flag: 'wx' })
  const inventory = files(directory).map(file => ({ path: file, sha256: sha(readFileSync(path.join(directory, file))) }))
  if (inventory.some(row => /(?:^|\/)(?:\.env[^/]*|[^/]*\.log|operator-secret\.json)$/.test(row.path)))
    throw new Error('QA_PACKAGE_PRIVATE_FILE_REFUSED')
  const declaration = JSON.parse(readFileSync(path.join(root, 'cloudbase/community-deployment.json'), 'utf8'))
  const resources = tables.map(logical => ({ logical, physical: prefix + logical, clientRule: { read: false, write: false }, indexes: declaration.collections[logical] || [] }))
  const plan = { mode: 'same-environment-logical-isolation', ...config, sourceCommit: verified.sourceCommit, referenceManifestSha256: verified.referenceManifestSha256, function: { name: functionName, runtime: 'Nodejs20.19', handler: 'index.main', timeout: 30, type: 'Event', clientInvoke: false, triggers: [], publicGateway: false, autoGrant: false }, resources, C: 'disabled', D: 'disabled', moderation: 'simulation', packageFiles: inventory.length, noEnvironmentPurchase: true, noProductionReplacement: true }
  writeFileSync(path.join(run, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`, { flag: 'wx' })
  writeFileSync(path.join(run, 'package-manifest.json'), `${JSON.stringify(inventory, null, 2)}\n`, { flag: 'wx' })
  writeFileSync(path.join(run, 'operator-secret.json'), `${JSON.stringify({ authorization: token })}\n`, { flag: 'wx', mode: 0o600 })
  return { run, directory, plan: path.join(run, 'plan.json'), functionName, prefix, expiresAt: config.expiresAt, packageFiles: inventory.length, containsRawToken: false, deployed: false }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [environment, candidate, sourceCommit, manifestPath, manifestSha256, ...extra] = process.argv.slice(2)
    if (extra.length)
      throw new Error('QA_PACKAGE_INPUT_INVALID')
    console.log(JSON.stringify(prepareSameEnvAb(environment, candidate, { sourceCommit, manifestPath, manifestSha256 }), null, 2))
  }
  catch {
    console.error('QA package preparation failed. Use an explicit environment, source commit and trusted manifest reference; private values were not printed.')
    process.exitCode = 1
  }
}
