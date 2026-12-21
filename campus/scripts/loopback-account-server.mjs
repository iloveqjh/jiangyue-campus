import { Buffer } from 'node:buffer'
import { createServer } from 'node:http'

export const studentActions = [
  'activateStudentAccount',
  'loginStudentAccount',
  'restoreStudentWechatSession',
  'getStudentAccountSession',
  'logoutStudentAccount',
  'changeStudentPassword',
  'resetStudentPassword',
  'getMyBinding',
  'getMyTimetable',
  'unbindMe',
]

function reply(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(payload))
}

export function createLoopbackAccountServer(actions, handleAccount) {
  const allowed = new Set(actions)
  return createServer(async (request, response) => {
    const authority = `127.0.0.1:${request.socket.localPort}`
    if (request.headers.host !== authority || request.url !== '/campus-account') {
      response.writeHead(404).end()
      return
    }
    const origin = request.headers.origin
    if (origin !== undefined && origin !== `http://${authority}`) {
      response.writeHead(403).end()
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { Allow: 'POST' }).end()
      return
    }
    if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      response.writeHead(415).end()
      return
    }
    try {
      const chunks = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > 4096) {
          response.writeHead(413).end()
          return
        }
        chunks.push(chunk)
      }
      const event = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (!allowed.has(event?.action)) {
        response.writeHead(404).end()
        return
      }
      reply(response, 200, await handleAccount(event))
    }
    catch {
      reply(response, 400, { ok: false, error: { code: 'INVALID_INPUT', message: '请求格式有误。' } })
    }
  })
}
