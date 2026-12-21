// Run after reviewing and staging one logical change. No background hooks, no inferred paths.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const branch = 'contrib/checkpoint'
const ref = `refs/heads/${branch}`
const remotes = new Set(['https://github.com/iloveqjh/jiangyue-campus.git', 'git@github.com:iloveqjh/jiangyue-campus.git'])
const root = fileURLToPath(new URL('..', import.meta.url))
const privateFile = /(?:^|\/)(?:\.env(?:\..*)?|node_modules|dist|output|AcademicHandoff|StudentLoginLocal|project(?:\.private)?\.config\.json|(?:owner|online|roster|initial-[^/]+)\.json)(?:\/|$)|\.(?:sqlite[^/]*|db(?:-.*)?|dpapi|pem|key|pfx|p12|xls[xm]?|csv|tsv|zip|bundle|log|private\.json)$/i
const credential = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-|AKID)[\w-]{20,}/i

function git(...args) {
  return execFileSync('git', ['--no-replace-objects', '-c', 'core.quotePath=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  })
}

function validateChange(run, range) {
  const diff = (...flags) => run('diff', '--no-ext-diff', '--no-textconv', '--no-renames', ...flags, ...range, '--')
  const names = diff('--name-only', '-z').split('\0').filter(Boolean)
  if (!names.length)
    throw new Error('没有待提交的变化。')
  for (const name of names) {
    if ((name !== '.env.example' && privateFile.test(name)) || /[\r\n\t]/.test(name))
      throw new Error('包含本机配置、私有数据或归档，已停止。请复核文件清单。')
  }
  diff('--check')
  const patch = diff('--unified=0')
  if (patch.split('\n').some(line => line.startsWith('+') && !line.startsWith('+++ ') && credential.test(line)))
    throw new Error('新增内容疑似包含密钥，已停止。请在本机检查。')
  if (diff('--numstat', '-z').split('\0').some(row => row.startsWith('-\t-\t') && !/^src\/(?:static|pages\/[^/]+\/static)\/.*\.(?:png|jpe?g|webp)$/i.test(row.slice(4))))
    throw new Error('包含未归类的二进制文件，请单独核对来源和用途。')
  return names.sort()
}

function publish(run, head, base) {
  const readRemote = () => run('ls-remote', '--exit-code', '--refs', 'origin', ref).trim().split(/\s+/)[0]
  const remote = readRemote()
  if (remote === head)
    return
  if (remote !== base)
    throw new Error('远端已变化，请先核对提交历史。')
  run('push', '--porcelain', '--no-follow-tags', 'origin', `${head}:${ref}`)
  if (readRemote() !== head)
    throw new Error('推送后远端提交不一致。')
}

export function checkpoint(args, run = git) {
  const [command, ...paths] = args
  if (run('branch', '--show-current').trim() !== branch)
    throw new Error('只允许江粤校园 2.0 集成分支。')
  const remote = run('remote', 'get-url', '--all', 'origin').trim()
  if (!remotes.has(remote) || run('remote', 'get-url', '--push', '--all', 'origin').trim() !== remote)
    throw new Error('请核对私有仓库 origin 的拉取和推送地址。')

  const before = run('rev-parse', 'HEAD').trim()
  let head = before
  let parent
  if (command === '--sync') {
    if (paths.length !== 1 || paths[0] !== head)
      throw new Error('补传必须指定当前 HEAD 的完整提交号。')
    const parents = run('show', '-s', '--format=%P', head).trim().split(' ')
    if (parents.length !== 1 || !parents[0])
      throw new Error('补传只支持普通单次提交。')
    parent = parents[0]
    validateChange(run, [parent, head])
  }
  else {
    if (!command?.trim() || (command.startsWith('-') && command !== '--check') || !paths.length)
      throw new Error('用法：pnpm checkpoint "提交说明" 文件路径…  或  pnpm checkpoint --sync 完整提交号')
    const tree = run('write-tree').trim()
    const staged = validateChange(run, ['--cached'])
    if (JSON.stringify(paths.sort()) !== JSON.stringify(staged))
      throw new Error('传入路径和暂存清单不一致。请按仓库根目录列出所有路径。')
    if (command === '--check')
      return { staged, published: false }
    if (run('rev-parse', `refs/remotes/origin/${branch}`).trim() !== before)
      throw new Error('本机有未同步提交，请先核对上游。')
    if (run('write-tree').trim() !== tree || run('rev-parse', 'HEAD').trim() !== before)
      throw new Error('验证期间暂存区或 HEAD 已改变。')
    run('commit', '-m', command)
    head = run('rev-parse', 'HEAD').trim()
    parent = before
    if (run('show', '-s', '--format=%P %T', head).trim() !== `${parent} ${tree}`)
      throw new Error('提交树或父提交已改变，保留本机提交，未推送。')
  }
  try {
    publish(run, head, parent)
  }
  catch (error) {
    throw new Error(`Git 已保存，GitHub 尚未核实。先核对远端，重试用 pnpm checkpoint --sync ${head}`, { cause: error })
  }
  return { branch, head, published: true }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(checkpoint(process.argv.slice(2)))
  }
  catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
