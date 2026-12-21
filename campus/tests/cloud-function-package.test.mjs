/* eslint-disable test/no-import-node-test -- Synthetic temporary Git/filesystem fixtures only; no npm, network or cloud. */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { prepareCloudFunctionSource, verifyCloudFunctionPackage } from '../scripts/cloud-function-package.mjs'
import { prepareSameEnvAb } from '../scripts/prepare-same-env-ab.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

function fixture(t) {
  const base = mkdtempSync(path.join(tmpdir(), 'nanyue-package-integrity-'))
  t.after(() => {
    const resolved = realpathSync(base)
    assert.equal(path.dirname(resolved), realpathSync(tmpdir()))
    assert.ok(path.basename(resolved).startsWith('nanyue-package-integrity-'))
    rmSync(resolved, { recursive: true, force: true })
  })
  const repository = path.join(base, 'repo')
  const candidate = path.join(base, 'candidate')
  const marker = path.join(base, 'CANDIDATE_CODE_EXECUTED')
  mkdirSync(repository)
  mkdirSync(candidate)
  const env = { ...process.env }
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES'])
    delete env[name]
  const git = args => execFileSync('git', ['-C', repository, '-c', 'core.hooksPath=', '-c', 'commit.gpgsign=false', '-c', 'user.name=Synthetic fixture', '-c', 'user.email=fixture@example.invalid', ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  const put = (file, bytes) => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, bytes)
  }
  const dependencies = { 'wx-server-sdk': '4.0.2', 'jpeg-js': '0.4.4', 'pngjs': '7.0.0', 'cos-nodejs-sdk-v5': '3.0.0' }
  const source = {
    'index.js': 'exports.main = async () => ({ synthetic: true })\n',
    'worker.js': 'exports.main = async () => ({ disabled: true })\n',
    'media-webhook.js': 'exports.main = async () => ({ disabled: true })\n',
    'config.json': '{"permissions":{"openapi":[]}}\n',
    'package.json': `${JSON.stringify({ type: 'commonjs', dependencies, overrides: { '@cloudbase/node-sdk': { axios: '0.34.0' }, '@cloudbase/database': { 'lodash.unset': '4.18.0' } } })}\n`,
    'package-lock.json': '{"lockfileVersion":3,"syntheticOnly":true}\n',
    'lib/api.js': 'module.exports = { synthetic: true }\n',
    'vendor/lodash-set/index.js': 'module.exports = require("lodash/set")\n',
    'vendor/lodash-set/package.json': '{"version":"1.0.0-guarded","dependencies":{"lodash":"4.17.23"}}\n',
  }
  for (const [name, bytes] of Object.entries(source)) {
    put(path.join(repository, 'cloudfunctions/communityApi', name), bytes)
    put(path.join(candidate, name), bytes)
  }
  put(path.join(repository, 'docs/note.md'), 'Synthetic committed docs\n')
  git(['init', '-q'])
  git(['config', 'core.autocrlf', 'false'])
  git(['add', '--', '.'])
  git(['commit', '-qm', 'synthetic approved source'])
  const sourceCommit = git(['rev-parse', 'HEAD']).toString().trim()
  const all = { ...dependencies, '@cloudbase/node-sdk': '3.17.2', '@cloudbase/database': '1.4.3', 'axios': '0.34.0', 'lodash.unset': '4.18.0', 'lodash.set': '1.0.0-guarded', 'lodash': '4.17.23' }
  for (const [name, version] of Object.entries(all)) {
    put(path.join(candidate, 'node_modules', name, 'package.json'), JSON.stringify({ name, version, main: 'index.js' }))
    put(path.join(candidate, 'node_modules', name, 'index.js'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'SYNTHETIC EXECUTION MARKER'); throw new Error('Candidate code must never execute during verification')\n`)
  }
  function inventory(directory, prefix = '') {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? inventory(path.join(directory, entry.name), `${prefix}${entry.name}/`) : [{ path: prefix + entry.name, sha256: sha(readFileSync(path.join(directory, entry.name))) }]).sort((a, b) => a.path.localeCompare(b.path))
  }
  const rows = inventory(candidate)
  const manifestPath = path.join(base, 'trusted-manifest.json')
  const manifestBytes = Buffer.from(`${JSON.stringify(rows, null, 2)}\n`)
  writeFileSync(manifestPath, manifestBytes)
  const settings = { repository, sourceCommit, manifestPath, manifestSha256: sha(manifestBytes) }
  return { base, repository, candidate, marker, source, sourceCommit, git, put, rows, settings, manifestBytes }
}

test('Git-source convenience and trusted full-manifest verification have explicit limits and never execute candidate code', (t) => {
  const f = fixture(t)
  const basic = verifyCloudFunctionPackage(f.candidate, { repository: f.repository })
  assert.equal(basic.ok, true, JSON.stringify(basic))
  assert.equal(basic.sourceCommit, f.sourceCommit)
  assert.equal(basic.dependencyContentVerified, false)
  assert.equal(basic.scope, 'git-source-and-selected-dependency-versions')
  const complete = verifyCloudFunctionPackage(f.candidate, f.settings)
  assert.equal(complete.ok, true, JSON.stringify(complete))
  assert.equal(complete.referenceManifestSha256, f.settings.manifestSha256)
  assert.equal(complete.dependencyContentVerified, true)
  assert.equal(complete.scope, 'git-source-and-full-manifest')
  for (const result of [basic, complete]) {
    assert.equal(result.releaseApproved, false)
    assert.equal(result.approval, 'not-approved')
    assert.equal(result.sourceMatchedGit, true)
  }
  assert.equal(existsSync(f.marker), false)
})

test('extra top-level or lib private files are rejected even when the mutable reference has the same untracked file', (t) => {
  for (const name of ['operator-note.synthetic.json', 'lib/operator-private.synthetic.json']) {
    const f = fixture(t)
    f.put(path.join(f.candidate, name), '{"syntheticOnly":true}')
    f.put(path.join(f.repository, 'cloudfunctions/communityApi', name), '{"syntheticOnly":true}')
    const result = verifyCloudFunctionPackage(f.candidate, { repository: f.repository, sourceCommit: f.sourceCommit })
    assert.equal(result.ok, false)
    assert.ok(result.errors.includes(`Unapproved package file: ${name}`))
    assert.equal(existsSync(f.marker), false)
  }
})

test('matching worktree/candidate source drift never replaces the approved Git blob', (t) => {
  const f = fixture(t)
  const dirty = `${f.source['lib/api.js']}// synthetic uncommitted drift\n`
  f.put(path.join(f.repository, 'cloudfunctions/communityApi/lib/api.js'), dirty)
  f.put(path.join(f.candidate, 'lib/api.js'), dirty)
  const result = verifyCloudFunctionPackage(f.candidate, f.settings)
  assert.equal(result.ok, false)
  assert.equal(result.sourceCommit, f.sourceCommit)
  assert.ok(result.errors.includes('Git source missing or different: lib/api.js'))
  assert.equal(existsSync(f.marker), false)
})

test('a fixed manifest rejects unchanged-version dependency bytes, extra dependencies and missing entries', (t) => {
  for (const change of ['bytes', 'extra', 'missing']) {
    const f = fixture(t)
    const target = path.join(f.candidate, 'node_modules/wx-server-sdk/index.js')
    if (change === 'bytes')
      writeFileSync(target, `${readFileSync(target, 'utf8')}// synthetic byte drift\n`)
    else if (change === 'extra')
      f.put(path.join(f.candidate, 'node_modules/unapproved.synthetic.json'), '{}')
    else
      unlinkSync(target)
    const result = verifyCloudFunctionPackage(f.candidate, f.settings)
    assert.equal(result.ok, false)
    assert.equal(result.dependencyContentVerified, false)
    assert.ok(result.errors.some(error => error.includes('manifest')))
    assert.equal(existsSync(f.marker), false)
  }
})

test('convenience mode cannot claim complete dependency integrity from version checks alone', (t) => {
  const f = fixture(t)
  f.put(path.join(f.candidate, 'node_modules/wx-server-sdk/index.js'), '// synthetic replacement with unchanged package version\n')
  const result = verifyCloudFunctionPackage(f.candidate, { repository: f.repository, sourceCommit: f.sourceCommit })
  assert.equal(result.ok, true)
  assert.equal(result.dependencyContentVerified, false)
  assert.equal(result.releaseApproved, false)
  assert.equal(existsSync(f.marker), false)
})

test('trusted manifest validates its own hash, safe unique paths, fields and complete set', (t) => {
  const f = fixture(t)
  const checkRows = (rows) => {
    const bytes = Buffer.from(JSON.stringify(rows))
    writeFileSync(f.settings.manifestPath, bytes)
    return verifyCloudFunctionPackage(f.candidate, { ...f.settings, manifestSha256: sha(bytes) })
  }
  for (const name of ['../escape', '/absolute', 'C:/drive', 'lib\\file', 'lib//file', 'lib/./file', 'lib/../file', 'bad\0name', 'lib/file.'])
    assert.equal(checkRows([{ path: name, sha256: '0'.repeat(64) }]).ok, false)
  assert.ok(checkRows([...f.rows, f.rows[0]]).errors.includes('MANIFEST_ENTRY_INVALID_OR_DUPLICATE'))
  assert.ok(checkRows([{ path: 'index.js', sha256: 'bad' }]).errors.includes('MANIFEST_ENTRY_INVALID_OR_DUPLICATE'))
  assert.ok(checkRows([{ ...f.rows[0], extra: true }]).errors.includes('MANIFEST_ENTRY_INVALID_OR_DUPLICATE'))
  assert.equal(checkRows(f.rows.slice(1)).ok, false)
  writeFileSync(f.settings.manifestPath, f.manifestBytes)
  assert.ok(verifyCloudFunctionPackage(f.candidate, { ...f.settings, manifestSha256: '0'.repeat(64) }).errors.includes('MANIFEST_SHA_MISMATCH'))
  const { sourceCommit, ...withoutCommit } = f.settings
  assert.ok(sourceCommit)
  assert.ok(verifyCloudFunctionPackage(f.candidate, withoutCommit).errors.includes('FULL_MANIFEST_REQUIRES_EXPLICIT_SOURCE_COMMIT'))
  assert.equal(existsSync(f.marker), false)
})

test('explicit source SHA stays fixed after HEAD moves and rejects Git option/ref ambiguity', (t) => {
  const f = fixture(t)
  f.put(path.join(f.repository, 'cloudfunctions/communityApi/lib/api.js'), '// synthetic new committed implementation\n')
  f.git(['add', '--', 'cloudfunctions/communityApi/lib/api.js'])
  f.git(['commit', '-qm', 'synthetic different source'])
  assert.equal(verifyCloudFunctionPackage(f.candidate, { repository: f.repository }).ok, false)
  assert.equal(verifyCloudFunctionPackage(f.candidate, f.settings).ok, true)
  for (const sourceCommit of ['HEAD', '--help', f.sourceCommit.slice(0, 7), `${f.sourceCommit}~1`, null])
    assert.ok(verifyCloudFunctionPackage(f.candidate, { ...f.settings, sourceCommit }).errors.includes('SOURCE_COMMIT_MUST_BE_FULL_SHA'))
})

test('source preparation writes canonical Git LF bytes and permits unrelated docs WIP without npm', (t) => {
  const f = fixture(t)
  // Commit explicit checkout attributes so host-level line-ending defaults do
  // not turn this clean-CRLF fixture into a real source edit.
  f.put(path.join(f.repository, '.gitattributes'), '*.js text eol=crlf\n')
  f.git(['add', '--', '.gitattributes'])
  f.git(['commit', '-qm', 'synthetic CRLF checkout attributes'])
  f.put(path.join(f.repository, 'cloudfunctions/communityApi/index.js'), f.source['index.js'].replace(/\n/g, '\r\n'))
  // Refresh the index's conversion/stat cache after changing attributes; the
  // normalized blob must stay identical, not become a staged source change.
  f.git(['add', '--renormalize', '--', 'cloudfunctions/communityApi/index.js'])
  assert.equal(f.git(['status', '--porcelain=v1', '--', 'cloudfunctions/communityApi']).toString(), '')
  f.put(path.join(f.repository, 'docs/note.md'), 'Synthetic unrelated docs WIP\n')
  const output = path.join(f.base, 'prepared-source')
  const result = prepareCloudFunctionSource(output, { repository: f.repository, sourceCommit: f.sourceCommit })
  assert.equal(result.sourceCommit, f.sourceCommit)
  assert.equal(result.approval, 'not-approved')
  for (const [name, bytes] of Object.entries(f.source))
    assert.deepEqual(readFileSync(path.join(output, name)), Buffer.from(bytes))
  assert.throws(() => prepareCloudFunctionSource(output, { repository: f.repository }), /SOURCE_OUTPUT_MUST_BE_FRESH/)
})

test('source preparation refuses staged, unstaged and untracked deployment WIP before any output/install', (t) => {
  for (const kind of ['unstaged', 'staged', 'untracked']) {
    const f = fixture(t)
    const name = kind === 'untracked' ? 'lib/operator-private.synthetic.json' : 'lib/api.js'
    f.put(path.join(f.repository, 'cloudfunctions/communityApi', name), '// synthetic related WIP\n')
    if (kind === 'staged')
      f.git(['add', '--', 'cloudfunctions/communityApi/lib/api.js'])
    const output = path.join(f.base, 'must-not-exist')
    assert.throws(() => prepareCloudFunctionSource(output, { repository: f.repository, sourceCommit: f.sourceCommit }), /CLOUD_SOURCE_WORKTREE_DIRTY/)
    assert.equal(existsSync(output), false)
  }
})

test('candidate junctions/symlinks are refused before reading external content', (t) => {
  const f = fixture(t)
  const outside = path.join(f.base, 'outside')
  mkdirSync(outside)
  symlinkSync(outside, path.join(f.candidate, 'node_modules/link'), process.platform === 'win32' ? 'junction' : 'dir')
  const result = verifyCloudFunctionPackage(f.candidate, f.settings)
  assert.equal(result.ok, false)
  assert.ok(result.errors.includes('PACKAGE_PATH_OR_LINK_INVALID'))
  assert.equal(existsSync(f.marker), false)
})

test('CLI full mode is read-only and dirty prepare fails before npm, with unchanged verify-zip entry', (t) => {
  const f = fixture(t)
  mkdirSync(path.join(f.repository, 'scripts'))
  for (const name of ['cloud-function-package.mjs', 'cloud-function-zip.mjs'])
    cpSync(path.join(root, 'scripts', name), path.join(f.repository, 'scripts', name))
  const script = path.join(f.repository, 'scripts/cloud-function-package.mjs')
  const args = [script, 'verify', f.candidate, '--source-commit', f.sourceCommit, '--manifest', f.settings.manifestPath, '--manifest-sha256', f.settings.manifestSha256]
  const run = spawnSync(process.execPath, args, { encoding: 'utf8', cwd: f.base })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(JSON.parse(run.stdout).dependencyContentVerified, true)
  assert.equal(JSON.parse(run.stdout).releaseApproved, false)
  assert.deepEqual(readFileSync(f.settings.manifestPath), f.manifestBytes)
  for (const option of ['--unknown', 'toString', '__proto__'])
    assert.equal(spawnSync(process.execPath, [...args, option, 'value'], { encoding: 'utf8' }).status, 1)
  f.put(path.join(f.repository, 'cloudfunctions/communityApi/lib/api.js'), '// synthetic dirty source\n')
  const prepare = spawnSync(process.execPath, [script, 'prepare', '--source-commit', f.sourceCommit], { encoding: 'utf8' })
  assert.equal(prepare.status, 1)
  assert.match(prepare.stderr, /CLOUD_SOURCE_WORKTREE_DIRTY/)
  assert.equal(existsSync(path.join(f.repository, 'output')), false)
  const zip = spawnSync(process.execPath, [script, 'verify-zip', path.join(f.base, 'missing.zip')], { encoding: 'utf8' })
  assert.equal(zip.status, 1)
  assert.deepEqual(JSON.parse(zip.stdout).errors, ['ZIP_READ_FAILED'])
  assert.equal(existsSync(f.marker), false)
})

test('same-environment QA rejects missing trusted references before creating an output directory or ticket', (t) => {
  const f = fixture(t)
  const privateOutput = path.join(root, 'output/same-env-ab.local')
  const before = existsSync(privateOutput) ? readdirSync(privateOutput).sort() : null
  assert.throws(() => prepareSameEnvAb('synthetic-env', f.candidate), /QA_REQUIRES_TRUSTED_PACKAGE_REFERENCE/)
  assert.throws(() => prepareSameEnvAb('synthetic-env', f.candidate, { sourceCommit: f.sourceCommit }), /QA_REQUIRES_TRUSTED_PACKAGE_REFERENCE/)
  const after = existsSync(privateOutput) ? readdirSync(privateOutput).sort() : null
  assert.deepEqual(after, before)
  assert.equal(existsSync(f.marker), false)
})
