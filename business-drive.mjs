// Server-only. Use a dedicated Google OAuth client with openid, email and drive.appdata.
const owner = 'usoagroup@gmail.com'
const api = 'https://www.googleapis.com/drive/v3/files'
const encoder = new TextEncoder()
async function checked(r) {
  if (!r.ok) throw Error('Drive operation failed: '+r.status)
  return r
}
export async function businessDrive(env, request=fetch) {
  const {DRIVE_CLIENT_ID,DRIVE_CLIENT_SECRET,DRIVE_REFRESH_TOKEN,DRIVE_KEY_BASE64}=env
  if (![DRIVE_CLIENT_ID,DRIVE_CLIENT_SECRET,DRIVE_REFRESH_TOKEN,DRIVE_KEY_BASE64].every(Boolean)) throw Error('Missing business Drive secrets')
  const key=await crypto.subtle.importKey('raw',Uint8Array.from(atob(DRIVE_KEY_BASE64),x=>x.charCodeAt(0)),{name:'AES-GCM'},false,['encrypt','decrypt'])
  if(key.algorithm.length!==256)throw Error('Expected a 256-bit key')
  const auth=await checked(await request('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',body:new URLSearchParams({client_id:DRIVE_CLIENT_ID,client_secret:DRIVE_CLIENT_SECRET,refresh_token:DRIVE_REFRESH_TOKEN,grant_type:'refresh_token'})}))
  const {access_token}=await auth.json()
  if(!access_token)throw Error('Missing access token')
  const call=async (url,opts={})=>checked(await request(url,{...opts,redirect:'error',headers:{...opts.headers,Authorization:'Bearer '+access_token}}))
  const user=await (await call('https://openidconnect.googleapis.com/v1/userinfo')).json()
  if(user.email_verified!==true||user.email!==owner)throw Error('Wrong storage account')
  const aad=(ref)=>encoder.encode('usoa:v1:'+owner+':'+ref)
  async function read(id,ref){
    if(!/^[a-zA-Z0-9_-]+$/.test(id))throw Error('Invalid file id')
    const raw=new Uint8Array(await (await call(api+'/'+id+'?alt=media')).arrayBuffer())
    return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.slice(0,12),additionalData:aad(ref)},key,raw.slice(12)))
  }
  async function save(bytes){
    if(!(bytes instanceof Uint8Array)||bytes.length>10485760)throw Error('Expected a chunk of up to 10 MiB')
    const ref=crypto.randomUUID(),iv=crypto.getRandomValues(new Uint8Array(12))
    const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(ref)},key,bytes)
    const boundary=crypto.randomUUID()
    const meta={name:ref+'.usoa',parents:['appDataFolder'],mimeType:'application/octet-stream'}
    const body=new Blob(['--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify(meta)+'\r\n--'+boundary+'\r\nContent-Type: application/octet-stream\r\n\r\n',iv,encrypted,'\r\n--'+boundary+'--\r\n'])
    const r=await call('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body})
    const {id}=await r.json()
    const copy=await read(id,ref)
    if(copy.length!==bytes.length||copy.some((b,i)=>b!==bytes[i]))throw Error('Read-back failed')
    return {id,ref}
  }
  return {save,read}
}
