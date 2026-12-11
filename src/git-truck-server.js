/**
 * Git Truck process ownership for the DeepSeek Harness host.
 *
 * One git-truck server serves every Session: the CLI accepts any repository
 * through the `?path=` query of its `/view` and `/browse` routes, so the
 * manager starts it once, remembers the origin it announced, and hands each
 * caller a URL for that caller's own project directory.
 */
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn as spawnProcess } from 'node:child_process'
import { existsSync, mkdirSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'

/** Same-origin route the panel posts the Session directory to. */
export const PREPARE_PATH = '/dsh-git-truck/prepare'
/** Same-origin route the panel and diagnostics read the process state from. */
export const STATE_PATH = '/dsh-git-truck/state'

/** The line the git-truck CLI prints once its express listener is up. */
const ANNOUNCEMENT = /Application available at\s+(https?:\/\/\S+)/
const OUTPUT_LIMIT = 6000

/**
 * Read the server origin out of git-truck's startup output.
 * @param text - accumulated stdout (or any text that carries the line).
 * @returns the origin, or null before the announcement.
 */
export function parseApplicationUrl(text) {
  if (typeof text !== 'string' || text === '') return null
  const match = ANNOUNCEMENT.exec(text)
  if (match === null) return null
  try {
    return new URL(match[1]).origin
  } catch {
    return null
  }
}

/**
 * Find the repository that contains a directory, without asking git.
 * @param directory - absolute project directory.
 * @param exists - injectable filesystem probe.
 * @returns the repository root and whether git-truck should open a single
 * repository or its repository browser.
 */
export function resolveRepoLocation(directory, exists) {
  let current = directory
  for (;;) {
    if (exists(path.join(current, '.git'))) return { root: current, kind: 'repo' }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return { root: directory, kind: 'browse' }
}

/**
 * Compose the page the panel embeds.
 * @param input - announced origin, the Session directory, and the resolved location.
 * @returns an absolute git-truck URL.
 */
export function buildGitTruckUrl({ origin, cwd, root, kind }) {
  const route = kind === 'repo' ? 'view' : 'browse'
  const target = kind === 'repo' ? root : cwd
  return `${origin}/${route}?path=${encodeURIComponent(target)}`
}

/**
 * Arguments for the git-truck CLI: headless, no browser, path positionally.
 * @param input - project directory and the pinned version.
 */
export function buildGitTruckArgs({ path: directory, version = '5' }) {
  return ['-y', `git-truck@${version}`, directory, '--headless']
}

function quoteWindowsToken(token) {
  if (token === '') return '""'
  return /[\s"]/.test(token) ? `"${token.replaceAll('"', '""')}"` : token
}

/**
 * Turn a command and its arguments into something spawn can launch.
 * @param input - target platform, executable, and arguments.
 * @returns the executable to spawn and its argument list. Windows command
 * shims (`.cmd`, `.bat`) are handed to `cmd.exe`, which is the only way to
 * launch them without a terminal: the whole command line is one quoted
 * argument passed verbatim, because Node otherwise escapes the quotes inside
 * it and `cmd.exe` then reads the executable name literally.
 */
export function buildInvocation({ platform, command, args }) {
  const needsInterpreter = platform === 'win32' && /\.(cmd|bat)$/i.test(command)
  if (!needsInterpreter) return { file: command, args }
  const commandLine = [command, ...args].map(quoteWindowsToken).join(' ')
  return {
    file: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${commandLine}"`],
    windowsVerbatimArguments: true,
  }
}

/**
 * Resolve a bare command name to an executable on PATH.
 * @param input - platform, command, environment, and an injectable probe.
 * @returns the resolved path when one exists, otherwise the original command.
 */
export function resolveCommand({ platform, command, env, exists }) {
  if (path.isAbsolute(command) || platform !== 'win32') return command
  if (/\.[a-z0-9]+$/i.test(command)) return command
  const directories = String((env && (env.PATH || env.Path)) || '').split(path.delimiter).filter(Boolean)
  for (const directory of directories) {
    for (const extension of ['.cmd', '.exe', '.bat']) {
      const candidate = path.join(directory, `${command}${extension}`)
      if (exists(candidate)) return candidate
    }
  }
  return command
}

function cap(text) {
  return text.length <= OUTPUT_LIMIT ? text : text.slice(text.length - OUTPUT_LIMIT)
}

/**
 * Whether git-truck cannot serve a path as given.
 *
 * git-truck 5 builds a `Location` header from the repository path when a route
 * redirects, and Node's `Headers` accepts only Latin-1 there. Any code point
 * above U+00FF therefore ends as `TypeError: Cannot convert argument to a
 * ByteString` and an HTTP 500, so such a path is served through an ASCII alias.
 * @param target - absolute repository path.
 */
export function needsAsciiAlias(target) {
  return typeof target === 'string' && /[\u0100-\uFFFF]/.test(target)
}

/** Directory under the OS temp root that holds aliases we created. */
function aliasRoot() {
  return path.join(os.tmpdir(), 'dsh-git-truck-links')
}

/**
 * Create (or reuse) an ASCII directory link for a path.
 *
 * The link lives in the OS temp directory under a hash of the real path, so
 * repeated panels reuse one link and no repository is written to. The OS link
 * is created directly (a junction on Windows) rather than through a shell,
 * which keeps paths with spaces and non-ASCII characters intact.
 * @param realPath - the repository path git-truck cannot serve.
 * @returns the alias path, or null when the link could not be created.
 */
function createAsciiAlias(realPath) {
  try {
    const hash = createHash('sha1').update(realPath).digest('hex').slice(0, 16)
    const link = path.join(aliasRoot(), `repo-${hash}`)
    if (existsSync(link)) return link
    mkdirSync(aliasRoot(), { recursive: true })
    symlinkSync(realPath, link, process.platform === 'win32' ? 'junction' : 'dir')
    return existsSync(link) ? link : null
  } catch {
    return null
  }
}

/**
 * Remove an alias created by {@link createAsciiAlias}.
 *
 * Removing a link never recurses into the directory it points at.
 * @param alias - the alias path.
 */
function removeAsciiAlias(alias) {
  try {
    unlinkSync(alias)
  } catch {
    try {
      rmdirSync(alias)
    } catch {
      // An alias already gone is not an error.
    }
  }
}

function defaultAsciiAlias() {
  return { create: createAsciiAlias, remove: removeAsciiAlias }
}

function messageOf(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * The command that ends a Windows process tree.
 *
 * `npx` reaches git-truck through `cmd.exe` → `npx.cmd` → npm → node, and
 * killing only the root leaves the grandchildren running with the port. The
 * tree walk has to name the root while the chain is still intact, so this
 * runs before any direct kill.
 * @param pid - the child's process id.
 */
export function killTreeCommand(pid) {
  return { file: 'taskkill', args: ['/pid', String(pid), '/T', '/F'] }
}

/**
 * Read the port out of an announced origin.
 * @param origin - `http://host:port` as git-truck printed it.
 * @returns the port, or null when the origin is missing or has none.
 */
export function portOf(origin) {
  if (typeof origin !== 'string' || origin === '') return null
  try {
    const port = new URL(origin).port
    if (port === '') return null
    const value = Number.parseInt(port, 10)
    return Number.isInteger(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

/**
 * Find the process listening on a port in `netstat -ano` output.
 * @param output - the whole netstat table.
 * @param port - the port to look for.
 * @returns the owning pid, or null.
 */
export function parseListeningPid(output, port) {
  if (typeof output !== 'string' || output === '') return null
  for (const line of output.split(/\r?\n/)) {
    if (!/LISTENING/i.test(line)) continue
    const columns = line.trim().split(/\s+/)
    if (columns.length < 5) continue
    const local = columns[1]
    if (!local.endsWith(`:${String(port)}`)) continue
    const pid = Number.parseInt(columns[columns.length - 1], 10)
    if (Number.isInteger(pid) && pid > 0) return pid
  }
  return null
}

/** A command line that names git-truck, used before any port-based kill. */
function isGitTruckCommandLine(text) {
  return typeof text === 'string' && /git-truck[\\/]cli\.mjs|node_modules[\\/]git-truck/i.test(text)
}

/**
 * End whatever still listens on the announced port.
 *
 * The process chain behind `npx` can outlive its `cmd.exe` root, which takes
 * the tree link with it; the port is the one handle the server announced, so
 * it is used to find the survivor and is killed only after its command line
 * proves it is git-truck.
 * @param origin - the announced origin.
 * @returns true when a process was killed.
 */
function killListeningPort(origin) {
  const port = portOf(origin)
  if (port === null) return false
  try {
    const netstat = execFileSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true })
    const pid = parseListeningPid(netstat, port)
    if (pid === null) return false
    const details = execFileSync('wmic', ['process', 'where', `ProcessId=${String(pid)}`, 'get', 'CommandLine', '/format:list'], {
      encoding: 'utf8',
      windowsHide: true,
    })
    if (!isGitTruckCommandLine(details)) return false
    execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    // Missing netstat/wmic, or a process that exited meanwhile: nothing to do.
    return false
  }
}

function defaultKillTree(child, platform, origin) {
  if (platform === 'win32') {
    if (child !== null && typeof child.pid === 'number') {
      try {
        const command = killTreeCommand(child.pid)
        execFileSync(command.file, command.args, { stdio: 'ignore', windowsHide: true })
      } catch {
        // A root that already exited leaves the port cleanup below.
      }
    }
    // The chain may hold a survivor that the tree walk could not reach.
    killListeningPort(origin)
    return
  }
  try {
    child.kill()
  } catch {
    // A child that already exited has nothing left to stop.
  }
}

/**
 * Owns at most one git-truck child process and its ready/failed transition.
 *
 * A caller that needs a page for its own directory calls `prepare`; the first
 * call starts the child, later calls reuse it, and concurrent calls share the
 * same startup. The panel reads `state()` for progress, and `stop()` ends the
 * child when the plugin unloads or the server idles out.
 */
export class GitTruckServer {
  #spawn
  #exists
  #killTree
  #command
  #version
  #platform
  #env
  #timeoutMs
  #idleMs
  #now
  #asciiAlias

  #child = null
  #status = 'idle'
  #origin = null
  #error = null
  #startedAt = null
  #pending = null
  #resolvePending = null
  #timer = null
  #idleTimer = null
  #stdout = ''
  #stderr = ''
  /** ASCII aliases this manager created, removed when it stops. */
  #aliases = new Set()
  /**
   * Bumped by every start and by every deliberate stop, so a late event from a
   * child we already replaced or ended cannot change the current generation.
   */
  #generation = 0
  /** True between an intentional stop and the next start. */
  #stopped = true

  /**
   * @param options - injectable seams for tests plus the process settings a
   * bundle patch can override.
   */
  constructor(options = {}) {
    this.#spawn = options.spawn ?? spawnProcess
    this.#exists = options.exists ?? existsSync
    this.#killTree = options.killTree ?? defaultKillTree
    this.#command = options.command ?? 'npx'
    this.#version = options.version ?? '5'
    this.#platform = options.platform ?? process.platform
    this.#env = options.env ?? process.env
    this.#timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 180_000
    this.#idleMs = Number.isFinite(options.idleMs) ? options.idleMs : 0
    this.#now = options.now ?? Date.now
    this.#asciiAlias = options.asciiAlias ?? defaultAsciiAlias()
  }

  /** Current process state, safe to serialize into a route response. */
  state() {
    // Reading the state is proof of a live panel, so it postpones the idle stop.
    this.#touch()
    return {
      status: this.#status,
      origin: this.#origin,
      error: this.#error,
      pid: this.#child === null ? null : this.#child.pid ?? null,
      startedAt: this.#startedAt,
    }
  }

  /**
   * Ensure a server is running and return the page for one directory.
   * @param directory - absolute project directory of the calling Session.
   * @returns a ready result with its URL, or a failed result carrying the reason.
   */
  async prepare(directory) {
    if (typeof directory !== 'string' || directory.trim() === '') {
      return { status: 'failed', error: 'This Session has no project directory yet.' }
    }
    if (!this.#exists(directory)) return { status: 'failed', error: `Directory not found: ${directory}` }
    if (this.#status !== 'ready' || this.#origin === null) await this.#start(directory)
    if (this.#status !== 'ready' || this.#origin === null) {
      return { status: 'failed', error: this.#error ?? 'Git Truck did not start.' }
    }
    const location = resolveRepoLocation(directory, this.#exists)
    const target = location.kind === 'repo' ? location.root : directory
    // git-truck 5 cannot put a non-Latin-1 path into its redirect header, so
    // such a repository is served through an ASCII junction of itself.
    const served = needsAsciiAlias(target) ? this.#aliasFor(target) : target
    if (served === null) {
      return {
        status: 'failed',
        error:
          `Git Truck cannot serve "${target}": its path needs an ASCII alias and none could be created. ` +
          'Move the repository to a path without non-Latin characters, or start git-truck yourself.',
      }
    }
    return {
      status: 'ready',
      origin: this.#origin,
      url: buildGitTruckUrl({ origin: this.#origin, cwd: served, root: served, kind: location.kind }),
      root: location.root,
      kind: location.kind,
    }
  }

  /**
   * Ensure an ASCII alias exists for a repository path.
   * @param target - the real repository path.
   * @returns the alias path, or null when it could not be created.
   */
  #aliasFor(target) {
    const alias = this.#asciiAlias.create(target)
    if (alias === null || alias === undefined || alias === '') return null
    this.#aliases.add(alias)
    return alias
  }

  /**
   * Stop the child and return to idle.
   * @param reason - recorded for diagnostics only.
   */
  stop(reason = 'stopped') {
    this.#clearTimers()
    // Marks the stop as intentional and retires this child's generation before
    // it exits, so the exit event cannot turn a clean stop into a failure.
    this.#stopped = true
    this.#generation += 1
    const child = this.#child
    const origin = this.#origin
    this.#child = null
    this.#status = 'idle'
    this.#origin = null
    this.#error = null
    this.#startedAt = null
    void reason
    if (child !== null) this.#killTree(child, this.#platform, origin)
    this.#settle()
    for (const alias of this.#aliases) this.#asciiAlias.remove(alias)
    this.#aliases.clear()
  }

  #start(directory) {
    if (this.#pending !== null) return this.#pending
    this.#stopped = false
    this.#generation += 1
    const generation = this.#generation
    this.#clearTimers()
    this.#status = 'starting'
    this.#origin = null
    this.#error = null
    this.#startedAt = this.#now()
    this.#stdout = ''
    this.#stderr = ''
    this.#pending = new Promise(resolve => {
      this.#resolvePending = resolve
    })
    const pending = this.#pending
    /** Whether an event still belongs to this attempt. */
    const current = () => generation === this.#generation && !this.#stopped

    const command = resolveCommand({
      platform: this.#platform,
      command: this.#command,
      env: this.#env,
      exists: this.#exists,
    })
    const invocation = buildInvocation({
      platform: this.#platform,
      command,
      args: buildGitTruckArgs({ path: directory, version: this.#version }),
    })
    const env = { ...this.#env, NODE_ENV: 'production', HOST: '127.0.0.1', NO_COLOR: '1', BROWSER: 'none' }
    // git-truck honours PORT; inheriting the GUI's port would collide with it.
    delete env.PORT
    delete env.PORTLESS_URL

    let child
    try {
      const spawnOptions = {
        cwd: directory,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
      if (invocation.windowsVerbatimArguments === true) spawnOptions.windowsVerbatimArguments = true
      child = this.#spawn(invocation.file, invocation.args, spawnOptions)
    } catch (error) {
      this.#fail(`Could not start Git Truck: ${messageOf(error)}`)
      return pending
    }

    this.#child = child
    this.#timer = setTimeout(() => {
      this.#fail(`Git Truck did not report a server URL within ${this.#timeoutMs} ms (timed out).`)
    }, this.#timeoutMs)
    if (typeof this.#timer.unref === 'function') this.#timer.unref()

    child.stdout?.on('data', chunk => this.#onOutput(chunk, false, current))
    child.stderr?.on('data', chunk => this.#onOutput(chunk, true, current))
    child.on('error', error => {
      if (!current()) return
      this.#fail(`Could not start Git Truck: ${messageOf(error)}`)
    })
    child.on('exit', (code, signal) => {
      if (!current()) return
      this.#onExit(code, signal)
    })
    return pending
  }

  #onOutput(chunk, isError = false, current = () => true) {
    if (!current()) return
    const text = String(chunk)
    if (isError) this.#stderr = cap(this.#stderr + text)
    else this.#stdout = cap(this.#stdout + text)
    if (this.#status !== 'starting') return
    const origin = parseApplicationUrl(this.#stdout)
    if (origin !== null) this.#ready(origin)
  }

  #ready(origin) {
    if (this.#status !== 'starting') return
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = null
    this.#status = 'ready'
    this.#origin = origin
    this.#error = null
    // The idle clock starts when the server is usable, never while starting.
    this.#touch()
    this.#settle()
  }

  #onExit(code, signal) {
    if (this.#status === 'failed') return
    const tail = (this.#stderr.trim() || this.#stdout.trim()).split('\n').slice(-4).join(' | ')
    const cause = signal === null || signal === undefined ? `code ${String(code)}` : String(signal)
    this.#fail(`Git Truck exited (${cause})${tail === '' ? '.' : `: ${tail}`}`)
  }

  #fail(message) {
    if (this.#status === 'failed') return
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = null
    // The announced port is the only handle on a survivor whose root is gone,
    // so it is captured before the state is cleared for the next attempt.
    const origin = this.#origin
    const child = this.#child
    this.#status = 'failed'
    this.#origin = null
    this.#error = message
    this.#child = null
    if (child !== null) this.#killTree(child, this.#platform, origin)
    this.#settle()
  }

  #settle() {
    const resolve = this.#resolvePending
    this.#pending = null
    this.#resolvePending = null
    if (resolve !== null) resolve()
  }

  #clearTimers() {
    if (this.#timer !== null) clearTimeout(this.#timer)
    if (this.#idleTimer !== null) clearTimeout(this.#idleTimer)
    this.#timer = null
    this.#idleTimer = null
  }

  /**
   * Postpone the idle stop. Only a usable server may hold an idle clock: a
   * first launch can take minutes and is governed by the startup deadline.
   */
  #touch() {
    if (this.#idleMs <= 0 || this.#status !== 'ready') return
    if (this.#idleTimer !== null) clearTimeout(this.#idleTimer)
    this.#idleTimer = setTimeout(() => {
      this.stop('idle')
    }, this.#idleMs)
    if (typeof this.#idleTimer.unref === 'function') this.#idleTimer.unref()
  }
}
