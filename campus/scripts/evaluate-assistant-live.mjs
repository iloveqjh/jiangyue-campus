import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { createApi } from '../cloudfunctions/communityApi/lib/api.js'
import { createDeepSeekCompletion } from '../cloudfunctions/communityApi/lib/campus-assistant.js'
import { memoryDb } from '../cloudfunctions/communityApi/test-support/memory-db.js'
import '../tests/helpers/app-loader.mjs'

const { askCampusAgent, resolveAgentReply } = await import('../src/pages/assistant/agent.ts')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const questions = ['拾光服务点在哪？', '西区那个呢？', '青灯书角能借充电宝吗？']
const fixtureUrl = new URL('./data/assistant-demo.json', import.meta.url)
const bookSHA256 = '055f46def4deebea558c10e21a41b5502d222127cff46edd04b5b1f7b6855307'

function parseObject(value) {
  try {
    return JSON.parse(value)
  }
  catch { return null }
}

async function readCredential() {
  if (process.stdin.isTTY)
    throw new Error('credential')
  const chunks = []
  let size = 0
  try {
    for await (const chunk of process.stdin) {
      chunks.push(chunk)
      size += chunk.length
      if (size > 520)
        throw new Error('credential')
    }
    const bytes = Buffer.concat(chunks)
    const key = bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/\r?\n$/, '')
    bytes.fill(0)
    if (!/^[\w.-]{8,512}$/.test(key))
      throw new Error('credential')
    return key
  }
  finally {
    for (const chunk of chunks) chunk.fill(0)
  }
}

async function persist(file, report, key) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`)
  let content = JSON.stringify(report, null, 2)
  if (key)
    content = content.replaceAll(key, '[redacted]')
  await mkdir(path.dirname(file), { recursive: true })
  try {
    await writeFile(temp, `${content}\n`, { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  }
  finally {
    await rm(temp, { force: true })
  }
}

function syntheticResponse(payload) {
  const { question } = JSON.parse(payload.messages[1].content)
  const i = questions.indexOf(question)
  const terms = [['拾光服务点'], ['西区'], ['青灯书角', '充电宝']][i]
  const returned = payload.messages.find(message => message.role === 'tool')
  if (!returned) {
    const call = { id: `synthetic_${i}`, type: 'function', function: { name: 'search_campus_materials', arguments: JSON.stringify({ terms }) } }
    return { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', tool_calls: [call] } }] }
  }
  const rows = JSON.parse(returned.content)
  const passages = rows.filter(p => p.label === '服务点位置').map(p => p.n)
  const selection = i === 2 ? { mode: 'missing', passages: [] } : { mode: i === 0 ? 'clarify' : 'answer', passages }
  return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(selection) } }] }
}

function tokenUsage(usage) {
  if (!usage || typeof usage !== 'object')
    return null
  const numbers = {}
  for (const field of ['prompt_tokens', 'completion_tokens', 'total_tokens', 'prompt_cache_hit_tokens', 'prompt_cache_miss_tokens']) {
    if (Number.isSafeInteger(usage[field]))
      numbers[field] = usage[field]
  }
  if (Number.isSafeInteger(usage.completion_tokens_details?.reasoning_tokens))
    numbers.reasoning_tokens = usage.completion_tokens_details.reasoning_tokens
  return numbers
}

function recordChoice(call, response) {
  const choice = response?.choices?.[0]
  call.returnedModel = /^[\w.-]{1,100}$/.test(response?.model || '') ? response.model : null
  call.usage = tokenUsage(response?.usage)
  call.finishReason = ['stop', 'length', 'tool_calls', 'content_filter', 'insufficient_system_resource', 'aborted'].includes(choice?.finish_reason) ? choice.finish_reason : 'unknown'
  if (call.stage === 'search') {
    const fn = choice?.message?.tool_calls?.[0]?.function
    call.tool = fn?.name === 'search_campus_materials' ? fn.name : null
    const terms = parseObject(fn?.arguments)?.terms
    call.terms = Array.isArray(terms) ? terms.filter(t => typeof t === 'string' && t.length <= 40).slice(0, 6) : null
  }
  else {
    const selected = parseObject(choice?.message?.content)
    call.selection = selected && {
      mode: ['answer', 'clarify', 'missing'].includes(selected.mode) ? selected.mode : 'unknown',
      passages: Array.isArray(selected.passages) ? selected.passages.filter(Number.isSafeInteger).slice(0, 4) : null,
    }
  }
}

function grade(turnIndex, mode, answer, citations) {
  const ids = citations.map(source => source.sourceId)
  if (turnIndex === 0)
    return mode === 'clarify' && ids.length === 2 && ids.includes('dock-e') && ids.includes('dock-w')
  if (turnIndex === 1)
    return mode === 'answer' && ids.length === 1 && ids[0] === 'dock-w' && /望月楼\s*307\s*室/.test(answer)
  return mode === 'missing' && !ids.length
}

async function main() {
  const [mode, output, ...extra] = process.argv.slice(2)
  if (!['--dry-run', '--live'].includes(mode) || !output || extra.length || path.extname(output).toLowerCase() !== '.json')
    throw new Error('usage')
  const file = path.resolve(output)
  const live = mode === '--live'
  const bytes = await readFile(fixtureUrl)
  if (createHash('sha256').update(bytes).digest('hex') !== bookSHA256)
    throw new Error('fixture')
  const book = JSON.parse(bytes.toString('utf8'))
  const when = new Date(book.clock)
  const db = memoryDb()
  for (const row of book.sources) {
    const notice = row.id === 'star'
    const content = notice
      ? { title: row.title, category: 'other', summary: row.body, verificationStatus: 'verified', deadline: '2026-10-15T17:00:00+08:00' }
      : { name: row.title, category: row.category, summary: row.section, dataStatus: 'verified', sections: [{ title: row.section, text: row.body }] }
    await db.set('materials', row.id, {
      kind: notice ? 'affair' : 'service',
      state: 'published',
      applicableTo: row.campus,
      revision: 1,
      createdAt: when.getTime(),
      updatedAt: when.getTime(),
      content: { ...content, aliases: row.aliases, source: '独立评测虚构原文', verifiedAt: '2026-11-28' },
    })
  }
  const report = {
    mode: live ? 'live' : 'dry-run',
    status: 'running',
    stoppedReason: null,
    requestedModel: 'deepseek-flash',
    dataOrigin: '五份冻结合成原文，无真实学生资料',
    evaluationClock: book.clock,
    bookSHA256,
    startedAt: new Date().toISOString(),
    callCount: 0,
    networkCalls: 0,
    calls: [],
    turns: [],
    originals: book.sources.map(s => ({ id: s.id, title: s.title, scope: s.campus, revision: 1, body: s.body })),
  }
  let key = ''
  let current = 0
  try {
    // Persist the output destination before permitting a billable request.
    await persist(file, report, '')
    if (live)
      key = await readCredential()
    const send = async (url, init) => {
      if (report.stoppedReason || report.callCount >= 6 || url !== 'https://api.deepseek.com/chat/completions')
        throw new Error('limit')
      const payload = JSON.parse(init.body)
      const toolMessage = payload.messages.find(m => m.role === 'tool')
      const call = { sequence: ++report.callCount, turn: current + 1, stage: toolMessage ? 'select' : 'search', httpStatus: null, elapsedMs: 0 }
      if (toolMessage)
        call.candidates = JSON.parse(toolMessage.content)
      report.calls.push(call)
      const started = performance.now()
      try {
        let response
        if (live) {
          report.networkCalls++
          const http = await fetch(url, init)
          call.httpStatus = http.status
          if (!http.ok) {
            report.stoppedReason = `http_${http.status}`
            return { ok: false }
          }
          response = await http.json()
        }
        else {
          response = syntheticResponse(payload)
        }
        recordChoice(call, response)
        return { ok: true, json: async () => response }
      }
      catch (error) {
        report.stoppedReason = ['AbortError', 'TimeoutError'].includes(error?.name) ? 'provider_timeout' : 'transport_or_response_error'
        throw new Error('transport')
      }
      finally {
        call.elapsedMs = Math.round(performance.now() - started)
        try {
          await persist(file, report, key)
        }
        catch {
          report.stoppedReason ||= 'evidence_write_error'
        }
      }
    }
    const complete = createDeepSeekCompletion({ CAMPUS_ASSISTANT_MODEL_ENABLED: '1', DEEPSEEK_API_KEY: live ? key : 'dry-run-synthetic' }, send)
    const api = createApi(db, { now: () => when.getTime(), assistantAgentCompletion: complete, assistantApprovedSources: new Map(book.sources.map(s => [s.id, 1])) })
    const actor = 'synthetic-three-turn-trial'
    async function directory() {
      const response = await api({ action: 'listMaterials', input: { materialSchema: 2, limit: 20 } }, actor)
      if (!response.ok || response.data.items.length !== 5)
        throw new Error('directory')
      return response.data.items
    }
    let previous
    for (const [i, question] of questions.entries()) {
      current = i
      const started = performance.now()
      const startCalls = report.callCount
      const local = createCampusTurnAnswerer(await directory())(question, when, previous)
      let server
      const reply = await askCampusAgent(async (action, input) => {
        server = await api({ action, input }, actor)
        return server
      }, question, previous, local.sources.length > 0)
      const agent = reply && resolveAgentReply(reply, await directory(), when)
      const answer = agent ?? local
      const sources = answer.sources.map(source => ({ id: source.sourceId, title: source.title, scope: source.metadata, revision: 1 }))
      const visibleSources = reply?.mode === 'missing' && !sources.length ? local.sources.map(s => s.sourceId) : sources.map(s => s.id)
      const effectiveMode = agent ? reply.mode : 'lookup'
      report.turns.push({
        question,
        previous: previous ?? null,
        serverMode: server?.data?.mode ?? (server ? 'api_error' : 'local_only'),
        effectiveMode,
        passed: grade(i, effectiveMode, answer.text, answer.sources),
        text: answer.text,
        sources,
        visibleSources,
        localText: local.text,
        localSources: local.sources.map(s => s.sourceId),
        evidence: report.originals.filter(s => visibleSources.includes(s.id)),
        calls: report.callCount - startCalls,
        elapsedMs: Math.round(performance.now() - started),
      })
      await persist(file, report, key)
      if (report.stoppedReason)
        break
      previous = sources.length || reply?.mode === 'clarify' ? { question, sourceIds: sources.map(s => s.id) } : undefined
    }
    report.status = report.stoppedReason ? 'stopped' : 'completed'
  }
  catch (error) {
    report.status = 'stopped'
    report.stoppedReason ||= error?.message === 'credential' ? 'invalid_or_missing_stdin_key' : 'runner_error'
  }
  finally {
    report.finishedAt = new Date().toISOString()
    await persist(file, report, key)
    key = ''
  }
  console.log(JSON.stringify({ mode: report.mode, status: report.status, stoppedReason: report.stoppedReason, callCount: report.callCount, networkCalls: report.networkCalls, passed: report.turns.filter(t => t.passed).length }))
  if (report.status !== 'completed' || report.turns.length !== questions.length || !report.turns.every(turn => turn.passed))
    process.exitCode = 1
}

main().catch(() => {
  console.error('试跑未启动或证据无法保存，请核对模式、冻结资料和输出 JSON 路径。')
  process.exitCode = 1
})
