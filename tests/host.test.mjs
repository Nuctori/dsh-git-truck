import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'

import {
  buildGitTruckArgs,
  buildGitTruckUrl,
  buildInvocation,
  GitTruckServer,
  killTreeCommand,
  needsAsciiAlias,
  parseApplicationUrl,
  parseListeningPid,
  portOf,
  resolveCommand,
  resolveRepoLocation,
} from '../src/git-truck-server.js'

const WIN_CWD = 'E:\\deepseek-harness\\default-workspace'
const POSIX_CWD = '/home/dev/projects/app'

function fakeSpawn() {
  const calls = []
  const spawn = (file, args, options) => {
    const child = new EventEmitter()
    child.pid = 4242 + calls.length
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.killed = false
    child.kill = () => {
      child.killed = true
      return true
    }
    calls.push({ file, args, options, child })
    return child
  }
  return { spawn, calls }
}

/** A child whose kill really ends it, the way a real process does. */
function fakeSpawnWithExit() {
  const calls = []
  const spawn = (file, args, options) => {
    const child = new EventEmitter()
    child.pid = 5000 + calls.length
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.killed = false
    child.kill = () => {
      child.killed = true
      setImmediate(() => child.emit('exit', null, 'SIGTERM'))
      return true
    }
    calls.push({ file, args, options, child })
    return child
  }
  return { spawn, calls }
}

function announce(child, origin) {
  child.stdout.emit('data', Buffer.from(`Application available at ${origin}/view?path=x\n`))
}

test('parseApplicationUrl reads the announced origin', () => {
  const origin = parseApplicationUrl('Git Truck version 5.0.0 (latest)\n\nApplication available at http://localhost:3123/view?path=%2Ftmp\n')
  assert.equal(origin, 'http://localhost:3123')
})

test('parseApplicationUrl ignores noise and returns null without an announcement', () => {
  assert.equal(parseApplicationUrl('git truck: starting\n'), null)
  assert.equal(parseApplicationUrl(''), null)
})

test('parseApplicationUrl tolerates a trailing carriage return and extra spaces', () => {
  assert.equal(parseApplicationUrl('Application available at   http://127.0.0.1:4000/browse?path=x\r\n'), 'http://127.0.0.1:4000')
})

test('resolveRepoLocation finds the repository root above the directory', () => {
  const existing = new Set([path.join('E:', 'repo', '.git')])
  const location = resolveRepoLocation('E:\\repo\\packages\\app', candidate => existing.has(candidate))
  assert.deepEqual(location, { root: 'E:\\repo', kind: 'repo' })
})

test('resolveRepoLocation falls back to the directory itself for a plain folder', () => {
  const location = resolveRepoLocation(POSIX_CWD, () => false)
  assert.deepEqual(location, { root: POSIX_CWD, kind: 'browse' })
})

test('resolveRepoLocation treats a directory that is itself a repository as the root', () => {
  const existing = new Set([path.join(POSIX_CWD, '.git')])
  assert.deepEqual(resolveRepoLocation(POSIX_CWD, candidate => existing.has(candidate)), { root: POSIX_CWD, kind: 'repo' })
})

test('buildGitTruckUrl opens the view route for a repository root', () => {
  const url = buildGitTruckUrl({ origin: 'http://localhost:3123', cwd: WIN_CWD, root: 'E:\\repo', kind: 'repo' })
  assert.equal(url, 'http://localhost:3123/view?path=E%3A%5Crepo')
})

test('buildGitTruckUrl encodes spaces and non-ascii paths', () => {
  const url = buildGitTruckUrl({ origin: 'http://localhost:3123', cwd: '/tmp', root: '/tmp/my repo 冰杯', kind: 'repo' })
  assert.equal(url, 'http://localhost:3123/view?path=%2Ftmp%2Fmy%20repo%20%E5%86%B0%E6%9D%AF')
})

test('buildGitTruckUrl opens the browse route for a folder without a repository', () => {
  const url = buildGitTruckUrl({ origin: 'http://localhost:3123', cwd: POSIX_CWD, root: POSIX_CWD, kind: 'browse' })
  assert.equal(url, 'http://localhost:3123/browse?path=%2Fhome%2Fdev%2Fprojects%2Fapp')
})

test('buildGitTruckArgs pins the version and passes the path positionally', () => {
  assert.deepEqual(buildGitTruckArgs({ path: POSIX_CWD, version: '5' }), ['-y', 'git-truck@5', POSIX_CWD, '--headless'])
})

test('buildInvocation runs a Windows command shim through cmd.exe', () => {
  const invocation = buildInvocation({ platform: 'win32', command: 'C:\\Program Files\\nodejs\\npx.cmd', args: ['-y', 'git-truck@5', 'E:\\a b', '--headless'] })
  assert.equal(invocation.file.toLowerCase().endsWith('cmd.exe'), true)
  assert.deepEqual(invocation.args.slice(0, 3), ['/d', '/s', '/c'])
  const commandLine = invocation.args[3]
  // cmd.exe needs the whole line as one quoted argument, passed verbatim so
  // Node does not escape the quotes it contains.
  assert.ok(commandLine.startsWith('"'), 'the command line must start with a quote')
  assert.ok(commandLine.endsWith('"'), 'the command line must end with a quote')
  assert.match(commandLine, /"C:\\Program Files\\nodejs\\npx\.cmd"/)
  assert.match(commandLine, /"E:\\a b"/)
  assert.match(commandLine, /--headless/)
  assert.equal(invocation.args.length, 4)
  assert.equal(invocation.windowsVerbatimArguments, true)
})

test('buildInvocation spawns a POSIX executable directly', () => {
  const invocation = buildInvocation({ platform: 'linux', command: 'npx', args: ['-y', 'git-truck@5', '/tmp/repo', '--headless'] })
  assert.deepEqual(invocation, { file: 'npx', args: ['-y', 'git-truck@5', '/tmp/repo', '--headless'] })
})

test('resolveCommand prefers the Windows cmd shim found on PATH', () => {
  const existing = new Set(['C:\\Program Files\\nodejs\\npx.cmd'])
  const command = resolveCommand({
    platform: 'win32',
    command: 'npx',
    env: { PATH: 'C:\\Windows;C:\\Program Files\\nodejs' },
    exists: candidate => existing.has(candidate),
  })
  assert.equal(command, 'C:\\Program Files\\nodejs\\npx.cmd')
})

test('resolveCommand keeps a POSIX command name untouched', () => {
  assert.equal(
    resolveCommand({ platform: 'linux', command: 'npx', env: { PATH: '/usr/bin' }, exists: () => true }),
    'npx',
  )
})

test('resolveCommand keeps an explicit command when nothing is found', () => {
  assert.equal(
    resolveCommand({ platform: 'win32', command: 'git-truck', env: { PATH: 'C:\\Windows' }, exists: () => false }),
    'git-truck',
  )
})

test('parseListeningPid finds the process holding the port', () => {
  const netstat = [
    'Active Connections',
    '',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    127.0.0.1:3000         0.0.0.0:0              LISTENING       480628',
    '  TCP    127.0.0.1:3001         0.0.0.0:0              LISTENING       111111',
    '  TCP    127.0.0.1:13052        0.0.0.0:0              LISTENING       333248',
  ].join('\r\n')
  assert.equal(parseListeningPid(netstat, 3000), 480628)
  assert.equal(parseListeningPid(netstat, 3001), 111111)
  assert.equal(parseListeningPid(netstat, 3999), null)
  // A client connection from the same local port is not a listener.
  const withClient = '  TCP    127.0.0.1:3000         127.0.0.1:51515        ESTABLISHED     99'
  assert.equal(parseListeningPid(withClient, 3000), null)
})

test('portOf reads the announced origin', () => {
  assert.equal(portOf('http://localhost:3123'), 3123)
  assert.equal(portOf('http://127.0.0.1:3000'), 3000)
  assert.equal(portOf('not a url'), null)
  assert.equal(portOf(null), null)
})

test('the Windows tree kill names the whole process tree', () => {
  const command = killTreeCommand(4242)
  assert.equal(command.file, 'taskkill')
  assert.deepEqual(command.args, ['/pid', '4242', '/T', '/F'])
})

test('needsAsciiAlias spots paths git-truck cannot redirect', () => {
  assert.equal(needsAsciiAlias('J:\\旧宇宙'), true)
  assert.equal(needsAsciiAlias('/home/dev/项目'), true)
  assert.equal(needsAsciiAlias('E:\\deepseek-harness\\default-workspace'), false)
  // Latin-1 is legal in a Location header, so these need no alias.
  assert.equal(needsAsciiAlias('E:\\café\\naïve'), false)
})

test('a non-ascii repository is served through its ascii alias', async () => {
  const { spawn, calls } = fakeSpawn()
  const requested = []
  const server = new GitTruckServer({
    spawn,
    exists: () => true,
    command: 'npx',
    platform: 'win32',
    env: {},
    timeoutMs: 500,
    asciiAlias: {
      create: real => {
        requested.push(real)
        return 'C:\\Temp\\dsh-git-truck-links\\abc123'
      },
      remove: () => {},
    },
  })
  const pending = server.prepare('J:\\旧宇宙')
  announce(calls[0].child, 'http://localhost:3123')
  const result = await pending
  assert.equal(result.status, 'ready')
  // git-truck gets an ASCII path in the URL, while the panel still names the real root.
  assert.equal(result.url, 'http://localhost:3123/view?path=C%3A%5CTemp%5Cdsh-git-truck-links%5Cabc123')
  assert.equal(result.root, 'J:\\旧宇宙')
  assert.deepEqual(requested, ['J:\\旧宇宙'])
  server.stop('done')
})

test('an ascii repository is served directly', async () => {
  const { spawn, calls } = fakeSpawn()
  let aliasCalls = 0
  const server = new GitTruckServer({
    spawn,
    exists: () => true,
    command: 'npx',
    platform: 'win32',
    env: {},
    timeoutMs: 500,
    asciiAlias: {
      create: () => {
        aliasCalls += 1
        return 'C:\\Temp\\alias'
      },
      remove: () => {},
    },
  })
  const pending = server.prepare(POSIX_CWD)
  announce(calls[0].child, 'http://localhost:3123')
  const result = await pending
  assert.equal(result.status, 'ready')
  assert.equal(result.url, `http://localhost:3123/view?path=${encodeURIComponent(POSIX_CWD)}`)
  assert.equal(aliasCalls, 0)
  server.stop('done')
})

test('an unservable path fails with the alias reason instead of a broken page', async () => {
  const { spawn, calls } = fakeSpawn()
  const server = new GitTruckServer({
    spawn,
    exists: () => true,
    command: 'npx',
    platform: 'win32',
    env: {},
    timeoutMs: 500,
    asciiAlias: { create: () => null, remove: () => {} },
  })
  const pending = server.prepare('J:\\旧宇宙')
  announce(calls[0].child, 'http://localhost:3123')
  const result = await pending
  assert.equal(result.status, 'failed')
  assert.match(result.error, /ascii/i)
  assert.match(result.error, /旧宇宙/)
  server.stop('done')
})

test('aliases created by the manager are removed when it stops', async () => {
  const { spawn, calls } = fakeSpawn()
  const removed = []
  const server = new GitTruckServer({
    spawn,
    exists: () => true,
    command: 'npx',
    platform: 'win32',
    env: {},
    timeoutMs: 500,
    asciiAlias: {
      create: () => 'C:\\Temp\\dsh-git-truck-links\\abc123',
      remove: alias => removed.push(alias),
    },
  })
  const pending = server.prepare('J:\\旧宇宙')
  announce(calls[0].child, 'http://localhost:3123')
  await pending
  server.stop('done')
  assert.deepEqual(removed, ['C:\\Temp\\dsh-git-truck-links\\abc123'])
})

test('the default alias round-trips a real non-ascii directory', async () => {
  const source = path.join(os.tmpdir(), `gt-alias-source-${process.pid} 空格 测试`)
  rmSync(source, { recursive: true, force: true })
  mkdirSync(source, { recursive: true })
  try {
    const { spawn, calls } = fakeSpawn()
    const server = new GitTruckServer({ spawn, exists: candidate => candidate === source, command: 'npx', platform: process.platform, env: {}, timeoutMs: 500 })
    const pending = server.prepare(source)
    announce(calls[0].child, 'http://localhost:3123')
    const result = await pending
    assert.equal(result.status, 'ready')
    assert.equal(result.root, source)
    const alias = decodeURIComponent(new URL(result.url).searchParams.get('path'))
    assert.equal(alias.includes('空格'), false, 'the served path must be ASCII')
    assert.equal(existsSync(alias), true, 'the alias must exist while the server runs')
    assert.equal(existsSync(source), true, 'the project directory itself must survive removal')
    server.stop('done')
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(existsSync(alias), false, 'the alias must be removed when the server stops')
    assert.equal(existsSync(source), true)
  } finally {
    rmSync(source, { recursive: true, force: true })
    // Never remove the shared alias directory: other live plugin instances may own links there.
  }
})

test('the manager starts one child, strips PORT, forces production mode, and reports ready', async () => {
  const { spawn, calls } = fakeSpawn()
  const server = new GitTruckServer({
    spawn,
    exists: () => true,
    command: 'npx',
    platform: 'linux',
    env: { PORT: '13052', NODE_ENV: 'development', PATH: '/usr/bin' },
    timeoutMs: 500,
  })
  const pending = server.prepare(POSIX_CWD)
  assert.equal(server.state().status, 'starting')
  announce(calls[0].child, 'http://localhost:3123')
  const result = await pending
  assert.equal(result.status, 'ready')
  assert.equal(result.url, 'http://localhost:3123/view?path=%2Fhome%2Fdev%2Fprojects%2Fapp')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].options.env.PORT, undefined)
  assert.equal(calls[0].options.env.NODE_ENV, 'production')
  assert.equal(calls[0].options.env.HOST, '127.0.0.1')
})

test('the manager reuses a ready server for another directory', async () => {
  const { spawn, calls } = fakeSpawn()
  const server = new GitTruckServer({ spawn, exists: () => true, command: 'npx', platform: 'linux', env: {}, timeoutMs: 500 })
  const first = server.prepare(POSIX_CWD)
  announce(calls[0].child, 'http://localhost:3123')
  await first
  const second = await server.prepare('/tmp/other')
  assert.equal(calls.length, 1)
  assert.equal(second.url, 'http://localhost:3123/view?path=%2Ftmp%2Fother')
})

test('concurrent prepares share one spawn', async () => {
  const { spawn, calls } = fakeSpawn()
  const server = new GitTruckServer({ spawn, exists: () => true, command: 'npx', platform: 'linux', env: {}, timeoutMs: 500 })
  const a = server.prepare(POSIX_CWD)
  const b = server.prepare('/tmp/other')
  announce(calls[0].child, 'http://localhost:3123')
  const [first, second] = await Promise.all([a, b])
  assert.equal(calls.length, 1)
  assert.equal(first.status, 'ready')
  assert.equal(second.status, 'ready')
})

test('a child that exits before announcing fails with its stderr', async () => {
  const { spawn, calls } = fakeSpawn()
  const server = new GitTruckServer({ spawn, exists: () => true, command: 'npx', platform: 'linux', env: {}, timeoutMs: 500 })
  const pending = server.prepare(POSIX_CWD)
  calls[0].child.stderr.emit('data', Buffer.from('npm ERR! not found: git-truck'))
  calls[0].child.emit('exit', 1)
  const result = await pending
  assert.equal(result.status, 'failed')
  assert.match(result.error, /not found: git-truck/)
  assert.equal(server.state().status, 'failed')
})

test('a spawn error fails the prepare call instead of throwing', async () => {
  const { spawn, calls } = fakeSpawn()
  const server = new GitTruckServer({ spawn, exists: () => true, command: 'npx', platform: 'linux', env: {}, timeoutMs: 500 })
  const pending = server.prepare(POSIX_CWD)
  calls[0].child.emit('error', new Error('spawn npx ENOENT'))
  const result = await pending
  assert.equal(result.status, 'failed')
  assert.match(result.error, /ENOENT/)
})

test('a startup that never announces times out and kills the child', async () => {
  const { spawn, calls } = fakeSpawn()
  const server = new GitTruckServer({ spawn, exists: () => true, command: 'npx', platform: 'linux', env: {}, timeoutMs: 25 })
  const result = await server.prepare(POSIX_CWD)
  assert.equal(result.status, 'failed')
  assert.match(result.error, /timed out/)
  assert.equal(calls[0].child.killed, true)
})

test('stop kills the child and returns to idle', async () => {
  const { spawn, calls } = fakeSpawn()
  const server = new GitTruckServer({ spawn, exists: () => true, command: 'npx', platform: 'linux', env: {}, timeoutMs: 500 })
  const pending = server.prepare(POSIX_CWD)
  announce(calls[0].child, 'http://localhost:3123')
  await pending
  server.stop('disposed')
  assert.equal(calls[0].child.killed, true)
  assert.equal(server.state().status, 'idle')
})

test('a prepare after a crash starts a fresh child', async () => {
  const { spawn, calls } = fakeSpawn()
  const server = new GitTruckServer({ spawn, exists: () => true, command: 'npx', platform: 'linux', env: {}, timeoutMs: 500 })
  const first = server.prepare(POSIX_CWD)
  announce(calls[0].child, 'http://localhost:3123')
  await first
  calls[0].child.emit('exit', 1)
  assert.equal(server.state().status, 'failed')
  const retry = server.prepare(POSIX_CWD)
  announce(calls[1].child, 'http://localhost:3124')
  const result = await retry
  assert.equal(result.status, 'ready')
  assert.equal(calls.length, 2)
  assert.equal(result.url, 'http://localhost:3124/view?path=%2Fhome%2Fdev%2Fprojects%2Fapp')
})

test('the idle timer stops the server, and a state read keeps it alive', async () => {
  const { spawn, calls } = fakeSpawn()
  const server = new GitTruckServer({ spawn, exists: () => true, command: 'npx', platform: 'linux', env: {}, timeoutMs: 500, idleMs: 60 })
  const pending = server.prepare(POSIX_CWD)
  announce(calls[0].child, 'http://localhost:3123')
  await pending
  assert.equal(server.state().status, 'ready')
  await new Promise(resolve => setTimeout(resolve, 120))
  assert.equal(server.state().status, 'idle')

  // A panel that stays open reads the state; each read must postpone the stop.
  const again = server.prepare(POSIX_CWD)
  announce(calls[1].child, 'http://localhost:3124')
  await again
  for (let index = 0; index < 3; index += 1) {
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(server.state().status, 'ready')
  }
  server.stop('test done')
})

test('a deliberate stop stays idle when the child reports its exit', async () => {
  const { spawn, calls } = fakeSpawnWithExit()
  const server = new GitTruckServer({ spawn, exists: () => true, command: 'npx', platform: 'linux', env: {}, timeoutMs: 500 })
  const pending = server.prepare(POSIX_CWD)
  announce(calls[0].child, 'http://localhost:3123')
  await pending
  server.stop('disposed')
  // The exit of a child we ended on purpose is not a crash.
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(server.state().status, 'idle')
})

test('a stale exit never fails a fresh server', async () => {
  const { spawn, calls } = fakeSpawnWithExit()
  const server = new GitTruckServer({ spawn, exists: () => true, command: 'npx', platform: 'linux', env: {}, timeoutMs: 500 })
  const first = server.prepare(POSIX_CWD)
  announce(calls[0].child, 'http://localhost:3123')
  await first
  server.stop('restart')
  const second = server.prepare(POSIX_CWD)
  announce(calls[1].child, 'http://localhost:3124')
  await second
  // The first child's late exit must not touch the generation that replaced it.
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(server.state().status, 'ready')
  assert.equal(server.state().origin, 'http://localhost:3124')
  server.stop('done')
})

test('the crash path hands the announced origin to the tree kill', async () => {
  const calls = []
  const kills = []
  const spawn = (file, args, options) => {
    const child = new EventEmitter()
    child.pid = 6000 + calls.length
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.killed = false
    child.kill = () => {
      child.killed = true
      return true
    }
    calls.push({ child })
    return child
  }
  const server = new GitTruckServer({
    spawn,
    exists: () => true,
    command: 'npx',
    platform: 'win32',
    env: {},
    timeoutMs: 500,
    killTree: (child, platform, origin) => kills.push({ pid: child?.pid, platform, origin }),
  })
  const pending = server.prepare(POSIX_CWD)
  announce(calls[0].child, 'http://localhost:3123')
  await pending
  calls[0].child.emit('exit', 1, null)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(server.state().status, 'failed')
  assert.equal(kills.length, 1)
  // The port cleanup needs the origin, which is why it is captured first.
  assert.equal(kills[0].origin, 'http://localhost:3123')
})

test('the idle timer never fires while the server is still starting', async () => {
  const { spawn, calls } = fakeSpawn()
  const server = new GitTruckServer({ spawn, exists: () => true, command: 'npx', platform: 'linux', env: {}, timeoutMs: 5_000, idleMs: 30 })
  const pending = server.prepare(POSIX_CWD)
  await new Promise(resolve => setTimeout(resolve, 120))
  // A first launch may take minutes; startup is governed by timeoutMs alone.
  assert.equal(server.state().status, 'starting')
  assert.equal(calls[0].child.killed, false)
  announce(calls[0].child, 'http://localhost:3123')
  await pending
  assert.equal(server.state().status, 'ready')
  await new Promise(resolve => setTimeout(resolve, 120))
  assert.equal(server.state().status, 'idle')
  server.stop('done')
})

test('an empty directory reports a failed prepare with a reason instead of spawning', async () => {
  const { spawn, calls } = fakeSpawn()
  const server = new GitTruckServer({ spawn, exists: () => true, command: 'npx', platform: 'linux', env: {}, timeoutMs: 500 })
  const result = await server.prepare('')
  assert.equal(result.status, 'failed')
  assert.match(result.error, /directory/i)
  assert.equal(calls.length, 0)
})
