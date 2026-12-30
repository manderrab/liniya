const crypto = require('node:crypto');
const scrypt = require('node:util').promisify(crypto.scrypt);
const express = require('express');

const schema = `
CREATE TABLE IF NOT EXISTS lin_users (
 id int primary key, nick text NOT NULL, login text UNIQUE NOT NULL, salt text NOT NULL, digest bytea NOT NULL
);
CREATE TABLE IF NOT EXISTS lin_sessions (
 token text primary key, uid int REFERENCES lin_users, expires timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS lin_friends (
 a int REFERENCES lin_users, b int REFERENCES lin_users, sender int NOT NULL,
 accepted boolean DEFAULT false, PRIMARY KEY(a,b), CHECK(a<b)
);
CREATE TABLE IF NOT EXISTS lin_messages (
 id serial primary key, author int REFERENCES lin_users, recipient int REFERENCES lin_users,
 kind text NOT NULL, body text, data bytea, mime text, created timestamptz DEFAULT now(), seen boolean DEFAULT false
);
CREATE INDEX IF NOT EXISTS lin_pair ON lin_messages(author,recipient,id);
CREATE INDEX IF NOT EXISTS lin_expiry ON lin_messages(created);`;

const digest = s=>crypto.createHash('sha256').update(s).digest('hex');
const hash = (password,salt)=>scrypt(password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024*1024});
const cookie = 'lin_session';
const random = ()=>crypto.randomBytes(32).toString('hex');
const fail = (status,message)=>{throw Object.assign(new Error(message),{http:status});};
const media = new Set(['image/jpeg','audio/mp4','audio/ogg','audio/webm']);
module.exports = function accounts(app,rooms,send,db) {
  const limits = new Map(), calls = new Map(), pending = new Map();
  let ready, busy=0;
  const query = async (sql,...args)=>(await db.query(sql,args)).rows;
  function limit(key,max,ms=60000) {
    let v=limits.get(key);
    if (!v || v.until<=Date.now()) limits.set(key,v={count:0,until:Date.now()+ms});
    if (++v.count>max) fail(429,'Слишком часто. Попробуйте позже.');
  }
  function valid(call) {
    return call && call.until>Date.now() && call.ws.readyState===1 &&
      rooms.get(call.room)?.peers.get(call.ws.peerId)?.ws===call.ws;
  }
  function cleanup() {
    for(const [k,v] of limits) if(v.until<=Date.now()) limits.delete(k);
    for(const [k,v] of calls) if(!valid(v)) calls.delete(k);
  }
  setInterval(cleanup,60000).unref();
  const prune = async ()=>{
    await query("DELETE FROM lin_sessions WHERE expires<=now()");
    await query("DELETE FROM lin_messages WHERE created<now()-interval '30 days'");
  };
  setInterval(()=>{if(ready) prune().catch(()=>{});},3600000).unref();
  function reply(ws,m) {
    const item=pending.get(m.token);
    if(item?.ws===ws && typeof m.box==='string' && m.box.length===344) item.done(m.box);
  }
  app.use('/account-api',(req,res,next)=>{
    res.set('Cache-Control','private, no-store');
    if(!db) return res.status(503).json({error:'База аккаунтов ещё не подключена. Гостевые звонки доступны.'});
    if(req.method!=='POST' || req.headers['x-liniya']!=='1' || !req.is('application/json') ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site']!=='same-origin')) return res.sendStatus(403);
    next();
  });
  app.post('/account-api/:action',express.json({limit:'820kb'}),async(req,res)=>{
    try{
      const action=req.params.action, body=req.body || {};
      const ip=(process.env.RAILWAY_SERVICE_ID && req.headers['x-real-ip']) || (process.env.RENDER && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress;
      limit('api'+ip,400);
      if(!ready) ready=db.exec(schema).then(prune).catch(e=>{ready=null;throw e;});
      await ready;
      const session=digest((req.headers.cookie||'').match(/(?:^|; *)lin_session=([a-f0-9]{64})/)?.[1]||'');
      const opts={httpOnly:true,secure:!!(process.env.RENDER || process.env.RAILWAY_SERVICE_ID) || req.secure,sameSite:'lax',path:'/'};
      if(action==='logout'){
        await query('DELETE FROM lin_sessions WHERE token=$1',session);
        res.clearCookie(cookie,opts);
        return res.json({});
      }
      if(action==='login'||action==='register'){
        const nick=typeof body.nick==='string'?body.nick.normalize('NFKC').trim():'';
        const login=nick.toLowerCase(), pass=body.password;
        if(!/^[\p{L}\p{N}_-]{2,24}$/u.test(nick)) fail(400,'Ник от 2 до 24 символов. Подойдут буквы, цифры, дефис и _.');
        if(typeof pass!=='string'||pass.length<8||pass.length>128) fail(400,'Пароль от 8 до 128 символов.');
        limit('auth'+ip,12);
        limit('nick'+login,10);
        if(busy>=3) fail(429,'Подождите несколько секунд.');
        let user;
        busy++;
        try{
          if(action==='register'){
            limit('new'+ip,6,3600000);
            const salt=random(), secret=await hash(pass,salt);
            user=await db.register(nick,login,salt,secret);
          }else{
            [user]=await query('SELECT * FROM lin_users WHERE login=$1',login);
            const secret=await hash(pass,user?.salt||random());
            if(!user||!crypto.timingSafeEqual(user.digest,secret)) fail(401,'Проверьте ник и пароль.');
          }
        }finally{busy--;}
        const token=random();
        await query(`INSERT INTO lin_sessions VALUES($1,$2,now()+interval '30 days')`,digest(token),user.id);
        await query('DELETE FROM lin_sessions WHERE token=$1',session);
        res.cookie(cookie,token,{...opts,maxAge:30*86400000});
        return res.json({id:user.id,nick:user.nick});
      }
      const [me]=await query('SELECT id,nick FROM lin_users JOIN lin_sessions ON uid=id WHERE token=$1 AND expires>now()',session);
      if(!me) fail(401,'Войдите в аккаунт.');
      const uid=me.id;
      if(action==='home'){
        const friends=await query(`SELECT u.id,nick,sender,accepted,
          (SELECT count(*)::int FROM lin_messages WHERE recipient=$1 AND author=u.id AND NOT seen) AS unread
          FROM lin_friends f JOIN lin_users u ON u.id=CASE WHEN a=$1 THEN b ELSE a END
          WHERE a=$1 OR b=$1 ORDER BY unread DESC,nick`,uid);
        const invites=[];
        for(const [token,c] of calls) if(c.to===uid && valid(c) && friends.some(f=>f.id===c.from && f.accepted))
          invites.push({token,from:c.from});
        return res.json({me,friends,invites});
      }
      const to=Number(body.to);
      if(!Number.isSafeInteger(to)||to<=0||to>2147483647||to===uid) fail(400,'Введите ID другого человека.');
      const a=Math.min(to,uid), b=Math.max(to,uid);
      if(action==='add'){
        limit('friend'+uid,15,3600000);
        const result=await query(`INSERT INTO lin_friends(a,b,sender) SELECT $1,$2,$3 FROM lin_users WHERE id=$4
          ON CONFLICT DO NOTHING RETURNING sender`,a,b,uid,to);
        if(!result.length) fail(400,'Проверьте ID и список заявок.');
        return res.json({});
      }
      if(action==='accept'||action==='remove'){
        if(action==='accept') await query('UPDATE lin_friends SET accepted=true WHERE a=$1 AND b=$2 AND sender=$3',a,b,to);
        else {
          await query('DELETE FROM lin_friends WHERE a=$1 AND b=$2',a,b);
          for(const [k,c] of calls) if((c.from===uid&&c.to===to)||(c.from===to&&c.to===uid)) calls.delete(k);
        }
        return res.json({});
      }
      const [friend]=await query('SELECT accepted FROM lin_friends WHERE a=$1 AND b=$2',a,b);
      if(!friend?.accepted) fail(403,'Сначала подтвердите дружбу.');
      if(action==='invite'){
        limit('invite'+uid,12);
        const room=rooms.get(body.room), ws=room?.peers.get(body.peer)?.ws;
        if(!ws||!ws.proof||ws.proof!==body.proof||room.peers.size>=3) fail(409,'Звонок завершён или комната заполнена.');
        for(const [k,c] of calls) if(c.from===uid&&c.to===to) calls.delete(k);
        calls.set(random(),{from:uid,to,ws,room:body.room,until:Date.now()+300000});
        return res.json({});
      }
      if(action==='join'||action==='dismiss'){
        const c=calls.get(body.token);
        if(!valid(c)||c.to!==uid||c.from!==to) fail(410,'Приглашение истекло.');
        if(action==='dismiss'){calls.delete(body.token);return res.json({});}
        if(rooms.get(c.room).peers.size>=3) fail(409,'Комната заполнена.');
        if(typeof body.key!=='string'||!/^[a-zA-Z0-9+/]{392}$/.test(body.key)) fail(400,'Некорректный запрос.');
        limit('join'+uid,12);
        const box=await new Promise(resolve=>{
          const token=random();
          const timer=setTimeout(()=>done(null),9000);
          function done(value){clearTimeout(timer);pending.delete(token);resolve(value);}
          pending.set(token,{ws:c.ws,done});
          send(c.ws,{type:'friend-wrap',token,key:body.key});
        });
        if(!box||!valid(c)||calls.get(body.token)!==c) fail(410,'Друг не ответил. Повторите вход.');
        calls.delete(body.token);
        return res.json({box});
      }
      if(action==='send'){
        limit('msg'+uid,40);
        let text=null,data=null,mime=null;
        const kind=body.kind;
        if(kind==='text'){
          if(typeof body.text!=='string'||!body.text.trim()||body.text.length>2000) fail(400,'Сообщение от 1 до 2000 символов.');
          text=body.text.trim();
        }else{
          limit('upload'+uid,30,3600000);
          mime=body.mime;
          if(!media.has(mime)||kind!==(mime==='image/jpeg'?'photo':'voice')||typeof body.data!=='string') fail(400,'Формат не поддерживается.');
          data=Buffer.from(body.data,'base64');
          if(!data.length||data.length>600000) fail(400,'Файл слишком большой.');
        }
        await query('INSERT INTO lin_messages(author,recipient,kind,body,data,mime) VALUES($1,$2,$3,$4,$5,$6)',uid,to,kind,text,data,mime);
        return res.json({});
      }
      const pair='((author=$1 AND recipient=$2) OR (author=$2 AND recipient=$1))';
      if(action==='messages'){
        const before=Number(body.before)||2147483647, after=Number(body.after)||0;
        const rows=await query(`SELECT id,author,kind,body,created FROM lin_messages WHERE ${pair}
          AND created>now()-interval '30 days' AND id<$3 AND id>$4 ORDER BY id ${after?'ASC':'DESC'} LIMIT 40`,uid,to,before,after);
        if(rows.length) await query('UPDATE lin_messages SET seen=true WHERE recipient=$1 AND author=$2 AND NOT seen AND id<=$3',uid,to,Math.max(...rows.map(r=>r.id)));
        return res.json({rows:after?rows:rows.reverse()});
      }
      if(action==='file'){
        const [file]=await query(`SELECT mime,data FROM lin_messages WHERE ${pair} AND id=$3 AND created>now()-interval '30 days'`,uid,to,body.id);
        if(!file?.data) fail(404,'Файл недоступен.');
        return res.json({mime:file.mime,data:Buffer.from(file.data).toString('base64')});
      }
      fail(404,'Нет такого действия.');
    }catch(e){
      if(e.code==='23505') return res.status(409).json({error:'Ник занят.'});
      res.status(e.http||503).json({error:e.http?e.message:'Сервис аккаунтов временно недоступен.'});
    }
  });
  return reply;
};

// Serialize assignments so a duplicate nickname or a rollback never burns an ID.
module.exports.database = function database(pool) {
  return {
    query:(...args)=>pool.query(...args),
    exec:sql=>pool.query(sql),
    async register(...args){
      const db=await pool.connect();
      try{
        await db.query('BEGIN');
        await db.query('LOCK TABLE lin_users IN SHARE ROW EXCLUSIVE MODE');
        const result=await db.query('INSERT INTO lin_users SELECT COALESCE(max(id),0)+1,$1,$2,$3,$4 FROM lin_users RETURNING id,nick',args);
        await db.query('COMMIT');
        return result.rows[0];
      }catch(e){await db.query('ROLLBACK');throw e;}
      finally{db.release();}
    }
  };
};
