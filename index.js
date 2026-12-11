/**
 * Host half of the Git Truck bundle.
 *
 * Owns the git-truck child process for the whole Host and answers the two
 * same-origin routes the Sidebar panel calls: one returns the current process
 * state, the other prepares a server for a Session's project directory.
 */
import path from 'node:path'
import { ResponsiveView } from './src/responsive-view.js'

import { GitTruckServer, PREPARE_PATH, STATE_PATH } from './src/git-truck-server.js'

/**
 * The Host services this plugin must have before it may activate. `connection`
 * is the browser trust fence its routes answer through, matching the shipped
 * route owners.
 */
export const inject = ['webServer', 'connection']

const BODY_LIMIT = 64 * 1024

/**
 * Read settings from the plugin row without letting a bad value break boot.
 * @param config - the `config` mapping of this row.
 */
function settingsOf(config) {
  const source = config !== null && typeof config === 'object' ? config : {}
  const command = typeof source.command === 'string' && source.command.trim() !== '' ? source.command.trim() : 'npx'
  const version = typeof source.version === 'string' && /^\d+(\.\d+)*$/.test(source.version) ? source.version : '5'
  const startupTimeoutMs = Number.isFinite(source.startupTimeoutMs)
    ? Math.max(1_000, source.startupTimeoutMs)
    : 600_000
  const idleMinutes = Number.isFinite(source.idleMinutes) ? Math.max(0, source.idleMinutes) : 30
  return { command, version, startupTimeoutMs, idleMs: Math.round(idleMinutes * 60_000) }
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload)
  response.statusCode = status
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.setHeader('cache-control', 'no-store')
  response.end(body)
}

function methodNotAllowed(response, allowed) {
  response.statusCode = 405
  response.setHeader('allow', allowed)
  response.end()
}

/**
 * Read a small JSON request body.
 * @param request - the Node request stream.
 * @returns the parsed value; `undefined` when the body is unreadable or too large.
 */
async function readJsonBody(request) {
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > BODY_LIMIT) return undefined
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

/**
 * Build the two route handlers over one process manager.
 * @param server - the git-truck process manager.
 * @param settings - resolved bundle settings, echoed by the state route.
 * @returns the handlers registered on `ctx.webServer`.
 */
export function createRoutes(server, settings = {}, view) {
  return {
    /** Report the manager's state; never starts a process. */
    state(request, response) {
      if (request.method !== 'GET') {
        methodNotAllowed(response, 'GET')
        return
      }
      sendJson(response, 200, { ...server.state(), command: settings.command, version: settings.version })
    },

    /** Ensure a server is running and answer with this directory's page. */
    async prepare(request, response) {
      if (request.method !== 'POST') {
        methodNotAllowed(response, 'POST')
        return
      }
      const body = await readJsonBody(request)
      if (body === undefined || body === null || typeof body !== 'object') {
        sendJson(response, 400, { status: 'failed', error: 'Expected a JSON body with a string "path".' })
        return
      }
      const directory = typeof body.path === 'string' ? body.path.trim() : ''
      if (directory === '' || !path.isAbsolute(directory)) {
        sendJson(response, 400, { status: 'failed', error: 'The "path" must be an absolute directory.' })
        return
      }
      try {
        const result = await server.prepare(directory)
        if (result.status === 'ready' && view) result.viewUrl = await view.open(result.url)
        sendJson(response, result.status === 'ready' ? 200 : 503, result)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        sendJson(response, 500, { status: 'failed', error: message })
      }
    },
  }
}

/**
 * Apply the bundle: one process manager, two routes, one teardown.
 * @param ctx - the plugin context.
 * @param config - this row's config mapping.
 */
export function apply(ctx, config) {
  const settings = settingsOf(config)
  const server = new GitTruckServer({
    command: settings.command,
    version: settings.version,
    timeoutMs: settings.startupTimeoutMs,
    idleMs: settings.idleMs,
  })
  const view = new ResponsiveView()
  const routes = createRoutes(server, settings, view)

  ctx.effect(
    () => () => {
      server.stop('plugin disposed')
      return view.close()
    },
    'git-truck:process',
  )

  /**
   * Answer an unauthenticated or untrusted request before it reaches us.
   * Read through Reflect like the shipped route owners do, so a composition
   * without the browser connection service degrades to "no fence" instead of
   * failing the service lookup.
   * @returns true when the request was rejected.
   */
  const rejected = (request, response) => {
    const connection = Reflect.get(ctx, 'connection')
    if (connection === undefined || connection === null || typeof connection.requestRejection !== 'function') {
      return false
    }
    const rejection = connection.requestRejection(request)
    if (rejection === undefined) return false
    response.statusCode = rejection
    response.end()
    return true
  }

  const guarded = (handler) => (request, response) => {
    if (rejected(request, response)) return
    return handler(request, response)
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: STATE_PATH,
        handler: guarded(routes.state),
      }),
    `git-truck: GET ${STATE_PATH}`,
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: PREPARE_PATH,
        handler: guarded(routes.prepare),
      }),
    `git-truck: POST ${PREPARE_PATH}`,
  )
}
