import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

function moduleOf(){let definition;vm.runInNewContext(readFileSync(new URL('../client.js',import.meta.url),'utf8'),{window:{__ModuleLoader__:{load:d=>definition=d}},console,AbortController,URL});return definition.factory(()=>({createElement:(type,props,...children)=>({type,props:props||{},children})}))}
function flatten(tree){return [tree,...(tree?.children||[]).flat(Infinity).filter(x=>x&&typeof x==='object').flatMap(flatten)]}
test('repository chooser remains available for failure and defaults to the real session path',()=>{
 const m=moduleOf(); const tree=m.__testing.renderRepositoryPicker({cwd:'J:\\旧宇宙',selected:'D:\\other',draft:'D:\\other',recent:['D:\\other']});
 const nodes=flatten(tree)
 assert.ok(nodes.some(n=>n.type==='input'&&n.props.value==='D:\\other'))
 assert.ok(nodes.some(n=>n.type==='button'&&String(n.children).includes('Use Session')))
 assert.ok(nodes.some(n=>n.type==='form'))
 assert.ok(nodes.some(n=>n.type==='datalist'))
})
test('repository controls use a compact row and callbacks actually submit and restore',()=>{
 const m=moduleOf();const calls=[]
 const tree=m.__testing.renderRepositoryPicker({cwd:'J:\\旧宇宙',selected:'J:\\旧宇宙',draft:'D:\\repo',recent:[],onOpen:p=>calls.push(p),onSession:()=>calls.push('session')})
 tree.props.onSubmit({preventDefault(){}})
 const button=flatten(tree).find(n=>n.type==='button'&&String(n.children).includes('Use Session'))
 button.props.onClick()
 assert.equal(JSON.stringify(calls),'["D:\\\\repo","session"]')
 assert.equal(tree.props.style.display,'grid')
 assert.ok(!flatten(tree).some(n=>n.type==='span'&&n.props.title==='J:\\旧宇宙'),'do not repeat selected path in another row')
 const submit=flatten(tree).find(n=>n.type==='button'&&n.props.type==='submit')
 assert.notEqual(submit.props.style.border,'none','primary action must be visibly a button')
})

test('recent repositories are bounded, unique and keyed by real paths',()=>{
 const m=moduleOf(); const recent=m.__testing.updateRecent(['A','B','A'], 'B');
 assert.equal(JSON.stringify(recent),'["B","A"]')
 assert.equal(m.__testing.updateRecent(Array.from({length:20},(_,i)=>String(i)),'next').length,8)
})
test('successful prepare preserves isolated view URL independently of upstream open URL',async()=>{
 const m=moduleOf();const result=await m.__testing.loadPanel(async()=>({status:200,json:async()=>({status:'ready',url:'http://localhost:3000/view',viewUrl:'http://127.0.0.1:9999/view?key=x',root:'J:\\旧宇宙'})}),'J:\\旧宇宙');
 assert.equal(result.viewUrl,'http://127.0.0.1:9999/view?key=x')
})
