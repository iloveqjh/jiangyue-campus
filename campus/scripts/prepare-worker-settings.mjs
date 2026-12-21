import { spawnSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))

export function createWorkerSettings(environment, functionName, triggerName) {
  if (![environment, functionName, triggerName].every(value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value)))
    throw new Error('Explicit valid environment, function and trigger names are required')
  const secret = randomBytes(32).toString('hex')
  const authorization = createHmac('sha256', secret).update(JSON.stringify([environment, functionName, triggerName])).digest('hex')
  return { warning: 'PRIVATE. Never commit, print, put in client code, or paste into chat. Both activation flags remain off.', environmentVariables: { COMMUNITY_WORKER_ENABLED: '0', COMMUNITY_WORKER_INTERNAL_ONLY_CONFIRMED: '0', COMMUNITY_INTERNAL_ENV_ID: environment, COMMUNITY_WORKER_FUNCTION_NAME: functionName, COMMUNITY_WORKER_TRIGGER_NAME: triggerName, COMMUNITY_WORKER_SECRET: secret }, trigger: { enabled: false, CustomArgument: JSON.stringify({ authorization }) } }
}

function main() {
  const [environment, functionName, triggerName, targetFile] = process.argv.slice(2)
  if (!targetFile)
    throw new Error('Usage: node scripts/prepare-worker-settings.mjs <env> <worker> <trigger> <output/worker-private/NEW-file.json>')
  const target = path.resolve(root, targetFile)
  const relative = path.relative(path.join(root, 'output/worker-private'), target)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || lstatSync(target, { throwIfNoEntry: false }))
    throw new Error('Use a NEW file inside the ignored project output directory')
  const relativeTarget = path.relative(root, target)
  const ignored = spawnSync('git', ['-C', root, 'check-ignore', '--no-index', '--quiet', '--', relativeTarget], { stdio: 'pipe' })
  const tracked = spawnSync('git', ['-C', root, 'ls-files', '--error-unmatch', '--', relativeTarget], { stdio: 'pipe' })
  // A previously tracked but locally deleted filename remains unsafe even if
  // an ignore rule now matches it. Never recreate it with private credentials.
  if (ignored.status !== 0 || tracked.status !== 1)
    throw new Error('Output must be ignored and absent from the Git index')
  const physicalRoot = realpathSync(root)
  let directory = root
  for (const part of path.relative(root, path.dirname(target)).split(path.sep)) {
    directory = path.join(directory, part)
    const entry = lstatSync(directory, { throwIfNoEntry: false })
    if (entry && (entry.isSymbolicLink() || !entry.isDirectory()))
      throw new Error('Private output directory must not contain symbolic links or junctions')
    if (!entry)
      mkdirSync(directory)
    const physicalDirectory = realpathSync(directory)
    const expected = path.join(physicalRoot, path.relative(root, directory))
    if (path.relative(expected, physicalDirectory) !== '')
      throw new Error('Private output directory escaped its physical boundary')
  }
  const settings = createWorkerSettings(environment, functionName, triggerName)
  writeFileSync(target, `${JSON.stringify(settings, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
  console.log('Private worker settings saved locally; all activation flags remain off.')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  }
  catch {
    console.error('Worker settings were not generated. Check explicit names and a new output path; no values printed.')
    process.exitCode = 1
  }
}
