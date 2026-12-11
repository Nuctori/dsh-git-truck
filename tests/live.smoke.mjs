/**
 * Live smoke test: the real git-truck CLI, the real manager, the real page.
 *
 * Not part of `node --test` (it needs npm and network on a machine without a
 * git-truck install). Run it directly:
 *   node tests/live.smoke.mjs [absolute-directory]
 */
import { GitTruckServer } from '../src/git-truck-server.js'

const directory = process.argv[2] ?? process.cwd()
const server = new GitTruckServer({ command: 'npx', version: '5', timeoutMs: 600_000, idleMs: 0 })

const started = Date.now()
const result = await server.prepare(directory)
console.log(JSON.stringify({ ...result, elapsedMs: Date.now() - started }, null, 2))

if (result.status !== 'ready') {
  console.error('state:', JSON.stringify(server.state(), null, 2))
  process.exit(1)
}

const response = await fetch(result.url)
const body = await response.text()
console.log('page:', response.status, response.headers.get('content-type'), `${body.length} bytes`)
const embeddable = response.headers.get('x-frame-options') === null
const crashed = /crashed/i.test(body)
console.log('embeddable:', embeddable, 'crashed:', crashed, 'root:', result.root)

server.stop('smoke done')
// Windows stops the child through a taskkill tree walk; give it a moment so
// this script never leaves an orphan holding the port.
await new Promise(resolve => setTimeout(resolve, 600))
process.exit(response.ok && embeddable ? 0 : 1)
