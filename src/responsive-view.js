import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { Transform } from 'node:stream'

import { capabilityRuntime } from './capability-runtime.js'
import { authorizeRequest, rewriteLocation } from './proxy-policy.js'
export { capabilityRuntime } from './capability-runtime.js'

function htmlAdapter(secret) {
  let prefix=''; let injected=false
  return new Transform({
    decodeStrings: false,
    transform(chunk,encoding,callback) {
      if(injected){callback(null,chunk);return}
      prefix+=chunk
      if(prefix.includes('</head>')){injected=true;callback(null,adaptHtml(prefix, secret));prefix='';return}
      if(Buffer.byteLength(prefix)>65536){injected=true;callback(null,prefix);prefix='';return}
      callback()
    },
    flush(callback){if(prefix)this.push(prefix);callback()},
  })
}

// Target the published Git Truck 5 grid-area contract, not generated asset names.
export const RESPONSIVE_CSS = `
@media (max-width: 1023px) {
 body { margin:0; overflow-x:hidden; }
 body > div.grid { display:grid!important; grid-template-columns:minmax(0,1fr)!important;
   grid-template-rows:auto auto auto minmax(320px,58dvh) auto auto!important;
   grid-template-areas:"lheader" "rheader" "cheader" "chart" "barchart" "left" "right"!important;
   height:auto!important; min-height:100dvh; overflow:visible!important; padding:8px!important; gap:8px!important; }
 body > div.grid > * { min-width:0!important; max-width:100%; }
 [class*="grid-area:lheader"] { justify-content:flex-start!important; gap:12px!important; }
 [class*="grid-area:lheader"] h1 { white-space:nowrap; line-height:1.2!important; }
 [class*="grid-area:rheader"] { position:relative; display:flex!important; flex-wrap:wrap; justify-content:flex-start!important; gap:4px; }
 [class*="grid-area:rheader"] > form:first-child { position:static!important; width:auto!important; flex:1 1 100%; transform:none!important; }
 [class*="grid-area:rheader"] input[type=search] { width:100%!important; min-width:0!important; }
 [class*="grid-area:cheader"] { display:flex!important; flex-wrap:wrap; }
 [class*="grid-area:cheader"] > :last-child.opacity-0 { display:none; }
 [class*="grid-area:chart"] { height:58dvh!important; min-height:320px!important; transform:none!important; margin:0!important; }
 [class*="grid-area:left"], [class*="grid-area:right"] { height:auto!important; max-height:none!important; overflow:visible!important; padding:0!important; transform:none!important; }
 [class*="grid-area:left"] details, [class*="grid-area:right"] details { min-width:0; width:100%; }
 [class*="grid-area:left"] details > div { min-width:0; max-width:100%; }
 [class*="grid-area:left"] [class*="grid-cols"] { grid-template-columns:minmax(0,1fr)!important; gap:8px!important; }
 [class*="grid-area:barchart"] { min-width:0!important; overflow:hidden; }
 [class*="grid-area:barchart"] .card__title { gap:6px!important; }
}
`
export function adaptHtml(html, secret) {
  const runtime = secret ? `<script data-dsh-truck-capability>${capabilityRuntime(secret)}</script>` : ''
  return html.replace('</head>', `<style data-dsh-truck-responsive>${RESPONSIVE_CSS}</style>${runtime}</head>`)
}

/** Loopback-only, cookie-admitted adapter. It never runs third-party code on DSH's origin. */
export class ResponsiveView {
  #server
  #starting
  #upstream
  #origin
  #secret = randomBytes(24).toString('hex')
  #requests = new Set()
  async open(upstreamUrl) {
    const target = new URL(upstreamUrl)
    if (target.protocol !== 'http:' || !['localhost','127.0.0.1'].includes(target.hostname)) throw new Error('Only owned loopback Git Truck may be adapted')
    this.#upstream = target.origin
    if (!this.#starting) this.#starting = this.#listen()
    await this.#starting
    const result = new URL(target.pathname + target.search, this.#origin)
    result.searchParams.set('__dsh_truck', this.#secret)
    return result.href
  }
  async #listen() {
    this.#server = http.createServer((req,res) => { this.#handle(req,res).catch(()=>{ if(!res.headersSent)res.writeHead(502);res.end('Git Truck connection failed. Reload or choose another repository.') }) })
    await new Promise((resolve,reject)=>{this.#server.once('error',reject);this.#server.listen(0,'127.0.0.1',resolve)})
    this.#origin = `http://127.0.0.1:${this.#server.address().port}`
  }
  async #handle(req,res) {
    const { status, authorized, staticAsset, boot } = authorizeRequest({
      target: req.url, method: req.method, headers: req.headers,
      origin: this.#origin, secret: this.#secret,
    })
    if (status !== 200) {
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(status === 401 ? 'Git Truck view expired. Reload the panel to reconnect.' : 'Git Truck request rejected.')
      return
    }
    const url = new URL(req.url, this.#origin)
    url.searchParams.delete('__dsh_truck')
    const headers = {...req.headers,host:new URL(this.#upstream).host,'accept-encoding':'identity'}
    delete headers.cookie
    if(headers.origin) headers.origin=this.#upstream
    const upstream=http.request(this.#upstream+url.pathname+url.search,{method:req.method,headers}, response=>{
      const out={...response.headers,'referrer-policy':'no-referrer'}
      delete out['content-length'];delete out['content-security-policy'];delete out['set-cookie']
      if(boot) out['set-cookie']=`dsh_truck=${this.#secret}; HttpOnly; SameSite=Strict; Path=/`
      if (out.location) {
        out.location = rewriteLocation(out.location, this.#upstream + url.pathname + url.search, this.#secret, authorized)
      }
      if(staticAsset && String(out['content-type']).includes('text/html')) {response.destroy();res.writeHead(404);res.end();return}
      response.on('error',()=>res.destroy())
      response.on('aborted',()=>res.destroy())
      res.writeHead(response.statusCode,out)
      if(String(out['content-type']).includes('text/html')) {
        response.setEncoding('utf8') // Node's decoder retains multibyte characters across network chunks.
        const adapter=htmlAdapter(this.#secret);adapter.on('error',()=>res.destroy());response.pipe(adapter).pipe(res)
      } else response.pipe(res)
    })
    this.#requests.add(upstream)
    upstream.on('close',()=>this.#requests.delete(upstream))
    res.on('close',()=>{if(!res.writableEnded)upstream.destroy()})
    req.on('aborted',()=>upstream.destroy())
    upstream.on('error',()=>{if(res.destroyed)return;if(!res.headersSent)res.writeHead(502);res.end('Git Truck unavailable')})
    req.pipe(upstream)
  }
  async close() {
    if(!this.#server)return
    const server=this.#server;this.#server=undefined;this.#starting=undefined
    for(const request of this.#requests)request.destroy()
    this.#requests.clear()
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
  }
}
