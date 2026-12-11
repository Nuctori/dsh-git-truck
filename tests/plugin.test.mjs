import test from 'node:test'
import assert from 'node:assert/strict'

import { apply, createRoutes, inject } from '../index.js'
import { PREPARE_PATH, STATE_PATH } from '../src/git-truck-server.js'

function fakeServer(ready) {
  const prepared = []
  return {
    prepared,
    state() {
      return { status: 'idle', origin: null, error: null, pid: null, startedAt: null }
    },
    async prepare(directory) {
      prepared.push(directory)
      if (ready) {
        return { status: 'ready', origin: 'http://localhost:3123', url: `http://localhost:3123/view?path=${encodeURIComponent(directory)}`, root: directory, kind: 'repo' }
      }
      return { status: 'failed', error: 'npx is not installed' }
    },
  }
}

/** Minimal Node request/response pair for a registered route handler. */
function exchange(method, url, body) {
  const chunks = body === undefined ? [] : [Buffer.from(body)]
  const request = {
    method,
    url,
    headers: {},
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
  const response = {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value
    },
    end(value) {
      if (typeof value === 'string') this.body += value
      this.ended = true
    },
  }
  return { request, response }
}

function json(response) {
  return JSON.parse(response.body)
}

test('prepare exposes an isolated adapted view while keeping the upstream open URL', async () => {
  const directory = process.platform === 'win32' ? 'E:\\repo' : '/tmp/repo'
  const opened = []
  const view = { open: async url => { opened.push(url); return 'http://127.0.0.1:9999/view?key=test' } }
  const routes = createRoutes(fakeServer(true), {}, view)
  const { request, response } = exchange('POST', PREPARE_PATH, JSON.stringify({path:directory}))
  await routes.prepare(request,response)
  assert.equal(json(response).viewUrl,'http://127.0.0.1:9999/view?key=test')
  assert.equal(opened[0],json(response).url)
})

test('the host plugin injects the web server and the connection fence', () => {
  assert.deepEqual(inject, ['webServer', 'connection'])
})

test('the state route reports the process without starting it', async () => {
  const server = fakeServer(true)
  const routes = createRoutes(server)
  const { request, response } = exchange('GET', STATE_PATH)
  await routes.state(request, response)
  assert.equal(response.statusCode, 200)
  assert.equal(json(response).status, 'idle')
  assert.equal(server.prepared.length, 0)
})

test('the state route answers 405 for a write', async () => {
  const routes = createRoutes(fakeServer(true))
  const { request, response } = exchange('POST', STATE_PATH)
  await routes.state(request, response)
  assert.equal(response.statusCode, 405)
  assert.equal(response.headers.allow, 'GET')
})

test('the prepare route refuses a relative path', async () => {
  const server = fakeServer(true)
  const routes = createRoutes(server)
  const { request, response } = exchange('POST', PREPARE_PATH, JSON.stringify({ path: 'relative/dir' }))
  await routes.prepare(request, response)
  assert.equal(response.statusCode, 400)
  assert.match(json(response).error, /absolute/i)
  assert.equal(server.prepared.length, 0)
})

test('the prepare route refuses a body that is not JSON', async () => {
  const routes = createRoutes(fakeServer(true))
  const { request, response } = exchange('POST', PREPARE_PATH, 'not json')
  await routes.prepare(request, response)
  assert.equal(response.statusCode, 400)
})

test('the prepare route answers with the ready URL for an absolute directory', async () => {
  const directory = process.platform === 'win32' ? 'E:\\repo' : '/tmp/repo'
  const server = fakeServer(true)
  const routes = createRoutes(server)
  const { request, response } = exchange('POST', PREPARE_PATH, JSON.stringify({ path: directory }))
  await routes.prepare(request, response)
  assert.equal(response.statusCode, 200)
  assert.equal(json(response).status, 'ready')
  assert.match(json(response).url, /\/view\?path=/)
  assert.deepEqual(server.prepared, [directory])
})

test('the prepare route reports a failed start with 503 and its reason', async () => {
  const directory = process.platform === 'win32' ? 'E:\\repo' : '/tmp/repo'
  const routes = createRoutes(fakeServer(false))
  const { request, response } = exchange('POST', PREPARE_PATH, JSON.stringify({ path: directory }))
  await routes.prepare(request, response)
  assert.equal(response.statusCode, 503)
  assert.match(json(response).error, /npx is not installed/)
})

test('a rejected peer never reaches the process manager', async () => {
  const routes = []
  const ctx = {
    effect(fn) {
      fn()
      return () => {}
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
    connection: {
      requestRejection() {
        return 403
      },
    },
  }
  apply(ctx, {})
  const prepare = routes.find(route => route.path === PREPARE_PATH)
  const directory = process.platform === 'win32' ? 'E:\\repo' : '/tmp/repo'
  const { request, response } = exchange('POST', PREPARE_PATH, JSON.stringify({ path: directory }))
  await prepare.handler(request, response)
  assert.equal(response.statusCode, 403)
  assert.equal(response.body, '')
})

test('apply still works when the composition has no connection service', () => {
  const routes = []
  const ctx = {
    effect(fn) {
      fn()
      return () => {}
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
  }
  apply(ctx, {})
  assert.equal(routes.length, 2)
})

test('apply registers both exact routes inside effects and tears the process down', () => {
  const routes = []
  const labels = []
  let teardown
  const ctx = {
    effect(fn, label) {
      labels.push(label)
      const dispose = fn()
      if (typeof dispose === 'function') teardown = dispose
      return dispose
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
  }
  apply(ctx, {})
  assert.deepEqual(
    routes.map(route => [route.kind, route.path]),
    [
      ['exact', STATE_PATH],
      ['exact', PREPARE_PATH],
    ],
  )
  assert.equal(typeof teardown, 'function')
  assert.ok(labels.includes('git-truck:process'))
  assert.ok(labels.some(label => label.includes(STATE_PATH)))
  assert.ok(labels.some(label => label.includes(PREPARE_PATH)))

  // Disposal must reach the process manager and leave a readable idle state.
  teardown()
  const state = routes.find(route => route.path === STATE_PATH)
  const probe = exchange('GET', STATE_PATH)
  state.handler(probe.request, probe.response)
  assert.equal(probe.response.statusCode, 200)
  assert.equal(JSON.parse(probe.response.body).status, 'idle')
  // A second disposal is harmless.
  teardown()
})
