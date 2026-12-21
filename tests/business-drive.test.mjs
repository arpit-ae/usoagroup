import {businessDrive} from '../business-drive.mjs'
import assert from 'node:assert/strict'
const env={DRIVE_CLIENT_ID:'fixture',DRIVE_CLIENT_SECRET:'fixture',DRIVE_REFRESH_TOKEN:'fixture',DRIVE_KEY_BASE64:Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64')}
let email='wrong@example.org',data
async function mock(url,o){
 if(url.endsWith('/token'))return Response.json({access_token:'test'})
 if(url.endsWith('/userinfo'))return Response.json({email,email_verified:true})
 if(url.includes('/upload/')){
 const wire=Buffer.from(await o.body.arrayBuffer())
 data=wire.subarray(wire.indexOf('\r\n\r\n',wire.indexOf('\r\n\r\n')+4)+4,wire.lastIndexOf('\r\n--'))
 return Response.json({id:'fixture'})
 }
 return new Response(data)
}
await assert.rejects(businessDrive(env,mock),/Wrong storage account/)
assert.equal(data,undefined)
email='usoagroup@gmail.com'
const d=await businessDrive(env,mock)
const input=new TextEncoder().encode('Example customer record')
const {id,ref}=await d.save(input)
assert(!data.includes(input))
assert.deepEqual(await d.read(id,ref),input)
await assert.rejects(d.read(id,'other'))
data[15]^=1
await assert.rejects(d.read(id,ref))
console.log('Business Drive offline checks passed')
