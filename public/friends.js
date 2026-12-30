(()=>{
  const $=id=>document.getElementById(id);
  const css=document.createElement('link');
  css.rel='stylesheet';css.href='/friends.css?v=1';document.head.append(css);
  document.body.insertAdjacentHTML('beforeend',`
    <button id="ring" hidden></button>
    <dialog id="social" aria-labelledby="socialTitle">
      <header><button id="socialBack" hidden aria-label="К друзьям">←</button><h2 id="socialTitle">Чаты</h2>
      <button id="dial" hidden class="primary">Позвонить</button><button id="socialClose" aria-label="Закрыть">✕</button></header>
      <section id="authView">
        <p>Войдите для переписки и приглашений. Для звонков по ссылке или коду аккаунт не нужен.</p>
        <form id="accountForm">
          <input id="nick" placeholder="Ник" aria-label="Ник" autocomplete="username" minlength="2" maxlength="24" required>
          <input type="password" id="pass" autocomplete="current-password" placeholder="Пароль · от 8 символов" aria-label="Пароль" minlength="8" maxlength="128" required>
          <button class="primary" id="authSubmit">Войти</button>
        </form>
        <button id="authSwitch">Создать аккаунт</button>
        <p>Почта и телефон не нужны. Сохраните пароль, восстановить его пока нельзя. Личные сообщения и файлы хранятся на сервере до 30 дней без сквозного шифрования.</p>
      </section>
      <section id="people" hidden>
        <div class="row"><strong class="wide" id="identity"></strong><button id="signOut">Выйти</button></div>
        <form class="row" id="addForm"><input id="friendID" placeholder="ID друга · #0002" aria-label="ID друга" maxlength="11" required><button>Добавить</button></form>
        <div id="friendsList"></div>
      </section>
      <section id="conversation" hidden>
        <small>История за 30 дней · без сквозного шифрования</small>
        <button id="older" hidden>Раньше</button>
        <div id="messages" role="log"></div>
        <form class="row" id="composeDM"><input id="dmText" maxlength="2000" placeholder="Сообщение" aria-label="Сообщение другу" required><button class="primary">Отправить</button></form>
        <div class="row"><input type="file" id="dmFile" accept="image/*" hidden><button id="sendPhoto">Фото</button>
        <button id="record" class="wide">Голосовое</button><button id="cancelVoice" hidden>Отмена</button></div>
        <div id="recordPreview" hidden><audio style="width:100%" controls></audio><button id="voiceSend" class="primary">Отправить запись</button></div>
        <button id="unfriend">Убрать из друзей</button>
      </section>
      <p role="status" id="socialNote"></p>
    </dialog>`);
  const modal=$('social'), log=$('messages'), list=$('friendsList');
  let me=null, friends=[], invites=[], selected=null, register=false, last=0, first=0, rev=0, loading=false;
  let recorder,stream,draft,deadline,recordId=0,pendingCall=null;
  const tag=id=>'#'+String(id).padStart(4,'0');
  const say=text=>$('socialNote').textContent=text;
  function busy(fn){
    return async function(e){
      e?.preventDefault();
      if(this?.dataset?.busy) return;
      if(this?.dataset) this.dataset.busy='1';
      say('');
      try{await fn(e);}catch(err){say(err.message);}
      finally{if(this?.dataset) delete this.dataset.busy;}
    };
  }
  async function api(action,body={}){
    const res=await fetch('/account-api/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Liniya':'1'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(22000)});
    const data=await res.json().catch(()=>({}));
    if(res.status===401 && me) signedOut();
    if(!res.ok) throw Error(data.error||'Не удалось выполнить запрос. Повторите позже.');
    return data;
  }
  function signedOut(){
    register=false;$('authSubmit').textContent='Войти';$('authSwitch').textContent='Создать аккаунт';$('pass').autocomplete='current-password';
    me=null;friends=[];invites=[];pendingCall=null;undoVoice();selected=null;rev++;
    log.replaceChildren();list.replaceChildren();$('identity').textContent='';$('dmText').value='';
    $('ring').hidden=true;$('profileBtn').classList.remove('alert');
    localStorage.removeItem('lin-signed');view();
  }
  function view(){
    $('authView').hidden=!!me;
    $('people').hidden=!me||!!selected;
    $('conversation').hidden=$('socialBack').hidden=$('dial').hidden=!selected;
    $('socialTitle').textContent=selected?selected.nick+' '+tag(selected.id):me?'Друзья и чаты':register?'Регистрация':'Вход';
    $('dial').textContent=window.linCall?'Пригласить':'Позвонить';
    $('record').disabled=!!window.linCall;
    $('record').title=window.linCall?'Завершите звонок перед записью':'';
    $('dial').disabled=!window.linCall && location.pathname!=='/';
    if(me) $('identity').textContent=me.nick+' · '+tag(me.id);
  }
  function btn(label,fn,cls=''){
    const b=document.createElement('button');b.textContent=label;b.className=cls;b.onclick=busy(fn);return b;
  }
  function line(text,...buttons){
    const row=document.createElement('div'), label=document.createElement('span');
    row.className='row';label.className='wide';label.textContent=text;row.append(label,...buttons);
    list.append(row);return row;
  }
  const action=(act,to)=>async()=>{await api(act,{to});await sync(true);};
  async function invite(to){
    if(!window.linCall) throw Error('Сначала войдите в звонок.');
    await api('invite',{to,...window.linCall});
    say('Приглашение отправлено на 5 минут.');
  }
  function renderFriends(){
    list.replaceChildren();
    for(const i of invites){
      const f=friends.find(f=>f.id===i.from);
      if(!f) continue;
      line(f.nick+' зовёт в звонок',btn('Войти',()=>join(i),'primary'),
        btn('Отклонить',async()=>{await api('dismiss',{to:f.id,token:i.token});await sync(true);})).classList.add('inviteLine');
    }
    for(const f of friends.filter(f=>!f.accepted)){
      const mine=f.sender===me.id;
      const buttons=[btn(mine?'Отменить':'Отклонить',action('remove',f.id))];
      if(!mine) buttons.unshift(btn('Принять',action('accept',f.id),'primary'));
      line(f.nick+' '+tag(f.id)+(mine?' · заявка отправлена':' · заявка'),...buttons);
    }
    const heading=document.createElement('h3');
    heading.textContent=window.linCall?'Выберите друга для приглашения':'Личные чаты';list.append(heading);
    if(!friends.some(f=>f.accepted)) line('Поделитесь своим ID или добавьте друга по его номеру.');
    for(const f of friends.filter(f=>f.accepted)){
      const b=btn('',()=>window.linCall?invite(f.id):openChat(f),'friend');
      const badge=document.createElement('b'), name=document.createElement('span'), info=document.createElement('em');
      badge.textContent=f.nick[0].toUpperCase();name.textContent=f.nick+' '+tag(f.id);
      info.textContent=window.linCall?'Пригласить':f.unread?'+'+f.unread:'›';
      b.append(badge,name,info);list.append(b);
      if(window.linCall) list.append(btn('Чат с '+f.nick,()=>openChat(f)));
    }
  }
  let serial=0;
  window.addEventListener('lin-ended',()=>{pendingCall=null;modal.close();});
  async function sync(force=false){
    const run=++serial;
    const data=await api('home');
    if(run!==serial) return;
    if(me && data.me.id!==me.id) return location.reload();
    const changed=JSON.stringify([friends,invites])!==JSON.stringify([data.friends,data.invites]);
    me=data.me;friends=data.friends;invites=data.invites;
    if(!$('name').value) $('name').value=me.nick;
    if(selected&&!friends.some(f=>f.id===selected.id&&f.accepted)) back();
    const incoming=invites.length&&!window.linCall;
    $('profileBtn').classList.toggle('alert',!!incoming||friends.some(f=>f.unread||(!f.accepted&&f.sender!==me.id)));
    $('ring').hidden=!incoming;
    if(incoming) $('ring').textContent=friends.find(f=>f.id===invites[0].from)?.nick+' зовёт в звонок · Открыть';
    if(force||changed) {view();renderFriends();}
    if(selected && modal.open) {
      $('socialBack').textContent=invites.length?'← Звонок':'←';
      await messages();
    }
  }
  function back(){
    undoVoice();rev++;loading=false;selected=null;log.replaceChildren();$('dmText').value='';say('');view();renderFriends();
  }
  function show(){
    back();modal.showModal();
    if(me||localStorage.getItem('lin-signed')) sync(true).catch(e=>say(e.message));
  }
  $('socialClose').onclick=()=>modal.close();
  modal.onclose=()=>{back();$('pass').value='';};
  $('socialBack').onclick=back;
  $('profileBtn').onclick=$('friendBtn').onclick=$('ring').onclick=show;
  $('authSwitch').onclick=()=>{
    register=!register;say('');view();
    $('pass').autocomplete=register?'new-password':'current-password';
    $('authSubmit').textContent=register?'Зарегистрироваться':'Войти';
    $('authSwitch').textContent=register?'Уже есть аккаунт':'Создать аккаунт';
  };
  $('accountForm').onsubmit=busy(async()=>{
    me=await api(register?'register':'login',{nick:$('nick').value,password:$('pass').value});
    $('pass').value='';$('name').value=me.nick;
    localStorage.setItem('lin-signed','1');view();await sync(true);
  });
  $('signOut').onclick=busy(async()=>{await api('logout');serial++;signedOut();$('name').value='';localStorage.removeItem('liniya-name');});
  $('addForm').onsubmit=busy(async()=>{
    const raw=$('friendID').value.trim().replace(/^#/,'');
    if(!/^\d+$/.test(raw)) throw Error('Введите номер друга, например #0002.');
    await api('add',{to:Number(raw)});$('friendID').value='';await sync(true);
  });
  async function openChat(friend){
    selected=friend;rev++;first=last=0;loading=false;log.replaceChildren();$('older').hidden=true;
    view();await messages();
  }
  function bubble(m,to){
    const el=document.createElement('article');
    if(m.author===me.id) el.className='mine';
    if(m.kind==='text') el.textContent=m.body;
    else {
      const file=btn(m.kind==='photo'?'Открыть фото':'Слушать запись',async()=>{
        const {mime,data}=await api('file',{to,id:m.id});
        const node=document.createElement(m.kind==='photo'?'img':'audio');
        node.src='data:'+mime+';base64,'+data;
        if(m.kind==='voice'){node.controls=true;node.play().catch(()=>{});}
        else node.alt='Фото';
        file.replaceWith(node);
      });
      el.append(file);
    }
    const time=document.createElement('time');
    time.textContent=new Date(m.created).toLocaleString('ru',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
    el.append(time);return el;
  }
  async function messages(older=false){
    if(!selected||loading||!modal.open) return;
    const run=rev,to=selected.id;
    loading=true;
    try{
      const {rows}=await api('messages',{to,...(older?{before:first}:{after:last})});
      if(rev!==run) return;
      const nodes=rows.map(m=>bubble(m,to)), height=log.scrollHeight;
      const bottom=height-log.scrollTop-log.clientHeight<60;
      if(older||!last) $('older').hidden=rows.length<40;
      if(rows.length){
        first=first?Math.min(rows[0].id,first):rows[0].id;
        last=Math.max(last,rows.at(-1).id);
        if(older){log.prepend(...nodes);log.scrollTop+=log.scrollHeight-height;}
        else{log.append(...nodes);if(bottom||rows.at(-1).author===me.id) log.scrollTop=log.scrollHeight;}
      }
    }finally{if(run===rev) loading=false;}
  }
  $('older').onclick=busy(()=>messages(true));
  $('composeDM').onsubmit=busy(async()=>{
    const text=$('dmText').value, run=rev;
    await api('send',{to:selected.id,kind:'text',text});
    if(rev===run && $('dmText').value===text) $('dmText').value='';
    await messages();
  });
  $('unfriend').onclick=busy(async()=>{
    if(!confirm('Убрать из друзей? Чат станет недоступен до повторного добавления.')) return;
    await api('remove',{to:selected.id});back();await sync(true);
  });
  $('sendPhoto').onclick=()=>$('dmFile').click();
  $('dmFile').onchange=busy(async()=>{
    const f=$('dmFile').files[0],run=rev;
    $('dmFile').value='';
    if(!f) return;
    if(f.size>15000000) throw Error('Выберите фото до 15 МБ.');
    const img=await createImageBitmap(f);
    const scale=Math.min(1,1024/Math.max(img.width,img.height)), canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale));
    canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);img.close();
    if(rev!==run) return;
    await api('send',{to:selected.id,kind:'photo',mime:'image/jpeg',data:canvas.toDataURL('image/jpeg',.68).split(',')[1]});
    await messages();
  });
  function undoVoice(){
    recordId++;clearTimeout(deadline);
    if(recorder?.state==='recording') recorder.stop();
    stream?.getTracks().forEach(t=>t.stop());
    stream=recorder=draft=null;
    const audio=$('recordPreview').querySelector('audio');
    if(audio.src) URL.revokeObjectURL(audio.src);
    audio.removeAttribute('src');audio.load();
    $('recordPreview').hidden=$('cancelVoice').hidden=true;
    $('record').textContent='Голосовое';$('record').classList.remove('active');
  }
  $('cancelVoice').onclick=undoVoice;
  $('record').onclick=busy(async()=>{
    if(recorder?.state==='recording'){recorder.stop();return;}
    undoVoice();
    const run=recordId;
    if(!window.MediaRecorder) throw Error('Браузер не поддерживает запись.');
    const mic=await navigator.mediaDevices.getUserMedia({audio:true});
    if(run!==recordId) return mic.getTracks().forEach(t=>t.stop());
    stream=mic;
    try{
      const mimeType=['audio/mp4','audio/webm;codecs=opus','audio/ogg;codecs=opus'].find(x=>MediaRecorder.isTypeSupported(x));
      recorder=new MediaRecorder(mic,{...(mimeType?{mimeType}:{}),audioBitsPerSecond:32000});
      const parts=[],r=recorder;
      r.ondataavailable=e=>parts.push(e.data);
      r.onstop=()=>{
        mic.getTracks().forEach(t=>t.stop());
        if(run!==recordId) return;
        clearTimeout(deadline);
        draft=new Blob(parts,{type:r.mimeType.split(';')[0]});
        $('record').textContent='Заново';$('record').classList.remove('active');
        $('recordPreview').hidden=false;
        $('recordPreview').querySelector('audio').src=URL.createObjectURL(draft);
      };
      r.start();deadline=setTimeout(()=>{if(r.state==='recording') r.stop();},30000);
      $('record').textContent='Стоп · до 30 с';$('record').classList.add('active');$('cancelVoice').hidden=false;
    }catch(e){undoVoice();throw e;}
  });
  $('voiceSend').onclick=busy(async()=>{
    const run=recordId,to=selected.id,mime=draft.type;
    if(draft.size>600000) throw Error('Запишите более короткое сообщение.');
    const bytes=new Uint8Array(await draft.arrayBuffer());
    let data='';
    for(let i=0;i<bytes.length;i+=12000) data+=btoa(String.fromCharCode(...bytes.subarray(i,i+12000)));
    if(run!==recordId) return;
    await api('send',{to,kind:'voice',mime,data});
    if(run===recordId) undoVoice();await messages();
  });
  $('dial').onclick=busy(async()=>{
    if(window.linCall) return invite(selected.id);
    pendingCall=selected.id;modal.close();$('goBtn').click();
  });
  window.addEventListener('lin-joined',()=>{
    $('ring').hidden=true;
    if(!pendingCall) return;
    const to=pendingCall;pendingCall=null;
    invite(to).then(()=>{$('roomNote').textContent='Приглашение отправлено.';})
      .catch(e=>{$('roomNote').textContent=e.message;});
  });
  async function join(i){
    if(window.linCall) throw Error('Сначала завершите текущий звонок.');
    const pair=await crypto.subtle.generateKey({name:'RSA-OAEP',modulusLength:2048,
      publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['encrypt','decrypt']);
    const key=btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('spki',pair.publicKey))));
    const {box}=await api('join',{to:i.from,token:i.token,key});
    const bytes=Uint8Array.from(atob(box),ch=>ch.charCodeAt(0));
    const path=new TextDecoder().decode(await crypto.subtle.decrypt({name:'RSA-OAEP'},pair.privateKey,bytes));
    if(!/^\/r\/[a-z0-9-]{3,40}(#[A-Za-z0-9_-]{43})?$/.test(path)) throw Error('Некорректная ссылка.');
    location.assign(path);
  }
  for(const id of ['profileBtn','friendBtn']) $(id).classList.remove('hidden');
  async function poll(){
    if(document.hidden||(!me&&!localStorage.getItem('lin-signed'))) return;
    try{await sync();}catch(e){if(modal.open) say(e.message);}
  }
  window.addEventListener('storage',e=>{
    if(e.key==='lin-signed') location.reload();
  });
  poll();
  document.addEventListener('visibilitychange',poll);
  setInterval(()=>{if(me) poll();},5000);
})();
