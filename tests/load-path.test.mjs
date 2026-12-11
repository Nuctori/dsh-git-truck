import test from 'node:test'
import assert from 'node:assert/strict'
import {GitTruckServer} from '../src/git-truck-server.js'
test('missing selected repository is reported before spawning Git Truck',async()=>{
 let spawned=false
 const manager=new GitTruckServer({spawn:()=>{spawned=true;throw Error('spawn called')},exists:()=>false})
 const result=await manager.prepare('E:\\missing-repository')
 assert.equal(result.status,'failed')
 assert.match(result.error,/directory.*not.*exist|not.*found/i)
 assert.equal(spawned,false)
})
