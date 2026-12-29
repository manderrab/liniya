// One video-only connection per requested direction. Neither side touches the mic.
window.createCamera = function ({peers, send, config, fallback, congested, note}) {
  const panel = document.getElementById('cameras');
  const toggle = document.getElementById('cameraBtn');
  const big = document.getElementById('bigCam');
  const screen = big.querySelector('video');
  const incoming = new Map(), outgoing = new Map(), tiles = new Map(), available = new Set();
  let local, generation = 0, facing = 'user', cached, expires = 0;
  if (!window.RTCPeerConnection) return;
  big.querySelector('button').onclick = () => big.close();
  big.onclose = () => { screen.srcObject = null; };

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
    const video = tile.querySelector('video');
    if (video) {
      if (screen.srcObject === video.srcObject) big.close();
      video.srcObject = null;
    }
    tile.remove();
    tiles.delete(id);
  }
  function display(id, stream) {
    clear(id);
    const mine = id === 'me';
    const name = mine ? 'Вы' : peers.get(id).name;
    const tile = document.createElement('div');
    tile.className = 'camTile';
    const video = document.createElement('video');
    video.autoplay = video.muted = video.playsInline = true;
    video.srcObject = stream;
    if (mine && facing === 'user') video.style.transform = 'scaleX(-1)';
    const zoom = button('', () => {
      screen.style.transform = video.style.transform;
      screen.srcObject = stream;
      big.showModal();
    }, 'zoom');
    zoom.setAttribute('aria-label','Развернуть видео · ' + name);
    const label = document.createElement('span');
    label.textContent = name;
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
  }
  function promptWatch(id) {
    clear(id);
    if (!available.has(id)) return;
    const b = button('Смотреть · ' + peers.get(id).name, () => {
      b.textContent = 'Отменить подключение';
      b.onclick = () => stopWatching(id);
      const token = crypto.randomUUID();
      open(id, token, false);
      send(id,{type:'watch',token});
    });
    tiles.set(id,b);
    panel.append(b);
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
      } else {
        stopWatching(id);
        note('Видео не подключилось. Можно снова нажать «Смотреть».');
      }
    };
    c.timeout = setTimeout(c.fail,30000);
    c.queue = Promise.resolve().then(async () => {
      const settings = await ice();
      if (!active()) return;
      const pc = c.pc = new RTCPeerConnection(settings);
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') c.fail();
        if (pc.connectionState === 'connected') clearTimeout(c.timeout);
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
    if (!c || c.token !== m.token) return;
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
  return {announce,receive,remove,disconnect,reset(){stop();disconnect();cached=null;}};
};
