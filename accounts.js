'use strict';
const crypto = require('node:crypto');
const scrypt = require('node:util').promisify(crypto.scrypt);
const sessions = new Map(), attempts = new Map();
const expireAfter = 7 * 86400000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
function fail(status, message) { throw Object.assign(new Error(message), {status}); }
async function passwordHash(password, salt) {
  const key = await scrypt(password, salt, 64, {N:32768,r:8,p:3,maxmem:64*1024*1024});
  return salt + '.' + key.toString('hex');
}
let hashing = 0;
async function hash(password, salt = crypto.randomBytes(16).toString('hex')) {
  if (hashing >= 3) fail(429,'Server busy. Try again shortly.');
  hashing++;
  try { return await passwordHash(password,salt); } finally { hashing--; }
}
function limit(key,max) {
  const now=Date.now(), entry=attempts.get(key);
  if (!entry || entry.until<=now) attempts.set(key,{count:1,until:now+300000});
  else if (++entry.count>max) fail(429,'Too many attempts. Try again in five minutes.');
}
setInterval(()=>{
  const now=Date.now();
  for(const [k,v] of attempts) if(v.until<=now) attempts.delete(k);
  for(const [k,v] of sessions) if(v.until<=now) sessions.delete(k);
},60000).unref();
module.exports = function accountAPI(env=process.env, transport=fetch) {
  const host=(env.SUPABASE_URL||'').replace(/\/$/,''), secret=env.SUPABASE_SECRET_KEY;
  const enabled=Boolean(host && secret);
  async function db(table,query,method='GET',body) {
    const headers={apikey:secret,'Content-Type':'application/json',Prefer:'return=representation'};
    if(secret.startsWith('eyJ')) headers.Authorization='Bearer '+secret;
    const res=await transport(host+'/rest/v1/'+table+'?'+new URLSearchParams(query),{
      method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
    if (res.status===409) return null;
    if (!res.ok) fail(503,'Account database unavailable. Check the database setup and retry.');
    return res.json();
  }
  function signed(req) {
    const key=digest((req.headers.authorization||'').replace(/^Bearer /,''));
    const session=sessions.get(key);
    if (!session || session.until<=Date.now()) fail(401,'Log in again to sync your character.');
    return session;
  }
  function openSession(user) {
    const token=crypto.randomBytes(32).toString('hex');
    sessions.set(digest(token),{id:user.id,username:user.username,until:Date.now()+expireAfter});
    return {token,id:user.id,username:user.username};
  }
  async function handle(req,path) {
    if(path==='status' && req.method==='GET') return {enabled};
    if(!enabled) fail(503,'Account saves need database setup on the host.');
    if(path==='slots' && req.method==='GET'){
      const s=signed(req);
      const slots=await db('gwen_slots',{owner_id:'eq.'+s.id,select:'slot,revision,mutation,payload'});
      return {id:s.id,username:s.username,slots};
    }
    if(req.method!=='POST') fail(405,'Unsupported request.');
    if(!/^application\/json\b/i.test(req.headers['content-type']||'')) fail(415,'Expected JSON.');
    const parts=[];let size=0;
    for await(const part of req){size+=part.length;if(size>1024*1024)fail(413,'Save exceeds 1 MB.');parts.push(part);}
    let b;try{b=JSON.parse(Buffer.concat(parts).toString());}catch{fail(400,'Invalid request.');}
    if(!b || typeof b!=='object' || Array.isArray(b))fail(400,'Invalid request.');
    if(path==='logout'){signed(req);sessions.delete(digest(req.headers.authorization.slice(7)));return {};}
    if(path==='save'){
      const s=signed(req);
      if(!Number.isInteger(b.slot)||b.slot<1||b.slot>3||!Number.isSafeInteger(b.revision)||b.revision<0||
        b.revision>=2147483647||!uuid.test(b.mutation)||b.schema!==3)fail(400,'Unsupported save request. Refresh the game.');
      const d=b.payload;
      if(d!==null && (!d || d.format!=='Gwenstory-Save'||!Number.isInteger(d.version)||d.version<1||d.version>3||
        typeof d.name!=='string'||!d.inv||!d.stats||!Number.isInteger(d.level))) fail(400,'Unsupported character format.');
      const where={owner_id:'eq.'+s.id,slot:'eq.'+b.slot};
      const values={payload:d,mutation:b.mutation,revision:b.revision+1};
      const result=b.revision===0?await db('gwen_slots',{},'POST',{owner_id:s.id,slot:b.slot,...values}):
        await db('gwen_slots',{...where,revision:'eq.'+b.revision},'PATCH',values);
      if(result?.length)return {revision:values.revision};
      const [latest]=await db('gwen_slots',{...where,select:'revision,mutation'});
      if(latest?.mutation===b.mutation)return {revision:latest.revision};
      fail(409,'Another session changed this slot. Export your local copy and reload.');
    }
    if(!['login','register','recover'].includes(path))fail(404,'Unknown account action.');
    limit('ip:'+req.socket.remoteAddress,90);
    const name=typeof b.username==='string'?b.username.trim().toLowerCase():'';
    if(!/^[a-z0-9_]{3,24}$/.test(name))fail(400,'Use 3–24 letters, numbers or underscores for your username.');
    limit('name:'+name,15);
    if(typeof b.password!=='string'||b.password.length<8||b.password.length>128)fail(400,'Use a password between 8 and 128 characters.');
    if(path==='register'){
      if(env.ROOM_KEY && b.room!==env.ROOM_KEY)fail(403,'Enter the room key from your host.');
      const recovery=crypto.randomBytes(16).toString('hex');
      const users=await db('gwen_accounts',{},'POST',{username:name,password_hash:await hash(b.password),recovery_hash:digest(recovery)});
      if(!users)fail(409,'That username is already taken.');
      return {...openSession(users[0]),recovery};
    }
    const [user]=await db('gwen_accounts',{username:'eq.'+name,select:'id,username,password_hash,recovery_hash'});
    if(path==='recover'){
      const code=String(b.recovery||'').trim().toLowerCase();
      if(!user||!crypto.timingSafeEqual(Buffer.from(digest(code)),Buffer.from(user.recovery_hash)))fail(401,'Username or recovery code is incorrect.');
      const recovery=crypto.randomBytes(16).toString('hex');
      const changed=await db('gwen_accounts',{id:'eq.'+user.id,recovery_hash:'eq.'+user.recovery_hash},'PATCH',
        {password_hash:await hash(b.password),recovery_hash:digest(recovery)});
      if(!changed?.length)fail(409,'Recovery code already used.');
      for(const [key,s] of sessions)if(s.id===user.id)sessions.delete(key);
      return {...openSession(user),recovery};
    }
    const candidate=await hash(b.password,user?.password_hash.split('.')[0]||'00000000000000000000000000000000');
    if(!user||!crypto.timingSafeEqual(Buffer.from(candidate),Buffer.from(user.password_hash)))fail(401,'Username or password is incorrect.');
    return openSession(user);
  }
  return async function(req,res){
    const path=req.url.split('?')[0].slice('/api/account/'.length);
    try{
      const result=await handle(req,path);
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(result));
    }catch(e){
      res.writeHead(e.status||503,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:e.status?e.message:'Account service unavailable. Retry in a moment.'}));
    }
  };
};
