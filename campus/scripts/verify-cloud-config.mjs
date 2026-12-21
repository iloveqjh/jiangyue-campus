import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const APP_ID_PATTERN = /^wx[0-9a-fA-F]{16}$/
const PLACEHOLDER_PATTERN = /^(?:your[-_]|example|test|todo|changeme)|<|>/i

export function validateCloudConfig({ backend, envId, manifest }) {
  const errors = []
  const appId = manifest?.['mp-weixin']?.appid
  const normalizedEnvId = typeof envId === 'string' ? envId.trim() : ''

  if (backend !== 'cloud')
    errors.push('VITE_COMMUNITY_BACKEND must be exactly "cloud".')
  if (!normalizedEnvId || PLACEHOLDER_PATTERN.test(normalizedEnvId))
    errors.push('VITE_CLOUDBASE_ENV_ID must be a real, non-placeholder environment ID.')
  if (typeof appId !== 'string' || !APP_ID_PATTERN.test(appId))
    errors.push('src/manifest.json mp-weixin.appid must be a valid real WeChat AppID (wx + 16 hexadecimal characters).')

  return errors
}

export function readManifest(root = process.cwd()) {
  return JSON.parse(fs.readFileSync(path.join(root, 'src/manifest.json'), 'utf8'))
}

function main() {
  let manifest
  try {
    manifest = readManifest()
  }
  catch (error) {
    console.error(`Cloud candidate configuration check failed: cannot read src/manifest.json (${error.message}).`)
    process.exitCode = 1
    return
  }

  const errors = validateCloudConfig({
    backend: process.env.VITE_COMMUNITY_BACKEND,
    envId: process.env.VITE_CLOUDBASE_ENV_ID,
    manifest,
  })
  if (errors.length) {
    console.error('Cloud candidate configuration check failed:')
    for (const error of errors)
      console.error(`- ${error}`)
    console.error('Pass values in the command environment; do not commit real environment configuration.')
    process.exitCode = 1
    return
  }
  console.log('Cloud candidate configuration check passed (backend, environment ID, and AppID are explicit).')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main()
