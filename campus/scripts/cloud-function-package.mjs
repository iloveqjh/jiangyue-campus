import { Buffer } from 'node:buffer'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { verifyCloudFunctionZip } from './cloud-function-zip.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const prefix = 'cloudfunctions/communityApi/'
const sourceEntries = ['index.js', 'worker.js', 'media-webhook.js', 'config.json', 'package.json', 'package-lock.json', 'lib', 'vendor']
const sourcePaths = [...sourceEntries, 'ims-relay.js'].map(entry => prefix + entry)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const commitPattern = /^[a-f\d]{40}$/i
const hashPattern = /^[a-f\d]{64}$/i
const references = new Map()

function safePath(file) {
  return typeof file === 'string' && !!file && !file.includes('\\') && !path.posix.isAbsolute(file)
    && ![...file].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
    && file.split('/').every(part => part && part !== '.' && part !== '..' && !part.includes(':') && !/[. ]$/.test(part))
}

function git(repository, args, input) {
  try {
    return execFileSync('git', ['--no-replace-objects', '-C', repository, ...args], { input, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] })
  }
  catch { throw new Error('GIT_SOURCE_UNAVAILABLE') }
}

function reference(repository, sourceCommit) {
  if (sourceCommit !== undefined && (typeof sourceCommit !== 'string' || !commitPattern.test(sourceCommit)))
    throw new Error('SOURCE_COMMIT_MUST_BE_FULL_SHA')
  const resolved = git(repository, ['rev-parse', '--verify', '--end-of-options', `${sourceCommit ?? 'HEAD'}^{commit}`]).toString().trim()
  if (!commitPattern.test(resolved))
    throw new Error('SOURCE_COMMIT_MUST_BE_FULL_SHA')
  const key = `${realpathSync(repository)}:${resolved}`
  if (references.has(key))
    return references.get(key)
  const records = git(repository, ['ls-tree', '-rz', '--full-tree', resolved, '--', ...sourcePaths]).toString('utf8').split('\0').filter(Boolean)
  const files = new Map()
  const objects = records.map((record) => {
    const match = /^(?:100644|100755) blob ([a-f\d]{40})\t(.+)$/.exec(record)
    if (!match || !match[2].startsWith(prefix) || !safePath(match[2].slice(prefix.length)))
      throw new Error('UNSUPPORTED_GIT_SOURCE_ENTRY')
    return { id: match[1], file: match[2].slice(prefix.length) }
  })
  if (!sourceEntries.every(entry => objects.some(row => row.file === entry || row.file.startsWith(`${entry}/`))))
    throw new Error('GIT_SOURCE_ENTRY_MISSING')
  const ids = [...new Set(objects.map(row => row.id))]
  const batch = git(repository, ['cat-file', '--batch'], `${ids.join('\n')}\n`)
  const blobs = new Map()
  let offset = 0
  for (const id of ids) {
    const end = batch.indexOf(10, offset)
    const header = end < 0 ? null : /^([a-f\d]{40}) blob (\d+)$/.exec(batch.subarray(offset, end).toString('ascii'))
    const length = header ? Number(header[2]) : -1
    if (!header || header[1] !== id || !Number.isSafeInteger(length) || end + 1 + length >= batch.length || batch[end + 1 + length] !== 10)
      throw new Error('GIT_BLOB_READ_FAILED')
    blobs.set(id, batch.subarray(end + 1, end + 1 + length))
    offset = end + 2 + length
  }
  if (offset !== batch.length)
    throw new Error('GIT_BLOB_READ_FAILED')
  for (const row of objects)
    files.set(row.file, blobs.get(row.id))
  const result = { sourceCommit: resolved, files }
  references.set(key, result)
  return result
}

function inventory(directory, nested = '') {
  const stat = lstatSync(directory)
  if (stat.isSymbolicLink() || !stat.isDirectory())
    throw new Error('PACKAGE_DIRECTORY_OR_LINK_INVALID')
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relative = `${nested}${entry.name}`
    const absolute = path.join(directory, entry.name)
    const info = lstatSync(absolute)
    if (!safePath(relative) || info.isSymbolicLink() || (!info.isDirectory() && !info.isFile()))
      throw new Error('PACKAGE_PATH_OR_LINK_INVALID')
    return info.isDirectory() ? inventory(absolute, `${relative}/`) : [relative]
  }).sort()
}

function trustedManifest(file, expectedHash) {
  if (typeof expectedHash !== 'string' || !hashPattern.test(expectedHash) || !file)
    throw new Error('TRUSTED_MANIFEST_AND_SHA_REQUIRED')
  const stat = lstatSync(file)
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 16 * 1024 * 1024)
    throw new Error('MANIFEST_FILE_INVALID')
  const bytes = readFileSync(file)
  if (sha(bytes) !== expectedHash.toLowerCase())
    throw new Error('MANIFEST_SHA_MISMATCH')
  const rows = JSON.parse(bytes.toString('utf8'))
  if (!Array.isArray(rows) || !rows.length)
    throw new Error('MANIFEST_FORMAT_INVALID')
  const entries = new Map()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Object.keys(row).sort().join(',') !== 'path,sha256'
      || !safePath(row.path) || typeof row.sha256 !== 'string' || !hashPattern.test(row.sha256) || entries.has(row.path)) {
      throw new Error('MANIFEST_ENTRY_INVALID_OR_DUPLICATE')
    }
    entries.set(row.path, row.sha256.toLowerCase())
  }
  return { entries, sha256: sha(bytes) }
}

// Source verification always uses Git blobs, never mutable worktree files.
// Complete dependency-byte verification additionally requires an independently
// trusted manifest SHA. Neither mode grants deployment/platform approval.
export function verifyCloudFunctionPackage(directory, { sourceCommit, manifestPath, manifestSha256, repository = root } = {}) {
  const errors = []
  const complete = manifestPath !== undefined || manifestSha256 !== undefined
  const result = {
    ok: false,
    errors,
    fileCount: 0,
    sourceCommit: null,
    referenceManifestSha256: null,
    scope: complete ? 'git-source-and-full-manifest' : 'git-source-and-selected-dependency-versions',
    sourceMatchedGit: false,
    dependencyContentVerified: false,
    releaseApproved: false,
    approval: 'not-approved',
  }
  try {
    if (complete && sourceCommit === undefined)
      throw new Error('FULL_MANIFEST_REQUIRES_EXPLICIT_SOURCE_COMMIT')
    const baseline = reference(repository, sourceCommit)
    result.sourceCommit = baseline.sourceCommit
    const manifest = complete ? trustedManifest(manifestPath, manifestSha256) : undefined
    result.referenceManifestSha256 = manifest?.sha256 ?? null
    const candidate = path.resolve(directory)
    const files = inventory(candidate)
    result.fileCount = files.length
    const actual = new Set(files)
    for (const [file, bytes] of baseline.files) {
      if (!actual.has(file) || sha(readFileSync(path.join(candidate, file))) !== sha(bytes))
        errors.push(`Git source missing or different: ${file}`)
    }
    for (const file of files) {
      if (!baseline.files.has(file) && !file.startsWith('node_modules/'))
        errors.push(`Unapproved package file: ${file}`)
      if (/(?:^|\/)\.env(?:\.|$)|(?:^|\/)[^/]*\.log$|\.node$/i.test(file))
        errors.push(`Unexpected environment, log or native binary: ${file}`)
    }
    result.sourceMatchedGit = errors.length === 0
    if (manifest) {
      for (const file of files) {
        if (!manifest.entries.has(file))
          errors.push(`File absent from trusted manifest: ${file}`)
        else if (sha(readFileSync(path.join(candidate, file))) !== manifest.entries.get(file))
          errors.push(`Trusted manifest hash mismatch: ${file}`)
      }
      for (const file of manifest.entries.keys()) {
        if (!actual.has(file))
          errors.push(`Trusted manifest file missing: ${file}`)
      }
    }
    if (errors.length)
      return result
    const cloudPackage = JSON.parse(baseline.files.get('package.json').toString('utf8'))
    const setterPackage = JSON.parse(baseline.files.get('vendor/lodash-set/package.json').toString('utf8'))
    function contained(file) {
      const resolved = realpathSync(file)
      const relative = path.relative(candidate, resolved)
      if (relative.startsWith('..') || path.isAbsolute(relative))
        throw new Error('DEPENDENCY_RESOLVED_OUTSIDE_PACKAGE')
      return resolved
    }
    function version(requireFrom, name, expected) {
      try {
        const packageFile = contained(requireFrom.resolve(`${name}/package.json`))
        if (!expected)
          throw new Error('OUTSIDE_OR_UNPINNED')
        if (JSON.parse(readFileSync(packageFile, 'utf8')).version !== expected)
          errors.push(`Dependency version mismatch: ${name}`)
      }
      catch { errors.push(`Dependency missing or outside package: ${name}`) }
    }
    // createRequire.resolve reads paths/package JSON only. Never import or
    // execute candidate dependencies, even when hashes are unavailable/invalid.
    const requireFrom = createRequire(path.join(candidate, 'index.js'))
    for (const name of ['wx-server-sdk', 'jpeg-js', 'pngjs', 'cos-nodejs-sdk-v5'])
      version(requireFrom, name, cloudPackage.dependencies[name])
    const sdk = createRequire(contained(requireFrom.resolve('wx-server-sdk')))
    const node = createRequire(contained(sdk.resolve('@cloudbase/node-sdk')))
    const database = createRequire(contained(node.resolve('@cloudbase/database')))
    version(node, 'axios', cloudPackage.overrides['@cloudbase/node-sdk'].axios)
    version(database, 'lodash.unset', cloudPackage.overrides['@cloudbase/database']['lodash.unset'])
    version(database, 'lodash.set', setterPackage.version)
    version(createRequire(contained(database.resolve('lodash.set'))), 'lodash', setterPackage.dependencies.lodash)
    result.ok = errors.length === 0
    result.dependencyContentVerified = !!manifest && result.ok
  }
  catch (error) {
    errors.push(/^[A-Z][A-Z_]+$/.test(error.message) ? error.message : 'PACKAGE_INPUT_OR_DEPENDENCY_INVALID')
  }
  return result
}

// This seam materializes only committed source; tests never invoke npm/network.
export function prepareCloudFunctionSource(directory, { sourceCommit, repository = root } = {}) {
  const baseline = reference(repository, sourceCommit)
  const top = git(repository, ['rev-parse', '--show-toplevel']).toString().trim()
  const normalized = file => process.platform === 'win32' ? realpathSync(file).toLowerCase() : realpathSync(file)
  if (normalized(top) !== normalized(repository))
    throw new Error('PREPARE_REQUIRES_REPOSITORY_ROOT')
  if (git(repository, ['status', '--porcelain=v1', '--untracked-files=all', '--', ...sourcePaths]).length)
    throw new Error('CLOUD_SOURCE_WORKTREE_DIRTY')
  if (existsSync(directory))
    throw new Error('SOURCE_OUTPUT_MUST_BE_FRESH')
  mkdirSync(directory, { recursive: true })
  for (const [file, bytes] of baseline.files) {
    const target = path.join(directory, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, bytes, { flag: 'wx' })
  }
  return { sourceCommit: baseline.sourceCommit, fileCount: baseline.files.size, approval: 'not-approved' }
}

function prepare({ sourceCommit } = {}) {
  // Refuse related staged/unstaged/untracked changes before creating a run or
  // invoking npm. Unrelated docs WIP does not enter the deployment pathspec.
  const baseline = reference(root, sourceCommit)
  if (git(root, ['status', '--porcelain=v1', '--untracked-files=all', '--', ...sourcePaths]).length)
    throw new Error('CLOUD_SOURCE_WORKTREE_DIRTY')
  const npmCli = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
  if (!existsSync(npmCli))
    throw new Error('NPM_CLI_UNAVAILABLE')
  const plan = JSON.parse(git(root, ['show', `${baseline.sourceCommit}:cloudbase/community-deployment.json`]).toString('utf8'))
  if (plan.function?.name !== 'communityApi')
    throw new Error('DEPLOYMENT_FUNCTION_NAME_INVALID')
  const parent = path.join(root, 'output/cloud-deployment.local')
  mkdirSync(parent, { recursive: true })
  const run = mkdtempSync(path.join(parent, 'candidate-'))
  const install = path.join(run, 'install')
  const candidate = path.join(run, plan.function.name)
  prepareCloudFunctionSource(install, { sourceCommit: baseline.sourceCommit })
  const installed = spawnSync(process.execPath, [npmCli, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: install, stdio: 'inherit' })
  if (installed.error || installed.status !== 0)
    throw new Error('LOCKED_DEPENDENCY_INSTALL_FAILED')
  cpSync(install, candidate, { recursive: true, dereference: true })
  const verification = verifyCloudFunctionPackage(candidate, { sourceCommit: baseline.sourceCommit })
  if (!verification.ok)
    throw new Error('PREPARED_PACKAGE_VERIFICATION_FAILED')
  const manifest = inventory(candidate).map(file => ({ path: file, sha256: sha(readFileSync(path.join(candidate, file))) }))
  const manifestPath = path.join(run, 'package-manifest.json')
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)
  writeFileSync(manifestPath, manifestBytes, { flag: 'wx' })
  writeFileSync(path.join(run, 'cloudbaserc.local.json'), `${JSON.stringify({ functionRoot: '.', functions: [{ ...plan.function, dir: './communityApi' }] }, null, 2)}\n`, { flag: 'wx' })
  console.log(JSON.stringify({ candidate, configuration: path.join(run, 'cloudbaserc.local.json'), manifestPath, generatedManifestSha256: sha(manifestBytes), generatedManifestGrantsApproval: false, ...verification }, null, 2))
}

function options(args) {
  const result = {}
  const names = { '--source-commit': 'sourceCommit', '--manifest': 'manifestPath', '--manifest-sha256': 'manifestSha256' }
  for (let offset = 0; offset < args.length; offset += 2) {
    const name = Object.hasOwn(names, args[offset]) ? names[args[offset]] : undefined
    if (!name || !args[offset + 1] || Object.hasOwn(result, name))
      throw new Error('INVALID_ARGUMENTS')
    result[name] = args[offset + 1]
  }
  return result
}

function main() {
  const [command = 'prepare', ...args] = process.argv.slice(2)
  if (command === 'prepare') {
    const settings = options(args)
    if (settings.manifestPath !== undefined || settings.manifestSha256 !== undefined)
      throw new Error('INVALID_ARGUMENTS')
    prepare(settings)
  }
  else if (command === 'verify' && args[0] && !args[0].startsWith('--')) {
    const verification = verifyCloudFunctionPackage(args[0], options(args.slice(1)))
    console.log(JSON.stringify(verification, null, 2))
    if (!verification.ok)
      process.exitCode = 1
  }
  else if (command === 'verify-zip' && args.length === 1) {
    const verification = verifyCloudFunctionZip(args[0])
    console.log(JSON.stringify(verification, null, 2))
    if (!verification.ok)
      process.exitCode = 1
  }
  else {
    throw new Error('Usage: prepare [--source-commit SHA] | verify <directory> [--source-commit SHA] [--manifest file --manifest-sha256 SHA256] | verify-zip <deployment.zip>')
  }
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
