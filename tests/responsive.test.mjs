import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { ResponsiveView, adaptHtml, RESPONSIVE_CSS } from '../src/responsive-view.js'

test('cookie-free frame keeps capability through redirects and bootstraps assets and data', async () => {
 const upstream=http.createServer((req,res)=>{
  if(req.url.startsWith('/start')){res.writeHead(302,{location:'/view?path=x'});res.end();return}
  if(req.url.startsWith('/assets/')){res.setHeader('content-type','application/javascript');res.end('export{}');return}
  res.setHeader('content-type','text/html');res.end('<html><head></head><body>ready</body></html>')
 })
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));const view=new ResponsiveView()
 try {
  const url=await view.open(`http://127.0.0.1:${upstream.address().port}/start`)
  const response=await fetch(url,{redirect:'manual'})
  const location=response.headers.get('location')
  assert.ok(new URL(location,url).searchParams.get('__dsh_truck'),'redirect must retain capability without cookie')
  const page=await fetch(new URL(location,url));assert.equal(page.status,200)
  const html=await page.text();assert.match(html,/data-dsh-truck-capability/)
  const origin=new URL(url).origin
  assert.equal((await fetch(origin+'/assets/main.js')).status,200)
  assert.equal((await fetch(origin+'/api/data')).status,401)
  const secret=new URL(url).searchParams.get('__dsh_truck')
  assert.equal((await fetch(origin+'/api/data?__dsh_truck='+secret)).status,200)
 }finally{await view.close();upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve))}
})

test('anonymous asset redirect cannot mint a capability and relative redirects keep their directory', async()=>{
 const upstream=http.createServer((req,res)=>{res.writeHead(302,{location:req.url.startsWith('/assets/')?'/view':'next'});res.end()})
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));const view=new ResponsiveView()
 try {
  const url=await view.open(`http://127.0.0.1:${upstream.address().port}/dir/page`)
  const local=new URL(url).origin
  const wrong=await fetch(local+'/assets/missing.js?__dsh_truck=WRONG',{redirect:'manual'})
  assert.equal(wrong.headers.get('set-cookie'),null,'wrong token must never mint a valid cookie')
  const asset=await fetch(local+'/assets/missing.js',{redirect:'manual'})
  assert.equal(new URL(asset.headers.get('location'),local).searchParams.has('__dsh_truck'),false)
  assert.equal(asset.headers.get('set-cookie'),null)
  const redirect=await fetch(url,{redirect:'manual'})
  assert.equal(new URL(redirect.headers.get('location'),local).pathname,'/dir/next')
 }finally{await view.close();upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve))}
})

test('HTML gains a viewport-aware adapter without altering upstream scripts', () => {
  const input='<html><head><title>Git Truck</title></head><body><script src="/assets/app.js"></script></body></html>'
  const html=adaptHtml(input)
  assert.match(html,/data-dsh-truck-responsive/)
  assert.match(html, /\/assets\/app\.js/)
  assert.match(RESPONSIVE_CSS, /max-width:\s*1023px/)
  assert.match(RESPONSIVE_CSS, /grid-area:chart/)
  assert.match(RESPONSIVE_CSS, /minmax\(0,\s*1fr\)/)
  assert.doesNotMatch(RESPONSIVE_CSS, /zoom:|scale\(/)
})

test('HTML title preserves UTF8 split across upstream chunks', async () => {
 const bytes=Buffer.from('<html><head><title>仓库</title></head><body>ok</body></html>')
 const split=bytes.indexOf(Buffer.from('仓'))+1
 const upstream=http.createServer((req,res)=>{res.setHeader('content-type','text/html');res.write(bytes.subarray(0,split));setTimeout(()=>res.end(bytes.subarray(split)),20)})
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve)); const view=new ResponsiveView()
 try {const response=await fetch(await view.open(`http://127.0.0.1:${upstream.address().port}/view`));assert.match(await response.text(),/<title>仓库<\/title>/)}
 finally {await view.close();upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve))}
})

test('HTML loading shell streams before analysis finishes and disconnect cancels upstream', async () => {
  let complete
  let closed
  const ended=new Promise(resolve=>closed=resolve)
  const upstream=http.createServer((req,res)=>{
    res.on('close',closed)
    res.writeHead(200,{'content-type':'text/html'})
    res.write('<html><head></head><body>SHELL')
    complete=()=>res.end('TAIL</body></html>')
  })
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve))
  const view=new ResponsiveView()
  try {
    const url=await view.open(`http://127.0.0.1:${upstream.address().port}/view`)
    let client
    const first=new Promise((resolve,reject)=>{client=http.get(url,res=>res.once('data',c=>resolve(String(c))));client.on('error',reject)})
    const shell=await Promise.race([first,new Promise(resolve=>setTimeout(()=>resolve('TIMEOUT'),200))])
    assert.notEqual(shell,'TIMEOUT','loading shell must not wait for analysis tail')
    assert.match(shell,/data-dsh-truck-responsive/)
    client.destroy()
    const cancelled=await Promise.race([ended.then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),200))])
    assert.equal(cancelled,true)
  } finally {complete?.();await view.close();upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve))}
})

test('isolated view forwards HTML, assets, actions and redirects with admission fencing', async () => {
  const upstream=http.createServer((req,res)=>{
    if(req.url==='/redirect'){res.writeHead(302,{location:'/view?path=x'});res.end();return}
    if(req.url==='/asset.js'){res.setHeader('content-type','application/javascript');res.end('export const value=1');return}
    if(req.method==='POST'){let body='';req.on('data',c=>body+=c);req.on('end',()=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({body}))});return}
    res.setHeader('content-type','text/html');res.end('<html><head></head><body>actual upstream</body></html>')
  })
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve))
  const origin=`http://127.0.0.1:${upstream.address().port}`
  const view=new ResponsiveView()
  try {
    const url=await view.open(`${origin}/view?path=x`)
    assert.notEqual(new URL(url).origin,origin)
    const response=await fetch(url)
    assert.equal(response.status,200)
    assert.match(await response.text(),/data-dsh-truck-responsive/)
    const cookie=response.headers.get('set-cookie').split(';')[0]
    const local=new URL(url).origin
    assert.equal((await fetch(local+'/asset.js')).status,401)
    assert.equal((await fetch(local+'/asset.js',{headers:{cookie}})).status,200)
    const redirect=await fetch(local+'/redirect',{headers:{cookie},redirect:'manual'})
    assert.equal(redirect.status,302)
    assert.equal(new URL(redirect.headers.get('location'),local).pathname,'/view')
    assert.ok(new URL(redirect.headers.get('location'),local).searchParams.get('__dsh_truck'))
    const post=await fetch(local+'/view',{method:'POST',headers:{cookie,origin:local},body:'refresh=true'})
    assert.deepEqual(await post.json(),{body:'refresh=true'})
    assert.equal((await fetch(local+'/view',{method:'POST',headers:{cookie,origin:'https://evil.example'},body:'x'})).status,403)
    assert.equal((await fetch(local+'/http://evil.example/',{headers:{cookie}})).status,400)
    const denied = await new Promise((resolve,reject)=>{http.get(local+'/asset.js',{headers:{cookie,host:'evil.example'}},res=>{res.resume();resolve(res.statusCode)}).on('error',reject)})
    assert.equal(denied,403)
  } finally {await view.close(); await new Promise(resolve=>upstream.close(resolve))}
})
