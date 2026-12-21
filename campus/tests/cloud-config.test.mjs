/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { validateCloudConfig } from '../scripts/verify-cloud-config.mjs'

const manifest = appid => ({ 'mp-weixin': { appid } })

test('cloud candidate config accepts explicit cloud values', () => {
  assert.deepEqual(validateCloudConfig({ backend: 'cloud', envId: 'nanyue-beta-1a2b3c', manifest: manifest('wx0123456789abcdef') }), [])
})

test('cloud candidate config rejects the silent local fallback', () => {
  const errors = validateCloudConfig({ backend: undefined, envId: 'nanyue-beta-1a2b3c', manifest: manifest('wx0123456789abcdef') })
  assert.match(errors.join('\n'), /BACKEND/)
})

test('cloud candidate config rejects missing or placeholder deployment identifiers', () => {
  const errors = validateCloudConfig({ backend: 'cloud', envId: 'your-cloudbase-env-id', manifest: manifest('') })
  assert.match(errors.join('\n'), /ENV_ID/)
  assert.match(errors.join('\n'), /AppID/)
})
