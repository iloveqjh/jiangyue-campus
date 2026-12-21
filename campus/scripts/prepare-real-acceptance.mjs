import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { readManifest, validateCloudConfig } from './verify-cloud-config.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const errors = validateCloudConfig({
  backend: process.env.VITE_COMMUNITY_BACKEND,
  envId: process.env.VITE_CLOUDBASE_ENV_ID,
  manifest: readManifest(root),
})
const output = path.join(root, 'dist/build/mp-weixin')
const files = []
function inventory(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory())
      inventory(absolute)
    else if (entry.isFile())
      files.push({ path: path.relative(output, absolute).replaceAll('\\', '/'), bytes: statSync(absolute).size })
  }
}
if (existsSync(output))
  inventory(output)
const digest = relative => createHash('sha256').update(readFileSync(path.join(root, relative))).digest('hex')
console.log(JSON.stringify({
  scope: 'READ_ONLY_PREPARATION',
  realAcceptance: 'PENDING',
  cloudConfigShape: errors.length ? 'BLOCKED' : 'SHAPE_ONLY',
  missingConfig: errors,
  package: {
    exists: existsSync(output),
    fileCount: files.length,
    diskBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    largestFiles: files.sort((a, b) => b.bytes - a.bytes).slice(0, 10),
    actualUploadBytes: 'PENDING: record WeChat developer tools package analysis',
  },
  sourceFingerprints: {
    pnpmLock: digest('pnpm-lock.yaml'),
    cloudLock: digest('cloudfunctions/communityApi/package-lock.json'),
    cloudApi: digest('cloudfunctions/communityApi/lib/api.js'),
  },
  humanPrerequisites: [
    'Real AppID and its owner/developer access; no secrets in reports',
    'Authorized isolated Beta CloudBase environment, database rules/indexes and deployed communityApi',
    'Two real WeChat test accounts A/B and controlled temporary admin role for A',
    'At least one real device; preferably Android and iOS plus current developer tools',
    'Owner-approved moderation failure/quota and transaction probe window; test-data cleanup owner',
  ],
}, null, 2))
if (errors.length)
  process.exitCode = 2
