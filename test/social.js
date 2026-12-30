const {chromium}=require('playwright');
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const {once}=require('node:events');
async function run(){
 const server=spawn(process.execPath,['test/social-db.js'],{env:{...process.env,PORT:'31800',NODE_ENV:'test',RENDER:'',LINIYA_DATABASE_URL:''},stdio:['ignore','pipe','inherit']});
 let browser;
 try{
  await once(server.stdout,'data');
  browser=await chromium.launch({executablePath:process.env.CHROMIUM,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  const base='http://127.0.0.1:31800/';
  const errors=[];
  const btn=(p,name)=>p.getByRole('button',{name,exact:true}).click();
  async function create(nick,id){
   const p=await browser.newPage({viewport:{width:390,height:820}});
   p.setDefaultTimeout(13000);
   p.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
   p.on('response',r=>{if(r.status()>=400&&r.url().includes('account-api'))console.error(r.status(),r.url());});
   await p.goto(base);await p.click('#profileBtn');await p.click('#authSwitch');
   await p.fill('#nick',nick);await p.fill('#pass','local-test-pass');
   await p.click('#authSubmit');await p.getByText(nick+' · '+id,{exact:true}).waitFor();return p;
  }
  const a=await create('Даня','#0001'),b=await create('Лена','#0002');
  await a.fill('#friendID','#0002');await a.click('#addForm button');
  await a.getByText(/заявка отправлена/).waitFor();
  const stranger=await create('Кот','#0003');
  const rpc=(p,path,body)=>p.evaluate(async([path,body])=>(await fetch('/account-api/'+path,{
    method:'POST',headers:{'Content-Type':'application/json','X-Liniya':'1'},body:JSON.stringify(body)
  })).status,[path,body]);
  assert.equal(await rpc(a,'send',{to:2,kind:'text',text:'проверка'}),403);
  await btn(b,'Принять');
  await a.click('.friend');await b.click('.friend');
  await a.fill('#dmText','Привет');await a.press('#dmText','Enter');
  await b.getByText('Привет',{exact:false}).waitFor();
  await a.setInputFiles('#dmFile',{name:'photo.png',mimeType:'image/png',buffer:await a.screenshot()});
  await btn(b,'Открыть фото');await b.waitForFunction(()=>document.querySelector('#messages img')?.naturalWidth>0);
  assert.equal(await rpc(stranger,'messages',{to:1}),403);
  assert.equal(await rpc(stranger,'file',{to:1,id:2}),403);
  await a.click('#record');await a.waitForTimeout(900);await a.click('#record');await a.click('#voiceSend');
  await btn(b,'Слушать запись');await b.waitForFunction(()=>document.querySelector('#messages audio')?.readyState>=2);
  await b.click('#socialBack');await b.click('#signOut');await b.waitForSelector('#nick');
  if(await b.innerText('#authSubmit')!=='Войти')await b.click('#authSwitch');
  await b.fill('#nick','лена');await b.fill('#pass','local-test-pass');await b.click('#authSubmit');
  await b.click('.friend');await b.getByText('Привет',{exact:false}).waitFor();
  await b.click('#socialClose');
  await a.click('#socialClose');await a.click('#listenBtn');await a.click('#friendBtn');await a.click('.friend');
  await a.getByText(/Приглашение отправлено/).waitFor();
  await b.click('#ring');await b.click('.inviteLine .primary');
  await b.waitForURL(/\/r\/voice-/);assert.equal(b.url(),a.url());
  await b.click('#listenBtn');await b.waitForSelector('#room');
  await b.getByText('2 из 3').waitFor();
  assert.deepEqual(errors,[]);
  console.log('IDs, friendship, text, photo, recording, login and private invite OK');
 }finally{await browser?.close();server.kill();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
