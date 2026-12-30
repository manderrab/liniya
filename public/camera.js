// One video-only connection per requested direction. Neither side touches the mic.
window.createCamera = function ({peers, send, getKey, ownId, encode, decode, header, config, fallback, congested, note}) {
  const panel = document.getElementById('cameras');
  const toggle = document.getElementById('cameraBtn');
  const big = document.getElementById('bigCam');
  const screen = big.querySelector('video');
  const incoming = new Map(), outgoing = new Map(), tiles = new Map(), available = new Set();
  let local, generation = 0, facing = 'user', cached, expires = 0;
  const tokenForView = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
    b=>b.toString(16).padStart(2,'0')).join('');
  big.querySelector('button').onclick = () => big.close();
  const large = new Image();
  large.hidden = true;
  big.prepend(large);
  let expanded;
  big.onclose = () => {
    expanded = null;
    screen.srcObject = null;
    large.removeAttribute('src');
  };

  function button(label, fn, cls = '') {
    const b = document.createElement('button');
    b.className = cls;
    b.textContent = label;
    b.onclick = fn;
    return b;
  }
  function clear(id) {
    const tile = tiles.get(id);
    if (!tile) return;
    if (expanded && tile.contains(expanded)) big.close();
    const video = tile.querySelector('video');
    if (video) {
      video.srcObject = null;
    }
    tile.remove();
    tiles.delete(id);
  }
  function display(id, stream, image = null) {
    clear(id);
    const mine = id === 'me';
    const name = mine ? 'Вы' : peers.get(id).name;
    const tile = document.createElement('div');
    tile.className = 'camTile';
    const video = image || document.createElement('video');
    if (!image) {
      video.autoplay = video.muted = video.defaultMuted = video.playsInline = true;
      video.srcObject = stream;
    }
    if (mine && facing === 'user') video.style.transform = 'scaleX(-1)';
    const zoom = button('', () => {
      if (tile.classList.contains('waiting')) {
        video.play().catch(()=>{});
        return;
      }
      expanded = video;
      screen.hidden = !!image;
      large.hidden = !image;
      if (image) large.src = image.src;
      else {
        screen.style.transform = video.style.transform;
        screen.srcObject = stream;
      }
      big.showModal();
      if (!image) screen.play().catch(()=>{});
    }, 'zoom');
    zoom.setAttribute('aria-label','Развернуть видео · ' + name);
    const label = document.createElement('span');
    label.textContent = image ? name+' · Резерв' : name;
    zoom.append(video,label);
    tile.append(zoom);
    if (mine) {
      const flip = button('Сменить', () => start(facing === 'user' ? 'environment' : 'user'), 'action');
      flip.setAttribute('aria-label','Сменить камеру');
      navigator.mediaDevices.enumerateDevices().then(list => {
        if (list.filter(d => d.kind === 'videoinput').length > 1) tile.append(flip);
      }).catch(()=>{});
    } else tile.append(button('Скрыть', () => stopWatching(id), 'action'));
    tiles.set(id,tile);
    panel.append(tile);
    if (image) return;
    video.play().catch(()=>{});
    if (mine) return;
    const c = incoming.get(id);
    tile.classList.add('waiting');
    label.textContent = 'Ждём видео…';
    if (getKey()) tile.append(button('Резерв',()=>backup(id,c),'reserve'));
    const ready = () => {
      if (incoming.get(id) !== c || !video.videoWidth || video.readyState < 2) return;
      clearTimeout(c.timeout);
      tile.classList.remove('waiting');
      label.textContent = name;
      c.lastFrame = Date.now();
    };
    video.onplaying = ready;
    video.onloadeddata = () => video.play().catch(()=>{ label.textContent = 'Нажмите для запуска'; });
    stream.getVideoTracks()[0].onunmute = () => video.play().catch(()=>{});
    c.timer = setInterval(()=>{
      if (!c.lastFrame) return;
      const count = video.getVideoPlaybackQuality?.().totalVideoFrames || video.currentTime;
      if (count !== c.count || document.hidden) c.lastFrame = Date.now();
      else if (Date.now() - c.lastFrame > 6500) c.fail();
      c.count = count;
    },1200);
  }
  function promptWatch(id) {
    clear(id);
    if (!available.has(id)) return;
    const row = document.createElement('div');
    row.className = 'watchRow';
    const name = peers.get(id).name;
    const watch = button('Смотреть · '+name, () => {
      const token = tokenForView();
      watch.textContent = 'Отменить подключение';
      watch.onclick = () => stopWatching(id);
      const status = document.createElement('small');
      status.textContent = 'Ждём ответ · '+name;
      row.append(status);
      open(id, token, false);
      send(id,{type:'watch',token});
    });
    row.append(watch);
    if (getKey()) {
      // Direct entry needs neither an ICE request nor a remote SDP offer.
      const direct = button('Через сервер', () => {
        if (!available.has(id)) return;
        let c = incoming.get(id);
        if (!c) {
          c = {token:tokenForView()};
          incoming.set(id,c);
        }
        backup(id,c);
      }, 'viaServer');
      direct.title = 'Смотреть через сервер · '+name;
      row.append(direct);
    }
    tiles.set(id,row);
    panel.append(row);
  }
  function close(map,id) {
    const c = map.get(id);
    if (!c) return;
    map.delete(id);
    clearTimeout(c.timeout);
    clearInterval(c.timer);
    c.pc?.close();
  }
  function stopWatching(id) {
    const c = incoming.get(id);
    if (c) send(id,{type:'cancel',token:c.token});
    close(incoming,id);
    promptWatch(id);
  }
  function announce(id) {
    if (local) send(id,{type:'on'});
  }
  function remove(id) {
    available.delete(id);
    clear(id);
    close(incoming,id);
    close(outgoing,id);
  }
  function disconnect() {
    for (const id of peers.keys()) remove(id);
  }
  function stop() {
    generation++;
    local?.stop();
    local = null;
    clear('me');
    for (const id of peers.keys()) {
      close(outgoing,id);
      send(id,{type:'off'});
    }
    toggle.setAttribute('aria-pressed','false');
    toggle.setAttribute('aria-label','Включить камеру');
  }
  async function start(side) {
    const current = ++generation;
    const previous = local;
    toggle.setAttribute('aria-pressed','true');
    toggle.setAttribute('aria-label','Выключить камеру');
    note('');
    if (previous) {
      previous.stop(); // Some phones allow only one active camera.
      clear('me');
    }
    const capture = mode => navigator.mediaDevices.getUserMedia({audio:false,video:{
      facingMode:mode, width:{ideal:640,max:640}, height:{ideal:360,max:480}, frameRate:{ideal:18,max:20}
    }});
    try {
      let stream;
      try { stream = await capture(previous ? {exact:side} : {ideal:side}); }
      catch (e) {
        if (!previous || current !== generation || e.name === 'NotAllowedError') throw e;
        side = facing;
        stream = await capture({ideal:side});
        if (current === generation) note('Не удалось сменить камеру. Вернули прежнюю.');
      }
      const track = stream.getVideoTracks()[0];
      if (current !== generation) return track.stop();
      local = track;
      facing = track.getSettings().facingMode || side;
      track.onended = () => { if (local === track) stop(); };
      display('me', stream);
      for (const id of peers.keys()) {
        const c = outgoing.get(id);
        if (c?.sender) c.sender.replaceTrack(track).catch(c.fail);
        if (!previous) announce(id);
      }
    } catch (e) {
      if (current !== generation) return;
      stop();
      note(e.name === 'NotAllowedError' ? 'Нет доступа к камере. Разрешите его в браузере.' : 'Камера недоступна. Проверьте, не занята ли она.');
    }
  }
  toggle.onclick = () => toggle.getAttribute('aria-pressed') === 'true' ? stop() : start('user');

  function ice() {
    if (config()) return config();
    if (!cached || Date.now() >= expires) {
      expires = Date.now() + 300000;
      cached = fetch('/ice',{cache:'no-store',signal:AbortSignal.timeout(9000)})
        .then(r => r.json()).then(data => data.iceServers?.length ? {iceServers:data.iceServers} : fallback)
        .catch(() => fallback);
    }
    return cached;
  }
  async function adapt(c) {
    const stats = await c.pc.getStats();
    let poor = congested();
    stats.forEach(s => {
      if (s.type === 'remote-inbound-rtp' && (s.fractionLost > .05 || s.roundTripTime > .45)) poor = true;
      if (s.type === 'candidate-pair' && s.nominated && s.currentRoundTripTime > .45) poor = true;
    });
    c.good = poor ? 0 : c.good + 1;
    const low = poor || (c.low && c.good < 4);
    const limit = low ? 90000 : outgoing.size > 1 ? 250000 : 420000;
    const p = c.sender.getParameters();
    if (!p.encodings?.length || p.encodings[0].maxBitrate === limit) return;
    Object.assign(p.encodings[0],{maxBitrate:limit,maxFramerate:low ? 8 : 18,scaleResolutionDownBy:low ? 2 : 1});
    await c.sender.setParameters(p);
    c.low = low;
  }
  // Only encrypted rooms support the lower-rate backup. Pull at most one frame
  // per round trip, so a slow viewer cannot build up a queue of old pictures.
  function backup(id, old) {
    if (incoming.get(id) !== old || old.backup || !getKey()) return;
    close(incoming,id);
    clear(id);
    const c = {token:old.token,backup:true,seq:0};
    incoming.set(id,c);
    const waiting = document.createElement('div');
    waiting.className = 'watchRow';
    c.status = document.createElement('small');
    c.status.textContent = 'Через сервер · ждём ответ от '+peers.get(id).name;
    waiting.append(button('Отмена',()=>stopWatching(id)),c.status);
    tiles.set(id,waiting);
    panel.append(waiting);
    c.fail = () => {
      if (incoming.get(id) !== c) return;
      stopWatching(id);
      note(c.reason || 'Нет ответа от камеры. Обновите страницу на обоих устройствах и включите камеру снова.');
    };
    c.ask = () => {
      if (incoming.get(id) !== c) return;
      if (!congested()) send(id,{type:'pull',token:c.token,seq:++c.seq});
      c.timer = setTimeout(c.ask,1800);
    };
    c.timeout = setTimeout(c.fail,12000);
    c.ask();
  }
  async function snapshot(id,m) {
    if (!local || !getKey() || !Number.isSafeInteger(m.seq) || congested()) return;
    let c = outgoing.get(id);
    if (c && c.token !== m.token) return;
    if (!c?.backup) {
      close(outgoing,id);
      c = {token:m.token,backup:true,canvas:document.createElement('canvas')};
      outgoing.set(id,c);
    }
    const source = tiles.get('me')?.querySelector('video');
    if (Date.now()-c.last < 190) return;
    if (!source?.videoWidth || source.readyState < 2 || source.paused || local.muted) {
      source?.play().catch(()=>{});
      send(id,{type:'not-ready',token:m.token});
      return;
    }
    c.last = Date.now();
    const canvas = c.canvas;
    const scale = Math.min(1,256/Math.max(source.videoWidth,source.videoHeight));
    canvas.width = Math.round(source.videoWidth*scale);
    canvas.height = Math.round(source.videoHeight*scale);
    canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
    let bytes;
    for (const q of [.50,.32,.18,.10]) {
      bytes = canvas.toDataURL('image/jpeg',q).split(',')[1];
      if (bytes.length <= 6600) break;
    }
    if (!bytes || bytes.length > 6600) {
      canvas.width = Math.round(canvas.width/2);
      canvas.height = Math.round(canvas.height/2);
      canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
      bytes = canvas.toDataURL('image/jpeg',.25).split(',')[1];
      if (!bytes || bytes.length > 6600) throw Error('Frame too large');
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt({
      name:'AES-GCM',iv,additionalData:header(ownId(),'camera/'+id+'/'+c.token+'/'+m.seq)
    },getKey(),decode(bytes));
    if (outgoing.get(id) === c && !congested()) {
      send(id,{type:'frame',token:c.token,seq:m.seq,body:encode(iv)+encode(new Uint8Array(cipher))});
    }
  }
  async function paint(id,c,m) {
    if (!c?.backup || m.token !== c.token || m.seq !== c.seq || c.busy ||
        typeof m.body !== 'string' || m.body.length > 6800) return;
    c.busy = true;
    try {
      const plain = await crypto.subtle.decrypt({
        name:'AES-GCM',iv:decode(m.body.slice(0,16)),
        additionalData:header(id,'camera/'+ownId()+'/'+c.token+'/'+m.seq)
      },getKey(),decode(m.body.slice(16)));
      const frame = new Image();
      frame.src = 'data:image/jpeg;base64,'+encode(new Uint8Array(plain));
      await frame.decode();
      if (incoming.get(id) !== c || c.seq !== m.seq) return;
      clearTimeout(c.timer);
      clearTimeout(c.timeout);
      if (!c.image) {
        c.image = frame;
        display(id,null,frame);
      } else c.image.src = frame.src;
      if (expanded === c.image) large.src = frame.src;
      c.timeout = setTimeout(c.fail,12000);
      c.timer = setTimeout(c.ask,210);
    } finally { c.busy = false; }
  }
  function open(id,token,sending) {
    const map = sending ? outgoing : incoming;
    close(map,id);
    const c = {token,good:0,pending:[]};
    map.set(id,c);
    const active = () => map.get(id) === c;
    const transmit = data => { if (active()) send(id,{token,sending,...data}); };
    c.fail = () => {
      if (!active()) return;
      if (sending) {
        transmit({type:'failed'});
        close(map,id);
      } else if (getKey()) {
        backup(id,c);
      } else {
        stopWatching(id);
        note('Видео не подключилось. Можно снова нажать «Смотреть».');
      }
    };
    c.timeout = setTimeout(c.fail,!sending && getKey() ? 6000 : 30000);
    c.queue = Promise.resolve().then(async () => {
      const settings = await ice();
      if (!active()) return;
      const pc = c.pc = new RTCPeerConnection(settings);
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') c.fail();
        if (sending && pc.connectionState === 'connected') clearTimeout(c.timeout);
      };
      pc.onicecandidate = e => { if (e.candidate) transmit({type:'ice',candidate:e.candidate}); };
      if (!sending) {
        pc.ontrack = e => {
          if (!active() || e.track.kind !== 'video') return;
          display(id,new MediaStream([e.track]));
          e.track.onended = c.fail;
        };
        return;
      }
      c.sender = pc.addTransceiver(local,{direction:'sendonly',sendEncodings:[
        {maxBitrate:250000,maxFramerate:18,priority:'low'}
      ]}).sender;
      c.timer = setInterval(() => adapt(c).catch(()=>{}),2500);
      await pc.setLocalDescription(await pc.createOffer());
      transmit({type:'sdp',description:pc.localDescription});
    }).catch(c.fail);
  }
  function receive(id,m) {
    if (!peers.has(id)) return;
    if (m.type === 'on') {
      available.add(id);
      if (!incoming.has(id)) promptWatch(id);
      return;
    }
    if (m.type === 'off') {
      available.delete(id);
      close(incoming,id);
      clear(id);
      return;
    }
    if (typeof m.token !== 'string' || m.token.length > 64) return;
    if (m.type === 'pull') return snapshot(id,m).catch(()=>{
      if (outgoing.get(id)?.token === m.token) send(id,{type:'capture-error',token:m.token});
    });
    const view = incoming.get(id);
    if (view?.backup && view.token === m.token) {
      const explain = reason => {
        view.reason = reason;
        view.status.textContent = reason;
      };
      if (m.type === 'not-ready') return explain('Камера на паузе. Попросите собеседника открыть вкладку звонка.');
      if (m.type === 'capture-error') return explain('Камера не передала кадр. Попросите собеседника перезапустить камеру.');
      if (m.type === 'frame') return paint(id,view,m).catch(()=>explain('Кадр получен, но не открылся. Войдите по новой ссылке.'));
    }
    if (m.type === 'watch') {
      if (local) open(id,m.token,true);
      else send(id,{type:'off'});
      return;
    }
    if (m.type === 'cancel') {
      if (outgoing.get(id)?.token === m.token) close(outgoing,id);
      return;
    }
    const c = (m.sending ? incoming : outgoing).get(id);
    if (!c || c.backup || c.token !== m.token) return;
    if (m.type === 'failed') return c.fail();
    c.queue = c.queue.then(async () => {
      const pc = c.pc;
      if (!pc || pc.signalingState === 'closed') return;
      if (m.type === 'ice') {
        if (!pc.remoteDescription) c.pending.push(m.candidate);
        else await pc.addIceCandidate(m.candidate);
      } else if (m.type === 'sdp' && m.description?.type === (m.sending ? 'offer' : 'answer')) {
        await pc.setRemoteDescription(m.description);
        if (m.sending) {
          await pc.setLocalDescription(await pc.createAnswer());
          if (incoming.get(id) === c) send(id,{type:'sdp',token:m.token,sending:false,description:pc.localDescription});
        }
        for (const candidate of c.pending.splice(0)) await pc.addIceCandidate(candidate);
      }
    }).catch(c.fail);
  }
  function audioOnly() {
    if (toggle.getAttribute('aria-pressed') === 'true') stop();
    for (const id of [...incoming.keys()]) stopWatching(id);
  }
  return {announce,receive,remove,disconnect,audioOnly,reset(){stop();disconnect();cached=null;}};
};
