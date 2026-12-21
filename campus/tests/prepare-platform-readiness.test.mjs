/* eslint-disable test/no-import-node-test -- Synthetic temporary Git/filesystem fixtures; no npm, network or deployment. */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { preparePlatformReadiness } from '../scripts/prepare-platform-readiness.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

function fixture(t) {
  const base = mkdtempSync(path.join(tmpdir(), 'nanyue-readiness-'))
  t.after(() => {
    const target = realpathSync(base)
    assert.equal(path.dirname(target), realpathSync(tmpdir()))
    assert.ok(path.basename(target).startsWith('nanyue-readiness-'))
    rmSync(target, { recursive: true, force: true })
  })
  const repository = path.join(base, 'repo')
  const candidate = path.join(base, 'candidate')
  const marker = path.join(base, 'CANDIDATE_CODE_EXECUTED')
  mkdirSync(repository)
  mkdirSync(candidate)
  const put = (file, bytes) => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, bytes)
  }
  const env = { ...process.env }
  for (const name of Object.keys(env).filter(key => key.startsWith('GIT_')))
    delete env[name]
  const git = args => execFileSync('git', ['-C', repository, '-c', 'core.hooksPath=', '-c', 'commit.gpgsign=false', '-c', 'user.name=Synthetic fixture', '-c', 'user.email=fixture@example.invalid', ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  const dependencies = { 'wx-server-sdk': '4.0.2', 'jpeg-js': '0.4.4', 'pngjs': '7.0.0', 'cos-nodejs-sdk-v5': '3.0.0' }
  const source = {
    'index.js': 'exports.main = async () => ({ synthetic: true })\n',
    'worker.js': 'exports.main = async () => ({ disabled: true })\n',
    'media-webhook.js': 'exports.main = async () => ({ disabled: true })\n',
    'config.json': '{"permissions":{"openapi":[]}}\n',
    'package.json': `${JSON.stringify({ type: 'commonjs', dependencies, overrides: { '@cloudbase/node-sdk': { axios: '0.34.0' }, '@cloudbase/database': { 'lodash.unset': '4.18.0' } } })}\n`,
    'package-lock.json': '{"lockfileVersion":3,"syntheticOnly":true}\n',
    'lib/moderation.js': '// synthetic committed adapter bytes, never executed\n',
    'vendor/lodash-set/index.js': 'module.exports = require("lodash/set")\n',
    'vendor/lodash-set/package.json': '{"version":"1.0.0-guarded","dependencies":{"lodash":"4.17.23"}}\n',
  }
  for (const [name, bytes] of Object.entries(source)) {
    put(path.join(repository, 'cloudfunctions/communityApi', name), bytes)
    put(path.join(candidate, name), bytes)
  }
  const handler = readFileSync(path.join(root, 'tools/platform-readiness/handler.cjs'))
  put(path.join(repository, 'tools/platform-readiness/handler.cjs'), handler)
  put(path.join(repository, '.gitignore'), '/output/\n')
  git(['init', '-q'])
  git(['config', 'core.autocrlf', 'false'])
  git(['add', '--', '.'])
  git(['commit', '-qm', 'synthetic source and diagnostic handler'])
  const sourceCommit = git(['rev-parse', 'HEAD']).toString().trim()
  for (const [name, version] of Object.entries({ ...dependencies, '@cloudbase/node-sdk': '3.17.2', '@cloudbase/database': '1.4.3', 'axios': '0.34.0', 'lodash.unset': '4.18.0', 'lodash.set': '1.0.0-guarded', 'lodash': '4.17.23' })) {
    put(path.join(candidate, 'node_modules', name, 'package.json'), JSON.stringify({ name, version, main: 'index.js' }))
    put(path.join(candidate, 'node_modules', name, 'index.js'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'CANDIDATE EXECUTED'); throw new Error('Candidate code must not execute')\n`)
  }
  const inventory = (directory, prefix = '') => readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? inventory(path.join(directory, entry.name), `${prefix}${entry.name}/`)
    : [{ path: prefix + entry.name, sha256: sha(readFileSync(path.join(directory, entry.name))) }])
  const manifest = Buffer.from(`${JSON.stringify(inventory(candidate), null, 2)}\n`)
  const manifestPath = path.join(base, 'trusted-manifest.json')
  writeFileSync(manifestPath, manifest)
  return { base, repository, candidate, marker, put, git, handler, settings: { repository, sourceCommit, manifestPath, manifestSha256: sha(manifest), clock: () => 1_800_000_000_000 } }
}

test('offline preparation pins source and handler Git bytes, keeps ticket outside package and never reads server credentials or executes candidate code', (t) => {
  const f = fixture(t)
  f.put(path.join(f.repository, 'tools/platform-readiness/handler.cjs'), 'throw new Error("mutable handler must not be copied")')
  const previous = process.env.COMMUNITY_WECHAT_APP_SECRET
  process.env.COMMUNITY_WECHAT_APP_SECRET = 'synthetic-server-value-must-never-be-read-or-bundled'
  t.after(() => previous === undefined ? delete process.env.COMMUNITY_WECHAT_APP_SECRET : process.env.COMMUNITY_WECHAT_APP_SECRET = previous)
  const result = preparePlatformReadiness('synthetic-env', 'wx0000000000000001', f.candidate, f.settings)
  assert.equal(result.approval, 'not-approved')
  assert.equal(result.deployed, false)
  const ticket = JSON.parse(readFileSync(path.join(result.run, 'operator-secret.json'), 'utf8')).authorization
  assert.match(ticket, /^[a-f\d]{64}$/)
  const manifest = JSON.parse(readFileSync(path.join(result.run, 'package-manifest.json'), 'utf8'))
  for (const row of manifest) {
    assert.equal(sha(readFileSync(path.join(result.directory, row.path))), row.sha256)
    assert.doesNotMatch(readFileSync(path.join(result.directory, row.path), 'utf8'), /synthetic-server-value-must-never-be-read-or-bundled/)
    assert.ok(!readFileSync(path.join(result.directory, row.path), 'utf8').includes(ticket))
    assert.notEqual(row.path, 'operator-secret.json')
  }
  assert.deepEqual(readFileSync(path.join(result.directory, 'readiness-handler.cjs')), f.handler)
  const plan = JSON.parse(readFileSync(result.planPath, 'utf8'))
  assert.equal(plan.sourceCommit, f.settings.sourceCommit)
  assert.equal(plan.referenceManifestSha256, f.settings.manifestSha256)
  assert.equal(plan.handlerSha256, sha(f.handler))
  assert.equal(plan.expiresAt - plan.issuedAt, 1_800_000)
  assert.equal(plan.databaseAccess, false)
  assert.equal(plan.subscriptionSent, false)
  assert.equal(plan.function.clientInvoke, false)
  assert.equal(plan.function.publicGateway, false)
  assert.deepEqual(plan.function.triggers, [])
  assert.equal(plan.generatedManifestGrantsApproval, false)
  assert.deepEqual(JSON.parse(readFileSync(path.join(result.directory, 'config.json'), 'utf8')), { permissions: { openapi: [] } })
  assert.doesNotMatch(JSON.stringify(result), new RegExp(ticket))
  assert.equal(existsSync(f.marker), false)
})

test('invalid or incomplete trusted references and changed dependency bytes fail before creating a private run', (t) => {
  const f = fixture(t)
  for (const changes of [{ sourceCommit: 'HEAD' }, { manifestPath: undefined }, { manifestSha256: '0'.repeat(64) }])
    assert.throws(() => preparePlatformReadiness('synthetic-env', 'wx0000000000000001', f.candidate, { ...f.settings, ...changes }), /READINESS_REQUIRES/)
  writeFileSync(path.join(f.candidate, 'node_modules/wx-server-sdk/index.js'), 'throw new Error("same-version drift")')
  assert.throws(() => preparePlatformReadiness('synthetic-env', 'wx0000000000000001', f.candidate, f.settings), /FULLY_VERIFIED/)
  assert.equal(existsSync(path.join(f.repository, 'output')), false)
  assert.equal(existsSync(f.marker), false)
})

test('CLI validates all inputs without echoing them, and offline import does not deploy or initialize SDKs', (t) => {
  const f = fixture(t)
  const namespace = 'tools/same-env-ab/namespace.cjs'
  f.put(path.join(f.repository, namespace), readFileSync(path.join(root, namespace)))
  for (const script of ['prepare-platform-readiness.mjs', 'prepare-same-env-ab.mjs', 'cloud-function-package.mjs', 'cloud-function-zip.mjs']) {
    f.put(path.join(f.repository, 'scripts', script), readFileSync(path.join(root, 'scripts', script)))
  }
  const script = path.join(f.repository, 'scripts/prepare-platform-readiness.mjs')
  const missing = spawnSync(process.execPath, [script, 'synthetic-secret-not-an-environment'], { cwd: f.base, encoding: 'utf8' })
  assert.equal(missing.status, 1)
  assert.doesNotMatch(missing.stderr + missing.stdout, /synthetic-secret-not-an-environment/)
  assert.equal(existsSync(path.join(f.repository, 'output')), false)
  const run = spawnSync(process.execPath, [script, 'synthetic-env', 'wx0000000000000001', f.candidate, f.settings.sourceCommit, f.settings.manifestPath, f.settings.manifestSha256], { cwd: f.base, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  const result = JSON.parse(run.stdout)
  assert.equal(result.deployed, false)
  assert.equal(result.approval, 'not-approved')
  assert.equal(existsSync(f.marker), false)
  assert.equal(spawnSync(process.execPath, [script, 'synthetic-env', 'wx0000000000000001', f.candidate, f.settings.sourceCommit, f.settings.manifestPath, f.settings.manifestSha256, 'extra'], { encoding: 'utf8' }).status, 1)
})
