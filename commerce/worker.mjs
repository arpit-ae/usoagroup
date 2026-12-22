import html from './page.mjs'
const id=()=>crypto.randomUUID(), now=()=>Date.now()
const json=(value,status=200,headers={})=>Response.json(value,{status,headers:{'Cache-Control':'no-store',...headers}})
function check(ok,message='Access denied',status=403){if(!ok)throw json({error:message},status)}
const clean=(x,n=180)=>String(x??'').trim().slice(0,n)
function email(x){let s=clean(x,254).toLowerCase();check(/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(s),'Enter a valid email',400);return s}
function integer(x,min=0,max=100000000){let v=Number(x);check(Number.isSafeInteger(v)&&v>=min&&v<=max,'Invalid number',400);return v}
async function hash(s){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('')}
async function mail(e,to,subject,text){
 check(e.RESEND_KEY,'Email service is not configured',503)
 const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+e.RESEND_KEY,'Content-Type':'application/json'},body:JSON.stringify({from:'USOA Group <auth@usoagroup.in>',to:[to],subject,text})})
 check(r.ok,'Mail delivery failed',502)
}
// Server-only. Use a dedicated Google OAuth client with openid, email and drive.appdata.
const owner = 'usoagroup@gmail.com'
const api = 'https://www.googleapis.com/drive/v3/files'
const encoder = new TextEncoder()
async function checked(r) {
  if (!r.ok) throw Error('Drive operation failed: '+r.status)
  return r
}
async function businessDrive(env, request=fetch) {
  const {DRIVE_CLIENT_ID,DRIVE_CLIENT_SECRET,DRIVE_REFRESH_TOKEN,DRIVE_KEY_BASE64}=env
  if (![DRIVE_CLIENT_ID,DRIVE_CLIENT_SECRET,DRIVE_REFRESH_TOKEN,DRIVE_KEY_BASE64].every(Boolean)) throw Error('Missing business Drive secrets')
  const key=await crypto.subtle.importKey('raw',Uint8Array.from(atob(DRIVE_KEY_BASE64),x=>x.charCodeAt(0)),{name:'AES-GCM'},false,['encrypt','decrypt'])
  if(key.algorithm.length!==256)throw Error('Expected a 256-bit key')
  const auth=await checked(await request('https://oauth2.googleapis.com/token',{method:'POST',redirect:'manual',body:new URLSearchParams({client_id:DRIVE_CLIENT_ID,client_secret:DRIVE_CLIENT_SECRET,refresh_token:DRIVE_REFRESH_TOKEN,grant_type:'refresh_token'})}))
  const {access_token}=await auth.json()
  if(!access_token)throw Error('Missing access token')
  const call=async (url,opts={})=>checked(await request(url,{...opts,redirect:'manual',headers:{...opts.headers,Authorization:'Bearer '+access_token}}))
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

const redirect='https://usoagroup.in/commerce/storage/callback'
async function storage(e){
 const row=await e.DB.prepare('SELECT * FROM drive_connection WHERE slot=1').first()
 check(row && e.GOOGLE_SECRET && e.GOOGLE_ID,'Business Drive not connected',503)
 const key=await crypto.subtle.importKey('raw',Uint8Array.from(atob(e.DRIVE_TOKEN_KEY),x=>x.charCodeAt(0)),'AES-GCM',false,['decrypt'])
 const token=await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(row.iv)},key,new Uint8Array(row.token))
 return businessDrive({...e,DRIVE_CLIENT_ID:e.GOOGLE_ID,DRIVE_CLIENT_SECRET:e.GOOGLE_SECRET,DRIVE_REFRESH_TOKEN:new TextDecoder().decode(token)})
}
async function connect(req,e,url,cookie){
 check(url.origin==='https://usoagroup.in'&&req.method==='GET')
 check(e.GOOGLE_ID&&e.GOOGLE_SECRET&&e.DRIVE_KEY_BASE64&&e.DRIVE_TOKEN_KEY,'Drive setup pending',503)
 const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}
 const stateCookie='__Host-usoaDrive'
 if(url.pathname==='/commerce/storage/connect'){
 const state=id()
 const query=new URLSearchParams({client_id:e.GOOGLE_ID,redirect_uri:redirect,response_type:'code',scope:'openid email https://www.googleapis.com/auth/drive.appdata',access_type:'offline',prompt:'consent',login_hint:owner,state})
 return new Response(null,{status:302,headers:{...headers,Location:'https://accounts.google.com/o/oauth2/v2/auth?'+query,'Set-Cookie':stateCookie+'='+state+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600'}})
 }
 const code=url.searchParams.get('code')
 check(code&&cookie(stateCookie)&&cookie(stateCookie)===url.searchParams.get('state'))
 const res=await fetch('https://oauth2.googleapis.com/token',{method:'POST',redirect:'manual',body:new URLSearchParams({code,client_id:e.GOOGLE_ID,client_secret:e.GOOGLE_SECRET,redirect_uri:redirect,grant_type:'authorization_code'})})
 const {refresh_token}=await res.json()
 check(res.ok&&refresh_token,'Drive consent required',403)
 const d=await businessDrive({...e,DRIVE_CLIENT_ID:e.GOOGLE_ID,DRIVE_CLIENT_SECRET:e.GOOGLE_SECRET,DRIVE_REFRESH_TOKEN:refresh_token})
 const probe=await d.save(encoder.encode('USOA encrypted storage check'))
 const iv=crypto.getRandomValues(new Uint8Array(12))
 const key=await crypto.subtle.importKey('raw',Uint8Array.from(atob(e.DRIVE_TOKEN_KEY),x=>x.charCodeAt(0)),'AES-GCM',false,['encrypt'])
 const token=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,encoder.encode(refresh_token))
 await e.DB.prepare('INSERT OR REPLACE INTO drive_connection(slot,iv,token,probe) VALUES(1,?,?,?)').bind(iv.buffer,token,JSON.stringify(probe)).run()
 return new Response('USOA Drive connected. Encrypted upload and read-back verified.',{headers:{...headers,'Set-Cookie':stateCookie+'=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0'}})
}
async function drive(e,blob,file){
 const d=await storage(e)
 if(file){
 check(file.id&&file.ref,'File unavailable',404)
 const bytes=await d.read(file.id,file.ref)
 return new Response(bytes,{headers:{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="USOA.pdf"','Cache-Control':'private,no-store'}})
 }
 return d.save(new Uint8Array(await blob.arrayBuffer()))
}
async function handle(req,e,ctx){
 const url=new URL(req.url),path=url.pathname.replace(/^\/commerce(?=\/|$)/,'')||'/',origin=url.origin,base=origin+'/commerce'
 if(['/portal','/portal.html','/portal.js'].includes(url.pathname)){
 if(url.pathname==='/portal.js')return new Response('',{status:410})
 const view=url.searchParams.get('view')
 return Response.redirect('https://usoagroup.in/commerce/'+(view==='admin'?'admin/login':view==='cart'?'cart':'login'),302)
 }
 const q=(sql,...args)=>args.length?e.DB.prepare(sql).bind(...args):e.DB.prepare(sql)
 const list=async(...a)=>(await q(...a).all()).results
 const cookie=name=>req.headers.get('Cookie')?.split('; ').find(v=>v.startsWith(name+'='))?.slice(name.length+1)||''
 const set=(name,v,age)=>name+'='+v+'; Max-Age='+age+'; Path=/; HttpOnly; Secure; SameSite=Lax'
 if(path==='/storage/connect'||path==='/storage/callback')return connect(req,e,url,cookie)
 const owners=(e.OWNERS||'').toLowerCase().split(',').map(s=>s.trim())
 const isOwner=x=>owners.includes(x)
 async function rate(label,max){
 let window=Math.floor(now()/600000)
 let row=await q('INSERT INTO limits VALUES(?,1,?) ON CONFLICT(id) DO UPDATE SET n=n+1 RETURNING n',await hash(label+':'+window),now()+600000).first()
 check(row.n<=max,'Too many attempts. Try again later.',429)
 }
 async function login(address,strong){
 check(!isOwner(address)||strong,'Owner verification required')
 await q('INSERT OR IGNORE INTO accounts(email) VALUES(?)',address).run()
 let a=await q('SELECT * FROM accounts WHERE email=?',address).first()
 check(!a.blocked)
 const key=id()+id(),ttl=strong?28800:604800
 await q('INSERT INTO sessions VALUES(?,?,?,?)',await hash(key),address,now()+ttl*1000,Number(strong)).run()
 return json({ok:true},200,{'Set-Cookie':set('__Host-usoa-session',key,ttl)})
 }
 async function challenge(address,strong){
 await rate('send'+address,4)
 const code=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,'0'),nonce=id()
 await q('INSERT INTO challenges VALUES(?,?,?,?)',await hash(nonce+code),address,now()+300000,strong?'owner':'otp').run()
 await mail(e,address,'USOA sign-in code',code+' is your sign-in code. Expires in five minutes. Do not share it.')
 return set('__Host-usoa-challenge',nonce,300)
 }
 if(path==='/google'){
 check(e.GOOGLE_ID&&e.GOOGLE_SECRET,'Google login is awaiting setup',503)
 const state=id()
 return new Response(null,{status:302,headers:{Location:'https://accounts.google.com/o/oauth2/v2/auth?'+new URLSearchParams({client_id:e.GOOGLE_ID,redirect_uri:base+'/callback',response_type:'code',scope:'openid email',state,prompt:'select_account'}),'Set-Cookie':set('__Host-usoa-state',state,600)}})
 }
 if(path==='/callback'){
 const state=cookie('__Host-usoa-state')
 check(state&&state===url.searchParams.get('state'))
 let r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({code:url.searchParams.get('code'),client_id:e.GOOGLE_ID,client_secret:e.GOOGLE_SECRET,redirect_uri:base+'/callback',grant_type:'authorization_code'})})
 check(r.ok)
 const u=await (await fetch('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+(await r.json()).access_token}})).json()
 check(u.email_verified===true)
 const address=email(u.email),owner=isOwner(address)
 const key=owner?await challenge(address,true):(await login(address,false)).headers.get('Set-Cookie')
 return new Response(null,{status:303,headers:{Location:owner?'/commerce/login?verify=1':'/commerce/account','Set-Cookie':key}})
 }
 if(path!='/api'){
 check(['/','/login','/admin','/admin/login','/account','/cart','/products','/products.html','/documents','/contact','/services','/about'].includes(path),'Page not found',404)
 return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' https:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}})
 }
 check(req.method==='POST'&&req.headers.get('Origin')===origin)
 const form=req.headers.get('Content-Type')?.startsWith('multipart/')?await req.formData():null
 const b=form?Object.fromEntries(form):await req.json(),op=b.op
 if(op==='send'||op==='verify'){
 check(e.RESEND_KEY,'Sign-in is awaiting email setup',503)
 await rate('ip'+req.headers.get('CF-Connecting-IP'),20)
 if(op==='send'){
 let address=email(b.email);check(!isOwner(address),'Owners must sign in with Google first.')
 return json({ok:true},200,{'Set-Cookie':await challenge(address,false)})
 }
 const nonce=cookie('__Host-usoa-challenge');check(nonce)
 await rate(nonce,5)
 const c=await q('DELETE FROM challenges WHERE id=? AND expires>? RETURNING *',await hash(nonce+clean(b.code,6)),now()).first()
 check(c,'Invalid or expired code');return login(c.email,c.kind==='owner')
 }
 const token=await hash(cookie('__Host-usoa-session'))
 const a=await q('SELECT a.*,s.strong FROM sessions s JOIN accounts a ON a.email=s.email WHERE token=? AND expires>? AND blocked=0',token,now()).first()
 const owner=!!a&&isOwner(a.email)&&!!a.strong
 const can=k=>owner||!!a&&a.role==='staff'&&a.permissions.split(',').includes(k)
 const products=await list('SELECT * FROM products'+(can('products')?'':' WHERE active=1'))
 const settings=JSON.parse((await q("SELECT data FROM records WHERE id='site'").first())?.data||'{}')
 if(op==='state'){
 if(!a)return json({products,settings,google:!!(e.GOOGLE_ID&&e.GOOGLE_SECRET),mail:!!e.RESEND_KEY})
 const kinds=['order','ticket','document','expense','quote'].filter(can)
 let rows=await list("SELECT * FROM records WHERE (email=? OR kind IN ("+kinds.map(()=>'?').join(',')+")) AND kind!='site' ORDER BY updated DESC",a.email,...kinds)
 for(const row of rows){row.data=JSON.parse(row.data);delete row.data.file;if(!can(row.kind)){delete row.data.notes;delete row.actor}}
 return json({products,settings,me:{...a,role:owner?'owner':a.role},rows,accounts:can('customers')?await list('SELECT * FROM accounts'):[],history:owner?await list('SELECT * FROM history ORDER BY seq DESC LIMIT 200'):[]})
 }
 check(a,'Please sign in',401)
 const me=a.email
 if(op==='logout'){
 await q(b.all?'DELETE FROM sessions WHERE email=?':'DELETE FROM sessions WHERE token=?',b.all?me:token).run()
 return json({ok:true},200,{'Set-Cookie':set('__Host-usoa-session','',0)})
 }
 if(op==='access'){
 const target=email(b.email);check(owner&&!isOwner(target))
 const permissions=clean(b.permissions).split(',').filter(k=>['order','ticket','document','quote','customers','products','expense'].includes(k)).join(',')
 await e.DB.batch([q('UPDATE accounts SET role=?,permissions=?,blocked=? WHERE email=?',permissions?'staff':'customer',permissions,b.blocked?1:0,target),q('DELETE FROM sessions WHERE email=?',target)])
 return json({ok:true})
 }
 if(op==='profile'){
 const target=owner&&b.email?email(b.email):me
 await q('UPDATE accounts SET profile=? WHERE email=?',JSON.stringify({name:clean(b.name),phone:clean(b.phone),gst:clean(b.gst),address:clean(b.address,900)}),target).run()
 return json({ok:true})
 }
 if(op==='product'){
 check(can('products')&&clean(b.name))
 await q('INSERT INTO products VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,price=excluded.price,stock=excluded.stock,minimum=excluded.minimum,active=excluded.active',clean(b.id)||id(),clean(b.name),integer(b.price),integer(b.stock,-1),integer(b.minimum,1),b.active?1:0).run()
 return json({ok:true})
 }
 const old=b.id?await q('SELECT * FROM records WHERE id=?',clean(b.id)).first():null
 if(b.id)check(old,'Record not found',404)
 const prev=JSON.parse(old?.data||'{}')
 if(op==='download'){
 check(old?.kind==='document'&&!prev.revoked&&(can('document')||old.email===me))
 return drive(e,null,prev.file)
 }
 const kind=op
 check(['order','document','quote','ticket','site','expense','cart'].includes(kind))
 const key=kind==='site'?'site':kind==='cart'?'cart-'+me:old?.id||id()
 const admin=can(kind)
 if(old)check(old.kind===kind&&admin&&kind!=='cart')
 const target=admin&&b.email?email(b.email):old?.email||me
 let data={},batch=[]
 if(kind==='site'){
 check(owner)
 for(const k of ['title','headline','phone','contact','address','terms','bank','services','about'])data[k]=clean(b[k],1500)
 }else if(kind==='cart'){
 check(Array.isArray(JSON.parse(b.wish))&&typeof JSON.parse(b.items)==='object'&&b.items.length<=12000&&b.wish.length<=4000,'Cart too large',400)
 data={items:clean(b.items,12000),wish:clean(b.wish,4000)}
 }else if(kind==='document'){
 check(admin)
 if(old)data={...prev,revoked:true}
 else{
 check(form&&b.file?.type==='application/pdf'&&b.file.size<=10485760&&await b.file.slice(0,5).text()==='%PDF-','Select a PDF up to 10 MB',400)
 data={title:clean(b.title),file:await drive(e,b.file),revoked:false}
 }
 }else if(kind==='expense'){
 check(admin);data={amount:integer(b.amount),title:clean(b.title)}
 }else if(kind==='order'){
 check(Array.isArray(b.items)&&b.items.length&&b.items.length<=60,'Check the cart',400)
 const status=admin?clean(b.status)||'New':'New'
 check(['New','Confirmed','Processing','Packed','Dispatched','Delivered','Cancelled','Returned','Archived'].includes(status))
 const seen=new Set()
 const items=b.items.map(x=>{
 const p=products.find(v=>v.id===x.id)
 check(p&&!seen.has(p.id)&&(p.active||admin),'Unavailable or duplicate product',400);seen.add(p.id)
 return {id:p.id,name:p.name,qty:integer(x.qty,admin?1:p.minimum,10000),price:admin&&x.price!=null?integer(x.price):p.price}
 })
 const discount=admin?integer(b.discount||0):0,shipping=admin?integer(b.shipping||0):0,gst=admin?integer(b.gst||0,0,100):0
 const base=integer(items.reduce((s,x)=>s+x.price*x.qty,0)-discount)
 const total=integer(Math.round(base*(100+gst)/100)+shipping)
 const paid=admin?integer(b.paid??prev.paid??0,0,total):0
 data={items,status,discount,shipping,gst,total,paid,address:clean(b.address,800),tracking:admin?clean(b.tracking):'',notes:admin?clean(b.notes,800):'',created:prev.created||now()}
 check(data.address,'Delivery address required',400)
 const units=(o,k)=>['Cancelled','Returned'].includes(o.status)?0:o.items?.find(x=>x.id===k)?.qty||0
 for(const k of new Set([...seen,...(prev.items||[]).map(x=>x.id)])){
 const diff=units(data,k)-units(prev,k)
 if(diff)batch.push(q('UPDATE products SET stock=CASE WHEN stock-? < 0 THEN -2 ELSE stock-? END WHERE id=? AND stock>=0',diff,diff,k))
 }
 }else{
 data={text:old?prev.text:clean(b.text,1600),reply:admin?clean(b.reply,1600):'',status:admin?clean(b.status)||'Open':'Open'}
 check(data.text,'Message required',400)
 }
 const values=[target,JSON.stringify(data),now(),me]
 if(kind==='site'||kind==='cart'){
 await q('INSERT INTO records(id,kind,email,data,updated,actor) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated=excluded.updated,actor=excluded.actor,version=version+1',key,kind,...values).run()
 }else{
 if(old){
 check(b.version===old.version,'Refresh before editing',409)
 batch.unshift(q('UPDATE records SET email=?,data=?,updated=?,actor=?,version=CASE WHEN version=? THEN version+1 ELSE NULL END WHERE id=?',...values,b.version,key))
 }else batch.unshift(q('INSERT INTO records(id,kind,email,data,updated,actor) VALUES(?,?,?,?,?,?)',key,kind,...values))
 try{await e.DB.batch(batch)}catch(err){if(/constraint/i.test(err.message))throw json({error:'Stock or record changed. Refresh and retry.'},409);throw err}
 if(e.RESEND_KEY&&kind!=='expense')ctx.waitUntil(mail(e,target,'USOA '+kind+' update','Reference '+key+' • '+(data.status||'Document updated')+'\n'+base+'/account').catch(()=>console.warn('Delivery failed')))
 }
 return json({id:key})
}
export default {
 async fetch(req,e,ctx){try{return await handle(req,e,ctx)}catch(err){return err instanceof Response?err:json({error:'Request failed. Please retry.'},500)}},
 async scheduled(event,e){
 for(const table of ['sessions','challenges','limits'])await e.DB.prepare('DELETE FROM '+table+' WHERE expires<?').bind(now()).run()
 if(!e.DRIVE_TOKEN_KEY||!await e.DB.prepare('SELECT slot FROM drive_connection').first())return
 const backup={}
 for(const table of ['accounts','products','records','history','business_invoices','business_documents','payment_orders'])backup[table]=(await e.DB.prepare('SELECT * FROM '+table).all()).results
 const pointer=await drive(e,new Blob([JSON.stringify(backup)],{type:'application/json'}))
 await e.DB.prepare('INSERT INTO drive_backups(created,pointer) VALUES(?,?)').bind(now(),JSON.stringify(pointer)).run()
 }
}

import { WorkerEntrypoint } from 'cloudflare:workers'
export class BusinessStorage extends WorkerEntrypoint {
 async save(bytes){
  const d=await storage(this.env)
  return JSON.stringify(await d.save(new Uint8Array(bytes)))
 }
 async read(pointer){
  const {id,ref}=JSON.parse(pointer)
  return (await storage(this.env)).read(id,ref)
 }
 async identity(token){
  if(!token)return null
  return this.env.DB.prepare('SELECT a.email AS id,a.email,s.strong FROM sessions s JOIN accounts a ON a.email=s.email WHERE token=? AND expires>? AND blocked=0').bind(await hash(token),now()).first()
 }
}
