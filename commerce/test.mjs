import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import worker from './worker.mjs'
const db=new DatabaseSync(':memory:')
db.exec(readFileSync('schema.sql','utf8'))
const env={OWNERS:'owner@example.com',DB:{prepare(sql){
const st=db.prepare(sql);let args=[]
return {bind(...a){args=a;return this},run(){return st.run(...args)},all(){return {results:st.all(...args)}},first(){return st.get(...args)}}
},batch(st){db.exec('BEGIN');try{st.forEach(s=>s.run());db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}}}}
for(let name of ['a','b','owner','staff']){
 let who=name+'@example.com'
 db.prepare('INSERT INTO accounts(email) VALUES(?)').run(who)
 db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(requireHash(name),who,Date.now()+600000,Number(name==='owner'))
}
import {createHash} from 'node:crypto'
function requireHash(s){return createHash('sha256').update(s).digest('hex')}
async function call(user,op,data={},status=200){
 const r=await worker.fetch(new Request('https://test/api',{method:'POST',headers:{Origin:'https://test',Cookie:'__Host-usoa-session='+user},body:JSON.stringify({op,...data})}),env,{})
 let j=await r.json();assert.equal(r.status,status,op+JSON.stringify(j).slice(0,100));return j
}
assert.equal((await call('','state')).products.length,8)
await call('','order',{},401)
await call('a','access',{email:'a@example.com'},403)
await call('owner','access',{email:'owner@example.com'},403)
await call('a','product',{name:'x'},403)
await call('owner','product',{id:'honey500',name:'Honey',stock:2,price:39900,minimum:1,active:true})
const order={items:[{id:'honey500',qty:2,price:1}],address:'Test',paid:1,email:'b@example.com'}
const {id}=await call('a','order',order)
await call('a','order',order,409)
assert.equal((await call('b','state')).rows.length,0)
let r=(await call('a','state')).rows[0]
assert.equal(r.data.total,79800);assert.equal(r.data.paid,0)
await call('b','order',{...order,id,version:1},403)
await call('staff','order',{...order,id,version:1},403)
await call('owner','order',{...order,id,version:1,status:'Cancelled',notes:'Private',email:r.email})
await call('owner','order',{...order,id,version:1},409)
assert.equal((await call('a','state')).rows[0].data.notes,undefined)
assert.equal((await call('owner','state')).history.length,2)
assert.equal((await call('a','state')).products.find(x=>x.id==='honey500').stock,2)
await call('owner','access',{email:'b@example.com',blocked:true})
await call('b','order',order,401)
console.log('Portal tests passed')
if(process.argv.includes('--serve')){
const {createServer}=await import('node:http')
createServer(async(req,res)=>{
 const a=[];for await(let x of req)a.push(x)
 const r=await worker.fetch(new Request('http://localhost:8181'+req.url,{method:req.method,headers:{...req.headers,Cookie:'__Host-usoa-session='+(req.headers['x-test']||'')},body:a.length?Buffer.concat(a):undefined}),env,{})
 res.writeHead(r.status,Object.fromEntries(r.headers));res.end(await r.text())
}).listen(8181,'127.0.0.1')
}
