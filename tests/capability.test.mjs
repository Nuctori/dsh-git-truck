import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {capabilityRuntime} from '../src/responsive-view.js'

test('scoped runtime tags fetch Request and history but never external URLs',async()=>{
 const calls=[],historyCalls=[],listeners={}
 const context={URL,Request,HTMLFormElement:class{},location:{href:'http://127.0.0.1:9999/view?path=x',origin:'http://127.0.0.1:9999'},window:{fetch:async(input,init)=>{calls.push({input,init});return{ok:true}}},history:{pushState:(s,t,u)=>historyCalls.push(u),replaceState:(s,t,u)=>historyCalls.push(u)},document:{addEventListener:(name,fn)=>listeners[name]=fn}}
 vm.runInNewContext(capabilityRuntime('secret'),context)
 await context.window.fetch('/api/status')
 await context.window.fetch(new Request('http://127.0.0.1:9999/view',{method:'POST',body:'refresh=true'}))
 await context.window.fetch('https://outside.example/info')
 assert.equal(new URL(calls[0].input).searchParams.get('__dsh_truck'),'secret')
 assert.equal(new URL(calls[1].input.url).searchParams.get('__dsh_truck'),'secret')
 assert.equal(calls[1].input.method,'POST')
 assert.equal(await calls[1].input.text(),'refresh=true')
 assert.equal(calls[2].input,'https://outside.example/info')
 context.history.pushState(null,'','/view?branch=main')
 assert.equal(new URL(historyCalls[0]).searchParams.get('__dsh_truck'),'secret')
 const link={href:'https://outside.example/'};listeners.click({target:{closest:()=>link}})
 assert.equal(link.href,'https://outside.example/')
 const internal={href:'http://127.0.0.1:9999/view?branch=dev'}
 listeners.click({target:{closest:()=>internal}})
 assert.equal(new URL(internal.href).searchParams.get('__dsh_truck'),'secret')
 class Form extends context.HTMLFormElement {
   action='http://127.0.0.1:9999/view'; input=null
   querySelector(){return this.input}
   append(input){this.input=input}
 }
 context.document.createElement=()=>({})
 const form=new Form();listeners.submit({target:form});listeners.submit({target:form})
 assert.equal(form.input.value,'secret')
 assert.equal(form.input.type,'hidden')
 assert.equal(new URL(form.action).searchParams.get('__dsh_truck'),'secret')
})
