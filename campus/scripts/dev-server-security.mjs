const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

function localUrl(value) {
  try {
    const url = new URL(value)
    return loopbackHosts.has(url.hostname) ? url : undefined
  }
  catch {
    return undefined
  }
}

/** Keep the legacy uni-app dev toolchain accessible only to this computer. */
export function localDevServerSecurity() {
  return {
    name: 'campus-local-dev-security',
    apply: 'serve',
    enforce: 'pre',
    config(config) {
      return {
        server: {
          host: config.server?.host ?? '127.0.0.1',
          cors: config.server?.cors ?? false,
        },
      }
    },
    configResolved(config) {
      // Vite 5 has no patch for the 2026 Windows/path advisories. Do not offer
      // LAN access with this toolchain; use a production H5 build for sharing.
      if (!loopbackHosts.has(config.server.host)) {
        throw new Error('此开发服务仅允许 localhost/127.0.0.1/::1；共享预览请使用 H5 生产构建。')
      }
      if (config.server.cors !== false) {
        throw new Error('此开发服务必须禁用跨源 CORS。')
      }
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const target = localUrl(`http://${request.headers.host || ''}`)
        const originHeader = request.headers.origin
        const origin = typeof originHeader === 'string' ? localUrl(originHeader) : undefined
        if (!target || (originHeader && (!origin || origin.host !== target.host))) {
          response.statusCode = 403
          response.end('Development server access denied')
          return
        }
        // Vite bundles launch-editor; overriding its npm dependency cannot fix
        // the Windows UNC advisory. This project does not need this endpoint.
        const path = request.url?.split('?')[0]
        if (path === '/__open-in-editor' || path?.startsWith('/__open-in-editor/')) {
          response.statusCode = 404
          response.end('Not found')
          return
        }
        next()
      })
    },
  }
}
