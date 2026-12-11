import test from 'node:test'
import assert from 'node:assert/strict'
import { authorizeRequest, rewriteLocation } from '../src/proxy-policy.js'

const origin='http://127.0.0.1:9000'
const check=(target,method='GET',headers={})=>authorizeRequest({target,method,headers:{host:'127.0.0.1:9000',...headers},origin,secret:'valid'})
test('policy separates public static permission from credentials and boot cookie issuance',()=>{
 assert.deepEqual(check('/assets/app.js?__dsh_truck=wrong'),{status:200,authorized:false,staticAsset:true,boot:false})
 assert.deepEqual(check('/api/x?__dsh_truck=wrong'),{status:401,authorized:false,staticAsset:false,boot:false})
 assert.deepEqual(check('/view?__dsh_truck=valid'),{status:200,authorized:true,staticAsset:false,boot:true})
 assert.equal(check('/view','GET',{cookie:'other=x; dsh_truck=valid'}).boot,false)
 assert.equal(check('/api/x','POST',{cookie:'dsh_truck=valid',origin:'https://outside.example'}).status,403)
 assert.equal(check('/api/x','POST',{cookie:'dsh_truck=valid',origin}).status,200)
})
test('policy rejects hostile authorities and malformed or traversing targets',()=>{
 assert.equal(check('/assets/app.js','GET',{host:'outside.example'}).status,403)
 for(const target of ['//outside.example/','/http://outside.example/','/%ZZ','/assets/%2e%2e/api/data.js'])assert.notEqual(check(target).status,200,target)
})
test('relative redirect resolution preserves path without issuing credentials to anonymous callers',()=>{
 const request='http://127.0.0.1:3000/dir/page?path=x'
 assert.equal(rewriteLocation('next',request,'valid',false),'/dir/next')
 assert.equal(rewriteLocation('next',request,'valid',true),'/dir/next?__dsh_truck=valid')
 assert.equal(rewriteLocation('https://outside.example/',request,'valid',true),'https://outside.example/')
})
