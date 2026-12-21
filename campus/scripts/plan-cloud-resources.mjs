import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const pairs = index => (index.Keys || index.keys || []).map(key => Array.isArray(key) ? key.map(String) : [key.Name, String(key.Direction)])
function denyClients(permission) {
  try {
    const rule = JSON.parse(permission.SecurityRule)
    return rule.read === false && rule.write === false
  }
  catch { return false }
}

// Offline, additive-only review material. This module imports no cloud SDK,
// credentials, process runner or network API and has no apply/deploy command.
export function planCloudResources(snapshot, declaration) {
  const environment = snapshot?.environment?.EnvId
  if (typeof environment !== 'string' || !/^[\w-]{6,128}$/.test(environment) || !declaration?.collections)
    throw new Error('A sanitized explicit-environment snapshot and declaration are required')
  const current = new Set((snapshot.collectionMetadata || []).map(row => row.name))
  const actions = []
  const blockers = []
  const matched = []
  for (const [collection, indexes] of Object.entries(declaration.collections)) {
    if (!current.has(collection)) {
      actions.push({ action: 'createCollection', environment, collection, clientRule: { read: false, write: false } })
    }
    else {
      const permission = snapshot.databaseClientPermissions?.find(row => row.Resource === collection)
      if (!permission || !denyClients(permission))
        blockers.push({ kind: 'unverified-client-deny', collection })
    }
    for (const expected of indexes) {
      const actual = snapshot.indexes?.[collection] || []
      const match = actual.find(index => same(pairs(index), expected.keys.map(key => key.map(String))) && index.unique === false && index.sparse === false && index.partialFilterExpression === '')
      if (match) {
        matched.push({ collection, expectedName: expected.name, actualName: match.name })
        continue
      }
      const nameConflict = actual.find(index => index.name === expected.name)
      const incompleteMatch = actual.find(index => same(pairs(index), expected.keys.map(key => key.map(String))) && (!Object.hasOwn(index, 'unique') || !Object.hasOwn(index, 'sparse') || !Object.hasOwn(index, 'partialFilterExpression')))
      if (incompleteMatch) {
        blockers.push({ kind: 'unverified-index-options', collection, name: expected.name })
        continue
      }
      if (nameConflict)
        blockers.push({ kind: 'index-name-conflict', collection, name: expected.name })
      else actions.push({ action: 'createIndex', environment, collection, name: expected.name, keys: expected.keys, unique: false, sparse: false })
    }
  }
  const publicStorage = (snapshot.storagePermissions || []).some(row => ['READONLY', 'ADMINWRITE'].includes(row.Permission))
  if (publicStorage)
    blockers.push({ kind: 'private-media-namespace-unverified', action: 'Keep C disabled; review namespace rules without changing existing public assets' })
  // Single-environment OAuth cannot establish a separate production mapping.
  blockers.push({ kind: 'environment-isolation-unverified', action: 'Confirm target is independent before any write' })
  if (!snapshot.codePackage?.candidateMatchesDeployed)
    blockers.push({ kind: 'candidate-backend-not-verified-deployed' })
  return { mode: 'offline-review-only', environment, snapshotAt: snapshot.auditedAt, operations: actions, matchedIndexes: matched, blockers, readiness: 'not-approved', destructiveOperations: [], deploymentSequence: ['confirm-isolation-and-authorize', 'create-missing-collections-with-client-deny', 'add-missing-indexes-and-wait-ready', 'deploy-compatible-backend-with-C-D-disabled', 'verify-A-B-in-isolation', 'verify-private-versioned-storage-and-WeChat-eligibility', 'deploy-internal-worker-and-encrypted-callback-disabled', 'dry-run-and-device-acceptance', 'separate-gradual-enable-approval'] }
}

function main() {
  const [snapshotFile, outputFile] = process.argv.slice(2)
  if (!snapshotFile || !outputFile)
    throw new Error('Usage: node scripts/plan-cloud-resources.mjs <sanitized-snapshot.json> <NEW-output.json>')
  const target = path.resolve(outputFile)
  if (existsSync(target))
    throw new Error('Output exists; choose a new evidence file')
  const snapshot = JSON.parse(readFileSync(path.resolve(snapshotFile), 'utf8').replace(/^\uFEFF/, ''))
  const declaration = JSON.parse(readFileSync(path.join(root, 'cloudbase/community-deployment.json'), 'utf8'))
  const result = planCloudResources(snapshot, declaration)
  writeFileSync(target, `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' })
  console.log(JSON.stringify({ file: target, collections: result.operations.filter(row => row.action === 'createCollection').length, indexes: result.operations.filter(row => row.action === 'createIndex').length, blockers: result.blockers.length, readiness: result.readiness }))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  }
  catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
