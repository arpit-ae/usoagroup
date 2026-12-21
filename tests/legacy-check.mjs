import w from '../worker.js'
import {hashDocumentPin} from '../documents-api.js'
import assert from 'node:assert/strict'
let env={CASHFREE_CLIENT_ID:'fixture',CASHFREE_CLIENT_SECRET:'fixture',CASHFREE_ENV:'sandbox',DOCS_SUPABASE_URL:'https://fixture.supabase.co',DOCS_SUPABASE_SERVICE_ROLE_KEY:'test',DOCS_VPIN_LOOKUP_KEY:'x'.repeat(52)}
let vpin='TestDoc2026',doc={id:crypto.randomUUID(),content_type:'application/pdf',storage_path:'sample.pdf',original_name:'sample.pdf',vpin_hash:await hashDocumentPin(vpin,env.DOCS_VPIN_LOOKUP_KEY)}
env.DOCS_ADMIN_UPIN_HASH=doc.vpin_hash
let amount
global.fetch=async(url,o)=>{
 if(url.includes('sandbox.cashfree.com')){let p=JSON.parse(o.body);amount=p.order_amount;return Response.json({order_id:p.order_id,payment_session_id:'test'})}
 if(url.includes('docs_take_attempt'))return Response.json(true)
 if(url.includes('/rest/v1/documents'))return Response.json([doc])
 if(url.includes('object/sign/'))return o.method==='POST'?Response.json({signedURL:'/object/sign/sample'}):new Response('sample')
 throw Error('unexpected request')
}
async function check(path,status,data,cookie=''){
 let r=await w.fetch(new Request('https://example.org/api/'+path,{method:data?'POST':'GET',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(data)}),env)
 assert.equal(r.status,status,path+' '+r.status);return r
}
await check('products',200)
await check('create-order',400,{productId:'missing'})
let r=await check('create-order',200,{productId:'honey500',customer:{name:'Demo User',email:'demo@example.org',phone:'9000000000'}})
assert.equal(amount,399);assert.equal((await r.json()).payment_session_id,'test')
await check('cashfree-webhook',401,{})
console.log('Order checks passed')
await check('documents/verify',400,{vpin:'short'})
r=await check('documents/verify',200,{vpin})
let link=(await r.json()).documentUrl.slice(5),cookie=r.headers.get('set-cookie').split(';')[0]
await check(link,401)
assert.equal(await (await check(link,200,undefined,cookie)).text(),'sample')
assert.match((await check(link+'&download=1',200,undefined,cookie)).headers.get('content-disposition'),/attachment/)
console.log('Document checks passed')
