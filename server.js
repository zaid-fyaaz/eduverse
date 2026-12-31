const express=require('express'),http=require('http'),crypto=require('crypto'),path=require('path');
const {Server}=require('socket.io'),{DatabaseSync}=require('node:sqlite'),{AccessToken}=require('livekit-server-sdk');
const db=new DatabaseSync(process.env.DB_FILE||'eduverse.db');
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,name TEXT,email TEXT UNIQUE,hash TEXT,role TEXT);
CREATE TABLE IF NOT EXISTS tokens(token TEXT PRIMARY KEY,user INTEGER,expires INTEGER);
CREATE TABLE IF NOT EXISTS rooms(id INTEGER PRIMARY KEY,name TEXT,code TEXT UNIQUE,teacher INTEGER);
CREATE TABLE IF NOT EXISTS members(room INTEGER,user INTEGER,PRIMARY KEY(room,user));
CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY,room INTEGER,live INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS invites(session INTEGER,user INTEGER,status TEXT DEFAULT 'pending',PRIMARY KEY(session,user));
CREATE TABLE IF NOT EXISTS attendance(id INTEGER PRIMARY KEY,session INTEGER,user INTEGER,joined INTEGER,left INTEGER);`);
const q=(s,...a)=>db.prepare(s).all(...a),one=(s,...a)=>db.prepare(s).get(...a),run=(s,...a)=>db.prepare(s).run(...a);
const app=express(),server=http.createServer(app),io=new Server(server);
app.use(express.json({limit:'20kb'}),express.static(path.join(__dirname,'public')));
app.get('/lk.js',(req,res)=>res.sendFile(path.join(path.dirname(require.resolve('livekit-client')),'livekit-client.umd.js')));
const fail=(c,m)=>{throw Object.assign(Error(m),{status:c})};
const api=(method,url,fn,role)=>app[method]('/api'+url,async(req,res)=>{try{
  if(role!=='public'){req.user=auth(req.headers.authorization?.slice(7))||fail(401,'Please log in');
    if(role&&req.user.role!==role)fail(403,'Not allowed')}
  res.json(await fn(req)||{ok:true});
}catch(e){res.status(e.status||500).json({error:e.status?e.message:'Server error'})}});
const auth=t=>t&&one('SELECT u.id,u.name,u.role FROM tokens t JOIN users u ON u.id=t.user WHERE token=? AND expires>?',t,Date.now());
const hash=(p,salt=crypto.randomBytes(16).toString('hex'))=>salt+':'+crypto.scryptSync(p,salt,32).toString('hex');
const login=u=>{const token=crypto.randomBytes(32).toString('hex');run('INSERT INTO tokens VALUES(?,?,?)',token,u.id,Date.now()+864e5);return{token,user:{id:u.id,name:u.name,role:u.role}}};
const tries=new Map();setInterval(()=>tries.clear(),6e4).unref();
const limit=req=>{const n=(tries.get(req.ip)||0)+1;tries.set(req.ip,n);if(n>20)fail(429,'Too many attempts. Wait a minute.')};
const text=(v,min=1,max=100)=>typeof v==='string'&&v.trim().length>=min&&v.length<=max?v.trim():fail(400,'Check the form fields (password needs 8+ characters)');
api('post','/register',req=>{limit(req);const b=req.body,role=['teacher','student'].includes(b.role)?b.role:fail(400,'Invalid role');
  const email=text(b.email,3).toLowerCase(),name=text(b.name);text(b.password,8);
  if(one('SELECT 1 FROM users WHERE email=?',email))fail(409,'Email already registered');
  const r=run('INSERT INTO users(name,email,hash,role) VALUES(?,?,?,?)',name,email,hash(b.password),role);
  return login({id:Number(r.lastInsertRowid),name,role})},'public');
api('post','/login',req=>{limit(req);const u=one('SELECT * FROM users WHERE email=?',text(req.body.email).toLowerCase());
  const p=text(req.body.password);
  if(!u||!crypto.timingSafeEqual(Buffer.from(hash(p,u.hash.split(':')[0])),Buffer.from(u.hash)))fail(401,'Wrong email or password');return login(u)},'public');
api('post','/logout',req=>{run('DELETE FROM tokens WHERE token=?',req.headers.authorization.slice(7))});
api('get','/rooms',({user})=>user.role==='teacher'
  ?q('SELECT r.*,(SELECT count(*) FROM members WHERE room=r.id) students,(SELECT id FROM sessions WHERE room=r.id AND live=1) session FROM rooms r WHERE teacher=?',user.id)
  :q('SELECT r.id,r.name FROM rooms r JOIN members m ON m.room=r.id WHERE m.user=?',user.id));
api('post','/rooms',({user,body})=>{run('INSERT INTO rooms(name,code,teacher) VALUES(?,?,?)',text(body.name),crypto.randomBytes(4).toString('hex'),user.id)},'teacher');
api('post','/join',req=>{limit(req);const r=one('SELECT id FROM rooms WHERE code=?',text(req.body.code))||fail(404,'No classroom with that code');
  run('INSERT OR IGNORE INTO members VALUES(?,?)',r.id,req.user.id)},'student');
const owned=(id,user)=>one('SELECT s.*,r.teacher,r.name FROM sessions s JOIN rooms r ON r.id=s.room WHERE s.id=? AND r.teacher=?',id,user.id)||fail(404,'Class not found');
const invite=(s,user)=>io.to('u'+user).emit('invite',one('SELECT s.id session,r.name room,u.name teacher FROM sessions s JOIN rooms r ON r.id=s.room JOIN users u ON u.id=r.teacher WHERE s.id=?',s));
api('post','/rooms/:id/start',({user,params})=>{const r=one('SELECT id FROM rooms WHERE id=? AND teacher=?',params.id,user.id)||fail(404,'Classroom not found');
  const old=one('SELECT id FROM sessions WHERE room=? AND live=1',r.id);if(old)return{session:old.id};
  const s=Number(run('INSERT INTO sessions(room) VALUES(?)',r.id).lastInsertRowid);
  for(const m of q('SELECT user FROM members WHERE room=?',r.id)){run('INSERT INTO invites(session,user) VALUES(?,?)',s,m.user);invite(s,m.user)}
  return{session:s}},'teacher');
api('get','/sessions/:id',({user,params})=>{owned(params.id,user);return q(`SELECT u.name,i.status,(SELECT sum(coalesce(left,?)-joined)/1000 FROM attendance a WHERE a.session=i.session AND a.user=i.user) seconds FROM invites i JOIN users u ON u.id=i.user WHERE i.session=?`,Date.now(),params.id)},'teacher');
const respond=(user,id,status)=>{const i=one('SELECT r.teacher FROM invites i JOIN sessions s ON s.id=i.session JOIN rooms r ON r.id=s.room WHERE i.session=? AND i.user=? AND s.live=1',id,user)||fail(404,'This class is not available');
  run('UPDATE invites SET status=? WHERE session=? AND user=?',status,id,user);io.to('u'+i.teacher).emit('roster',Number(id))};
api('post','/sessions/:id/decline',({user,params})=>respond(user.id,params.id,'declined'),'student');
const close=(s,u)=>run('UPDATE attendance SET left=? WHERE session=? AND user=? AND left IS NULL',Date.now(),s,u);
api('post','/sessions/:id/join',async({user,params})=>{const id=Number(params.id);
  if(user.role==='teacher'){if(!owned(id,user).live)fail(404,'Class has ended')}
  else{respond(user.id,id,'accepted');close(id,user.id);run('INSERT INTO attendance(session,user,joined) VALUES(?,?,?)',id,user.id,Date.now())}
  const{LIVEKIT_URL:url,LIVEKIT_API_KEY:key,LIVEKIT_API_SECRET:secret}=process.env;
  if(!url||!key||!secret)return{video:false};
  const t=new AccessToken(key,secret,{identity:String(user.id),name:user.name,ttl:'2h'});
  t.addGrant({roomJoin:true,room:'session-'+id,roomAdmin:user.role==='teacher'});
  return{video:true,url,token:await t.toJwt()}});
api('post','/sessions/:id/leave',({user,params})=>{close(params.id,user.id);io.emit('roster',Number(params.id))});
api('post','/sessions/:id/end',({user,params})=>{owned(params.id,user);run('UPDATE sessions SET live=0 WHERE id=?',params.id);
  run('UPDATE attendance SET left=? WHERE session=? AND left IS NULL',Date.now(),params.id);
  for(const i of q('SELECT user FROM invites WHERE session=?',params.id))io.to('u'+i.user).emit('ended',Number(params.id))},'teacher');
io.use((s,next)=>{s.user=auth(s.handshake.auth.token);next(s.user?undefined:Error('unauthorized'))});
io.on('connection',s=>{const id=s.user.id;s.join('u'+id);
  for(const i of q("SELECT i.session FROM invites i JOIN sessions x ON x.id=i.session WHERE i.user=? AND i.status='pending' AND x.live=1",id))invite(i.session,id);
  s.on('disconnect',()=>{if(!io.sockets.adapter.rooms.has('u'+id))run('UPDATE attendance SET left=? WHERE user=? AND left IS NULL',Date.now(),id)})});
server.listen(process.env.PORT??3000,()=>console.log('EDUVERSE on port '+server.address().port));
module.exports=server;
