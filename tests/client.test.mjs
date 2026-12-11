import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientFile = path.join(here, '..', 'client.js')

function loadModule() {
  const source = fs.readFileSync(clientFile, 'utf8')
  let definition
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(candidate) {
          definition = candidate
        },
      },
    },
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    URL,
  }
  vm.runInNewContext(source, sandbox, { filename: clientFile })
  assert.ok(definition, 'client.js must register itself through window.__ModuleLoader__.load')
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children }
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}]
    },
    useEffect() {},
    useRef(value) {
      return { current: value }
    },
    useCallback(fn) {
      return fn
    },
    useMemo(fn) {
      return fn()
    },
  }
  const module = definition.factory(name => {
    assert.equal(name, 'react')
    return React
  })
  return { definition, module, React }
}

function fakeContext() {
  const registrations = []
  const tabTypes = []
  const localeDictionaries = []
  const openedTabs = []
  const fullscreen = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    on() {
      return () => {}
    },
    locale: {
      register(namespace, locale, dict) {
        localeDictionaries.push({ namespace, locale, dict })
        return () => {}
      },
      bind() {
        return key => key
      },
    },
    slots: {
      inject(name, callback) {
        callback()
        registrations.push({ injected: name })
        return () => {}
      },
      register(options, Component) {
        registrations.push({ options, Component })
        return () => {}
      },
    },
    sidebarRightTabs: {
      register(definition) {
        tabTypes.push(definition)
        return () => {}
      },
    },
    sidebarRight: {
      openTab(kind) {
        openedTabs.push(kind)
      },
      commandTarget(element) {
        return element === undefined ? undefined : { element }
      },
      toggleFullscreen(target) {
        fullscreen.push(target)
      },
    },
  }
  return { ctx, registrations, tabTypes, localeDictionaries, openedTabs, fullscreen }
}

const PACKAGE = '@local/dsh-git-truck'

test('the client module registers under the package id', () => {
  const { definition } = loadModule()
  assert.equal(definition.id, PACKAGE)
})

test('the module declares the client services it needs', () => {
  const { module } = loadModule()
  for (const service of ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight']) {
    assert.ok(module.inject.includes(service), `inject must include ${service}`)
  }
})

test('exactly one git-truck tab type with a guide entry', () => {
  const { module } = loadModule()
  const { ctx, tabTypes } = fakeContext()
  module.apply(ctx)
  assert.equal(tabTypes.length, 1)
  const [type] = tabTypes
  assert.equal(type.kind, 'git-truck')
  assert.equal(type.id, PACKAGE)
  assert.equal(typeof type.title, 'function')
  assert.equal(typeof type.title(), 'string')
  assert.equal(type.guide.length, 1)
  assert.equal(typeof type.guide[0].title(), 'string')
})

test('the body occupies the right sidebar pane seat under the type id', () => {
  const { module } = loadModule()
  const { ctx, registrations } = fakeContext()
  module.apply(ctx)
  const body = registrations.find(entry => entry.options?.name === 'sidebar.right.pane.tab')
  assert.ok(body, 'a sidebar.right.pane.tab registration is required')
  assert.equal(body.options.key, PACKAGE)
  assert.equal(typeof body.Component, 'function')
})

test('the body reads the working directory from the standard scope props', () => {
  const { module } = loadModule()
  const { ctx, registrations } = fakeContext()
  module.apply(ctx)
  const body = registrations.find(entry => entry.options?.name === 'sidebar.right.pane.tab')
  // This seat is session-scoped: the framework supplies sessionId and
  // useSessions, so the registration needs no inject factory.
  assert.equal(body.options.inject, undefined)
  const sessions = { byId: { 'session-7': { cwd: 'E:\\project' } } }
  const element = body.Component({ sessionId: 'session-7', useSessions: selector => selector(sessions) })
  assert.equal(element.props.cwd, 'E:\\project')
})

test('the body survives a composition that does not supply useSessions', () => {
  const { module } = loadModule()
  const { ctx, registrations } = fakeContext()
  module.apply(ctx)
  const body = registrations.find(entry => entry.options?.name === 'sidebar.right.pane.tab')
  const element = body.Component({ sessionId: 'session-7' })
  assert.equal(element.props.cwd, undefined)
})

test('a session header utility opens the tab', () => {
  const { module, React } = loadModule()
  const { ctx, registrations, openedTabs } = fakeContext()
  module.apply(ctx)
  const button = registrations.find(entry => entry.options?.name === 'conversation.session.header.utilities')
  assert.ok(button, 'a header utility registration is required')
  const element = button.Component({ sessionId: 'session-1' })
  assert.equal(element.type, 'button')
  element.props.onClick()
  assert.deepEqual(openedTabs, ['git-truck'])
})

test('visible copy comes from the locale service', () => {
  const { module } = loadModule()
  const { ctx, localeDictionaries } = fakeContext()
  module.apply(ctx)
  assert.ok(localeDictionaries.length >= 1)
  for (const entry of localeDictionaries) {
    assert.equal(typeof entry.namespace, 'string')
    assert.equal(typeof entry.locale, 'string')
    assert.equal(typeof entry.dict, 'object')
  }
})

test('loadPanel asks the host to prepare a server for the session directory', async () => {
  const { module } = loadModule()
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return {
      ok: true,
      status: 200,
      async json() {
        return { status: 'ready', origin: 'http://localhost:3123', url: 'http://localhost:3123/view?path=x' }
      },
    }
  }
  const result = await module.__testing.loadPanel(fetchImpl, 'E:\\project')
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /\/dsh-git-truck\/prepare$/)
  assert.equal(calls[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(calls[0].init.body), { path: 'E:\\project' })
  // The module runs in another realm, so compare the fields rather than the object identity.
  assert.equal(result.status, 'ready')
  assert.equal(result.url, 'http://localhost:3123/view?path=x')
  assert.equal(result.origin, 'http://localhost:3123')
})

test('loadPanel reports a missing directory without calling the host', async () => {
  const { module } = loadModule()
  const fetchImpl = async () => {
    throw new Error('must not be called')
  }
  const result = await module.__testing.loadPanel(fetchImpl, '')
  assert.equal(result.status, 'no-cwd')
})

test('loadPanel surfaces a host failure with its reason', async () => {
  const { module } = loadModule()
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    async json() {
      return { status: 'failed', error: 'npx is not installed' }
    },
  })
  const result = await module.__testing.loadPanel(fetchImpl, 'E:\\project')
  assert.equal(result.status, 'failed')
  assert.match(result.error, /npx is not installed/)
})

test('loadPanel reads the failure reason from an error response body', async () => {
  const { module } = loadModule()
  const fetchImpl = async () => ({
    ok: false,
    status: 503,
    async json() {
      return { status: 'failed', error: 'Could not start Git Truck: spawn npx ENOENT' }
    },
  })
  const result = await module.__testing.loadPanel(fetchImpl, 'E:\\project')
  assert.equal(result.status, 'failed')
  assert.match(result.error, /spawn npx ENOENT/)
})

test('the panel can ask the right sidebar for fullscreen', () => {
  const { module } = loadModule()
  const { ctx, fullscreen } = fakeContext()
  module.apply(ctx)
  const element = { marker: 'toolbar-button' }
  const accepted = module.__testing.toggleFullscreen(element)
  assert.equal(accepted, true)
  assert.equal(fullscreen.length, 1)
  assert.equal(fullscreen[0].element, element)
})

function collectStrings(element, found = []) {
  if (element === null || element === undefined) return found
  if (typeof element === 'string' || typeof element === 'number') {
    found.push(String(element))
    return found
  }
  if (Array.isArray(element)) {
    for (const child of element) collectStrings(child, found)
    return found
  }
  if (typeof element === 'object' && element.children !== undefined) {
    collectStrings(element.children, found)
  }
  return found
}

function collectButtons(element, found = []) {
  if (element === null || element === undefined || typeof element !== 'object') return found
  if (Array.isArray(element)) {
    for (const child of element) collectButtons(child, found)
    return found
  }
  if (element.type === 'button') found.push(element)
  collectButtons(element.children, found)
  return found
}

test('a failed preparation renders the reason and a Retry control', () => {
  const { module } = loadModule()
  const tree = module.__testing.renderPanel({ status: 'failed', error: 'spawn npx ENOENT' }, 0)
  const text = collectStrings(tree).join(' | ')
  assert.match(text, /spawn npx ENOENT/)
  assert.match(text, /Git Truck could not start/)
  const buttons = collectButtons(tree)
  assert.equal(buttons.length, 1)
  assert.match(collectStrings(buttons[0]).join(''), /Retry/)
})

test('a session without a directory explains itself and offers no Retry', () => {
  const { module } = loadModule()
  const tree = module.__testing.renderPanel({ status: 'no-cwd' }, 0)
  const text = collectStrings(tree).join(' | ')
  assert.match(text, /no project directory/i)
  assert.equal(collectButtons(tree).length, 0)
})

test('a loading preparation shows progress and no Retry', () => {
  const { module } = loadModule()
  const tree = module.__testing.renderPanel({ status: 'loading' }, 7)
  const text = collectStrings(tree).join(' | ')
  assert.match(text, /7s/)
  assert.equal(collectButtons(tree).length, 0)
})

test('a ready preparation embeds the page and offers reload, fullscreen and open', () => {
  const { module } = loadModule()
  const tree = module.__testing.renderPanel(
    { status: 'ready', url: 'http://localhost:3123/view?path=x', root: 'E:\\project' },
    0,
  )
  const text = collectStrings(tree).join(' | ')
  assert.match(text, /E:\\project/)
  assert.match(text, /Reload/)
  assert.match(text, /Fullscreen/)
  assert.match(text, /Open in browser/)
  const frames = []
  const walk = element => {
    if (element === null || element === undefined || typeof element !== 'object') return
    if (Array.isArray(element)) return element.forEach(walk)
    if (element.type === 'iframe') frames.push(element)
    walk(element.children)
  }
  walk(tree)
  assert.equal(frames.length, 1)
  assert.equal(frames[0].props.src, 'http://localhost:3123/view?path=x')
})

test('loadPanel reports a transport failure instead of throwing', async () => {
  const { module } = loadModule()
  const fetchImpl = async () => {
    throw new Error('network down')
  }
  const result = await module.__testing.loadPanel(fetchImpl, 'E:\\project')
  assert.equal(result.status, 'failed')
  assert.match(result.error, /network down/)
})
