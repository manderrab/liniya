(() => {
  const MAX = 3, $ = (id) => document.getElementById(id);
  const defaultIce = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
  let ICE, reconnectTimer, retries = 0;
  const rm = location.pathname.match(/^\/r\/([a-z0-9-]{3,40})$/);
  let roomId = rm ? rm[1] : null;
  const rnd = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => 'abcdefghjkmnpqrstuvwxyz23456789'[x % 31]).join('');
  let clientId = null;
  try { clientId = sessionStorage.getItem('liniya-cid'); } catch (e) {}
  if (!clientId) { clientId = rnd(24); try { sessionStorage.setItem('liniya-cid', clientId); } catch (e) {} }
  const lobby = $('lobby'), roomEl = $('room'), note = $('note'), nameIn = $('name'), stage = $('stage');
  try { nameIn.value = localStorage.getItem('liniya-name') || ''; } catch (e) {}
  const qs = new URLSearchParams(location.search), DEBUG = qs.has('debug');
  let voice = roomId ? roomId.startsWith('voice-') : qs.get('mode') !== 'rtc' && !qs.has('relay');
  function showInvitation() {
    $('codeBtn').hidden = true;
    $('heading').innerHTML = 'Вас <span>пригласили</span>';
    $('lt').textContent = 'Войдите с микрофоном или слушайте и отвечайте в чате.';
    $('goTxt').textContent = 'Подключиться';
    $('otherMode').hidden = true;
  }
  if (roomId) showInvitation();
  if (!voice) {
    $('modeInfo').textContent = 'Режим WebRTC. Если нет связи, создайте новый звонок через сервер.';
    $('otherMode').href = '/';
    $('otherMode').textContent = 'Звонок через сервер';
    if (!roomId) $('lt').textContent = 'Звонок через WebRTC. Для подключения отправьте друзьям ссылку.';
  }
  $('helpBtn').onclick = () => $('help').showModal();
  if (navigator.share) $('inviteText').textContent = 'Поделиться ссылкой';
  const setNote = (el, t, err) => { el.textContent = t || ''; el.classList.toggle('err', !!err); };
  const icon = (id) => `<svg class="i"><use href="#${id}"/></svg>`;

  let wantCode = false, lookup = null, codeDeadline = 0;
  const codeDialog = $('codeDialog'), digits = $('digits');
  $('codeBtn').hidden = !!roomId;
  $('codeBtn').onclick = () => {
    digits.value = '';
    setNote($('codeNote'), '');
    codeDialog.showModal();
    digits.focus();
  };
  codeDialog.onclose = () => {
    lookup?.abort();
    lookup = null;
    digits.readOnly = false;
  };
  digits.oninput = async () => {
    digits.value = digits.value.replace(/\D/g,'').slice(0,4);
    if (digits.value.length !== 4 || lookup) return;
    const task = lookup = new AbortController();
    const timeout = setTimeout(()=>task.abort(),16000);
    const listenOnly = $('codeListen').checked;
    digits.readOnly = true;
    setNote($('codeNote'), 'Подключаемся…');
    let message = 'Не удалось подключиться. Повторите попытку или попросите ссылку.';
    try {
      const pair = await crypto.subtle.generateKey({
        name:'RSA-OAEP',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'
      },false,['encrypt','decrypt']);
      const key = encode(new Uint8Array(await crypto.subtle.exportKey('spki',pair.publicKey)));
      const response = await fetch('/join-code',{
        method:'POST',headers:{'Content-Type':'application/json'},signal:task.signal,
        body:JSON.stringify({code:digits.value,key,clientId})
      });
      if (!response.ok) {
        if (response.status === 429) message = 'Слишком много попыток. Попробуйте через минуту.';
        if (response.status === 404) message = 'Код неверный или уже не действует. Уточните его у хозяина.';
        throw Error();
      }
      const {box} = await response.json();
      const raw = await crypto.subtle.decrypt({name:'RSA-OAEP'},pair.privateKey,decode(box));
      const path = new TextDecoder().decode(raw);
      if (!/^\/r\/[a-z0-9-]{3,40}(#[A-Za-z0-9_-]{43})?$/.test(path)) throw Error();
      if (lookup !== task || task.signal.aborted || !codeDialog.open) return;
      roomId = path.slice(3).split('#')[0];
      voice = roomId.startsWith('voice-');
      history.replaceState(null,'',path);
      codeDialog.close();
      showInvitation();
      enter(listenOnly);
    } catch {
      if (lookup === task && codeDialog.open) {
        digits.value = '';
        digits.readOnly = false;
        digits.focus();
        setNote($('codeNote'),message,true);
      }
    } finally {
      clearTimeout(timeout);
      if (lookup === task) lookup = null;
    }
  };
  async function wrapLink(m,friend=false) {
    const socket = ws;
    if (!friend && (hostId !== myId || !codeDeadline)) return;
    const key = await crypto.subtle.importKey('spki',decode(m.key),{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
    const path = location.pathname + (voice ? location.hash : '');
    const box = await crypto.subtle.encrypt({name:'RSA-OAEP'},key,new TextEncoder().encode(path));
    if (ws === socket && socket.readyState === 1 && (friend || codeDeadline))
      socket.send(JSON.stringify({type:friend?'friend-reply':'wrapped-link',token:m.token,box:encode(new Uint8Array(box))}));
  }
  function showCode(m) {
    codeDeadline = m?.code ? Date.now()+m.ttl : 0;
    $('roomCode').textContent = m?.code || '';
    $('activeCode').hidden = !codeDeadline;
    $('manageCode').textContent = codeDeadline ? 'Отключить' : 'Создать код';
    updateCode();
  }
  function updateCode() {
    $('codePanel').hidden = !myId || hostId !== myId || peers.size >= 2 || ws?.readyState !== 1;
    if (!codeDeadline) return;
    const sec = Math.max(0,Math.ceil((codeDeadline-Date.now())/1000));
    $('codeTime').textContent = Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
    if (!sec) showCode(null);
  }
  $('manageCode').onclick = () => {
    if (ws?.readyState === 1) ws.send(JSON.stringify({type:'manage-code',enable:!codeDeadline}));
  };
  setInterval(updateCode,1000);

  $('goBtn').onclick = () => enter(false);
  $('listenBtn').onclick = () => enter(true);
  function enter(listenOnly) {
    const chosen = nameIn.value.trim();
    const name = chosen || 'Гость ' + (crypto.getRandomValues(new Uint16Array(1))[0] % 900 + 100);
    try { localStorage.setItem('liniya-name', chosen); } catch (e) {}
    if (!roomId) {
      wantCode = true;
      const url = voice ? newVoiceLink() : '/r/' + rnd(12) + location.search;
      history.replaceState(null, '', url);
      roomId = location.pathname.slice(3);
      showInvitation();
    }
    if (voice && !/^#[a-zA-Z0-9_-]{43}$/.test(location.hash)) {
      return setNote(note, 'Нужна полная ссылка с ключом после #. Попросите новое приглашение.', true);
    }
    join(name, listenOnly).catch(() => endCall('Не удалось начать звонок. Откройте ссылку в браузере и попробуйте снова.', true));
  }
  nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('goBtn').click(); });

  let ws, myId, myName, localStream, audioCtx, hostId = null, muted = false, selfMeter = null, wl = null, keepEl = null;
  const peers = new Map();
  let camera, loadingCamera = false;
  const waitingCameras = new Set();
  function loadCamera() {
    if (camera || loadingCamera) return;
    loadingCamera = true;
    const script = document.createElement('script');
    script.src = '/camera.js?v=3';
    script.onerror = () => { loadingCamera = false; };
    script.onload = () => {
      loadingCamera = false;
      camera = window.createCamera?.({
        peers, send:(id,video)=>sendSignal(id,{video}),
        getKey:()=>voice ? voiceKey : null,
        ownId:()=>myId, encode, decode, header,
        config:()=>voice ? null : ICE, fallback:defaultIce,
        congested:()=>ws?.bufferedAmount > 8192,
        note:message=>setNote($('roomNote'),message,!!message)
      });
      if (camera) $('cameraBtn').classList.remove('hidden');
      for (const id of waitingCameras) camera?.receive(id,{type:'on'});
      waitingCameras.clear();
    };
    document.head.append(script);
  }
  const faces = ['🐿️','🧚','🐵'];
  let avatar;
  const face = id => faces[id === myId ? avatar : peers.get(id)?.avatar] || '🙂';
  const {resetChat, receivePart, refreshChat} = createChat({
    $, peers, face, stage, get myId(){return myId}, get ws(){return ws},
    get voice(){return voice}, get voiceKey(){return voiceKey},
    encode:b=>encode(b), decode:b=>decode(b), header:(id,seq)=>header(id,seq)
  });
  // ---------- фон: экран не гаснет, звонок виден в уведомлениях ----------
  // Keep the actual remote mix attached to the browser media session.
  let output, micSource, lastFrame = 0, lastSound = 0, lastRepair = 0, watchdog;
  function showMicState() {
    const track = localStream?.getAudioTracks()[0];
    const active = !!track && !muted && !track.muted && track.readyState === 'live';
    try { navigator.mediaSession?.setMicrophoneActive?.(active); } catch {}
    const stale = voice && Date.now() - lastFrame > 3500;
    const quiet = voice && peers.size && Date.now() - lastSound > 20000;
    $('repair').hidden = listening || !myId || (audioCtx?.state === 'running' && !keepEl?.paused &&
      (muted || (active && !stale && !quiet)));
    $('repair').textContent = quiet && active && !stale ? 'Долго тишина · Проверить микрофон' : 'Восстановить звук';
  }
  function recoverAudio() {
    if (!audioCtx || !myId) return;
    if (navigator.audioSession?.state !== 'interrupted') {
      if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
      if (keepEl?.paused) keepEl.play().catch(() => {});
    }
    const now = Date.now(), track = localStream?.getAudioTracks()[0];
    if (voice && !muted && track?.readyState === 'live' && !track.muted &&
        audioCtx.state === 'running' && capture && now-lastFrame > 3500 && now-lastRepair > 6000) {
      lastRepair = now;
      bindCapture();
    }
    showMicState();
  }
  function watchTrack() {
    const track = localStream.getAudioTracks()[0];
    track.onmute = track.onended = () => { if (localStream) showMicState(); };
    track.onunmute = () => recoverAudio();
    lastSound = lastFrame = Date.now();
    showMicState();
  }
  const filter = $('filter'), direct = $('direct');
  const sound = $('sound'), devices = $('inputDevice'), boost = $('boost');
  let selectedInput = '', micGain, peak = 0;
  async function listInputs() {
    const track = localStream?.getAudioTracks()[0];
    if (!track || listening || !sound.open || !navigator.mediaDevices?.enumerateDevices) return;
    const inputs = await navigator.mediaDevices.enumerateDevices().catch(()=>[]);
    if (!sound.open || track !== localStream?.getAudioTracks()[0]) return;
    const current = track.getSettings().deviceId;
    const possible = inputs.filter(d=>d.kind==='audioinput' && d.deviceId);
    const label = track.label || possible.find(d=>d.deviceId===current)?.label || 'Системный микрофон';
    devices.replaceChildren(new Option('По умолчанию',''));
    for (const d of possible) devices.add(new Option(d.label || 'Микрофон ' + devices.length, d.deviceId));
    devices.value = possible.some(d=>d.deviceId===current) ? current : '';
    devices.disabled = filter.disabled || possible.length < 2;
    $('inputHint').textContent = 'Вход браузера — ' + label +
      (possible.length < 2 ? '. Выбор устройства доступен только в системе.' : '');
  }
  navigator.mediaDevices?.addEventListener?.('devicechange', listInputs);
  $('soundBtn').onclick = () => {
    setNote($('micHint'),'');
    sound.showModal();
    devices.disabled = true;
    listInputs();
  };
  devices.onchange = () => refreshMic(false, false, true);
  boost.oninput = () => {
    $('boostValue').textContent = boost.value+'%';
    if (micGain) micGain.gain.setTargetAtTime(Number(boost.value)/100,audioCtx.currentTime,0.01);
  };
  function micNote(message,err) {
    setNote(sound.open ? $('micHint') : $('roomNote'), message, err);
  }
  let preview = null;
  const testBtn = $('testMic');
  function stopPreview(message = '') {
    const check = preview;
    if (!check) return;
    preview = null;
    clearTimeout(check.timer);
    if (check.source) {
      check.source.onended = null;
      check.source.stop();
      check.source.disconnect();
    }
    check.samples.fill(0);
    testBtn.textContent = 'Проверить голос · 4 с';
    devices.disabled = direct.disabled = filter.disabled = boost.disabled = false;
    micNote(message);
    listInputs();
  }
  testBtn.onclick = () => {
    if (preview) return stopPreview('Проверка остановлена.');
    if (muted || !capture) return micNote('Сначала включите микрофон.');
    if (filter.disabled) return;
    recoverAudio();
    devices.disabled = direct.disabled = filter.disabled = boost.disabled = true;
    testBtn.textContent = 'Остановить проверку';
    preview = {samples:new Float32Array(64000), offset:0,
      timer:setTimeout(()=>stopPreview('Проверка прервана. Проверьте микрофон.'),12000)};
    micNote('Говорите 4 секунды. Собеседники сейчас вас не слышат.');
  };
  sound.addEventListener('close',()=>stopPreview());
  function previewFrame(data) {
    const check = preview;
    if (check.source) return;
    const pcm = typeof VoiceCodec === 'undefined' ? new Int16Array(data) :
      VoiceCodec.decode(VoiceCodec.encode(data).buffer);
    for (const sample of pcm) check.samples[check.offset++] = sample / 32768;
    if (check.offset < check.samples.length) return;
    const buffer = audioCtx.createBuffer(1,check.samples.length,16000);
    buffer.copyToChannel(check.samples,0);
    check.source = audioCtx.createBufferSource();
    check.source.buffer = buffer;
    check.source.connect(audioCtx.destination);
    check.source.onended = () => stopPreview('Проверка завершена. Вас снова слышно в звонке.');
    micNote('Слушайте свой голос. Передача возобновится через 4 секунды.');
    check.source.start();
  }
  $('repair').onclick = () => refreshMic(false);
  filter.onchange = () => refreshMic(true);
  direct.onchange = () => refreshMic(false, true);
  async function refreshMic(changingFilter, changingMode = false, changingInput = false) {
    recoverAudio();
    if (!myId || !localStream || filter.disabled || preview) return;
    const first = listening;
    if (first) {
      $('muteBtn').disabled = true;
      setNote($('roomNote'), 'Разрешите доступ к микрофону…');
      try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch {}
    }
    const original = localStream;
    const headphones = direct.checked;
    const requested = !headphones && filter.checked;
    const input = changingInput ? devices.value : selectedInput;
    devices.disabled = direct.disabled = filter.disabled = true;
    $('repair').disabled = true;
    try {
      const replacement = await navigator.mediaDevices.getUserMedia({
        audio: { ...micOptions.audio,
          ...(input ? {deviceId:{exact:input}} : {}),
          echoCancellation: changingMode ? { exact: !headphones } : !headphones,
          noiseSuppression: changingFilter || headphones ? { exact: requested } : requested,
          autoGainControl: headphones ? {exact:false} : false
        }, video: false
      });
      if (localStream !== original) { replacement.getTracks().forEach(t => t.stop()); return; }
      const track = replacement.getAudioTracks()[0];
      track.enabled = !muted;
      const actual = track.getSettings().noiseSuppression ?? requested;
      if (((changingFilter || headphones) && actual !== requested) || (changingMode && track.getSettings().echoCancellation === headphones)) { track.stop(); throw Error(); }
      if (changingInput && input && track.getSettings().deviceId && track.getSettings().deviceId !== input) {
        track.stop();
        throw Error();
      }
      selectedInput = input;
      micOptions.audio.noiseSuppression = actual;
      micOptions.audio.echoCancellation = !headphones;
      const old = original.getAudioTracks()[0];
      if (old) original.removeTrack(old);
      original.addTrack(track);
      old?.stop();
      selfMeter?.stop();
      selfMeter = makeMeter(original);
      watchTrack();
      if (voice) bindCapture();
      else for (const p of peers.values()) {
        const sender = p.pc.getSenders().find(s => s.track === old);
        if (sender) await sender.replaceTrack(track);
      }
      if (original !== localStream) return;
      if (first) {
        listening = false;
        showFilter();
        setMuted(false);
        setNote($('roomNote'), 'Микрофон включён.');
        return;
      }
      if (changingInput) {
        micNote('Микрофон переключён.');
        return;
      }
      if (changingMode) {
        micNote(headphones ? 'Обработка голоса отключена. Используйте наушники, чтобы не было эха.' : 'Подавление эха включено.');
        return;
      }
      micNote(!changingFilter ? 'Микрофон подключён заново.' :
        requested ? 'Если голос обрывается, отключите подавление шума.' : 'Подавление шума выключено.');
    } catch {
      if (original !== localStream) return;
      if (first) {
        try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
        setNote($('roomNote'), noMic, true);
        return;
      }
      micNote(changingInput ? 'Не удалось выбрать этот микрофон. Проверьте подключение.' : changingMode ? 'Браузер не смог переключить режим наушников.' : changingFilter ?
        'Браузер не смог изменить подавление шума.' :
        'Проверьте доступ к микрофону и отключите голосовой чат в игре.', true);
    } finally {
      if (original === localStream) {
        showFilter();
        $('muteBtn').disabled = direct.disabled = filter.disabled = $('repair').disabled = false;
        listInputs();
      }
    }
  }
  const micOptions = { audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false }, video: false };
  async function lock() { try { if (navigator.wakeLock && !wl) { wl = await navigator.wakeLock.request('screen'); wl.addEventListener('release', () => { wl = null; }); } } catch (e) {} }
  function setupBackground() {
    output = audioCtx.createMediaStreamDestination();
    keepEl = new Audio();
    keepEl.srcObject = output.stream;
    keepEl.autoplay = true;
    $('audios').append(keepEl);
    keepEl.play().catch(() => {});
    audioCtx.onstatechange = () => { if (myId) recoverAudio(); };
    watchdog = setInterval(recoverAudio, 3000);
    lock();
    const ms = navigator.mediaSession;
    if (ms) {
      try { ms.metadata = new MediaMetadata({ title: 'Звонок в «Линии»', artist: myName, artwork: [{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }] }); ms.playbackState = 'playing'; } catch (e) {}
      try { ms.setActionHandler('hangup', leave); } catch (e) {}
      try { ms.setActionHandler('togglemicrophone', toggleMute); } catch (e) {}
    }
  }
  const gaming = $('gaming');
  let hiddenMic, retryMic;
  function speakingTrack() {
    return myId && gaming.checked && !listening && !muted && localStream?.getAudioTracks()[0];
  }
  async function restoreTrack(track) {
    if (document.hidden || !track || track !== speakingTrack() || track.readyState !== 'ended') return;
    try {
      const permission = await navigator.permissions.query({name:'microphone'});
      if (permission.state === 'granted' && !document.hidden && track === speakingTrack() &&
          navigator.audioSession?.state !== 'interrupted') await refreshMic(false);
    } catch { showMicState(); }
  }
  document.addEventListener('visibilitychange', () => {
    clearTimeout(retryMic);
    if (document.hidden) {
      hiddenMic = speakingTrack();
      if (gaming.checked) camera?.audioOnly();
    } else if (myId) {
      lock();
      const track = hiddenMic;
      hiddenMic = null;
      if (track) retryMic = setTimeout(()=>restoreTrack(track),1200);
    }
    recoverAudio();
  });
  navigator.audioSession?.addEventListener?.('statechange',recoverAudio);
  navigator.mediaDevices?.addEventListener?.('devicechange',recoverAudio);
  window.addEventListener('focus', () => recoverAudio());
  document.addEventListener('resume', () => recoverAudio());
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

  function beep(f) {
    if (!audioCtx) return;
    const o = audioCtx.createOscillator(), g = audioCtx.createGain(), t = audioCtx.currentTime;
    o.frequency.value = f; g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.12, t + .02); g.gain.exponentialRampToValueAtTime(.0001, t + .25);
    o.connect(g); g.connect(output); o.start(t); o.stop(t + .3);
  }

  let listening = false;
  const noMic = 'Микрофон недоступен. Вы можете слушать и писать. Для разговора разрешите доступ к микрофону и нажмите «Включить».';
  function showFilter() {
    $('soundBtn').hidden = listening;
    testBtn.hidden = $('boostRow').hidden = !voice;
    const supports = navigator.mediaDevices?.getSupportedConstraints?.();
    direct.checked = !micOptions.audio.echoCancellation;
    $('directRow').hidden = listening || !supports?.echoCancellation;
    $('filterRow').hidden = listening || direct.checked || !supports?.noiseSuppression;
    filter.checked = localStream.getAudioTracks()[0]?.getSettings().noiseSuppression ?? micOptions.audio.noiseSuppression;
  }
  async function join(name, listenOnly) {
    if ($('goBtn').disabled) return;
    $('listenBtn').disabled = $('goBtn').disabled = true;
    myName = name;
    try { if (navigator.audioSession) navigator.audioSession.type = listenOnly ? 'playback' : 'play-and-record'; } catch {}
    audioCtx = new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume();
    setupBackground();
    if (!listenOnly) {
      setNote(note, 'Разрешите доступ к микрофону…');
      try { localStream = await navigator.mediaDevices.getUserMedia(micOptions); }
      catch { localStream = null; }
    }
    listening = muted = !localStream;
    const fallback = listening && !listenOnly;
    if (listening) {
      // WebRTC negotiates an audio sender now, so replaceTrack works later
      // without renegotiation. No microphone is opened for either transport.
      localStream = voice ? new MediaStream() : audioCtx.createMediaStreamDestination().stream;
      localStream.getTracks().forEach(t => { t.enabled = false; });
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
    } else {
      selfMeter = makeMeter(localStream);
      watchTrack();
    }
    showFilter();
    syncMicButton();
    setNote(note, 'Подключаемся…');
    if (voice) {
      try { await startVoice(); }
      catch { return endCall('Не удалось включить звук. Откройте ссылку в актуальном браузере.', true); }
      setNote($('roomNote'), fallback ? noMic : '');
      return connectSocket();
    }
    ICE = defaultIce;
    try {
      const response = await fetch('/ice', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
      const config = await response.json();
      if (response.ok && config.iceServers?.length) ICE = { iceServers: config.iceServers };
    } catch { /* Direct connections may still work. */ }
    if (!localStream) return;
    const transport = qs.get('transport');
    if (DEBUG && qs.has('relay') && ['udp', 'tcp', 'tls'].includes(transport)) {
      ICE = { iceServers: ICE.iceServers.map(server => ({
        ...server,
        urls: [server.urls].flat().filter(url => {
          if (/^turns:/i.test(url)) return transport === 'tls';
          if (!/^turn:/i.test(url)) return false;
          return transport === (/transport=tcp/i.test(url) ? 'tcp' : 'udp');
        })
      })).filter(server => server.urls.length) };
    }
    const turn = ICE.iceServers.some(s => [s.urls].flat().some(url => /^turns?:/i.test(url)));
    if (qs.has('relay') && !turn) return endCall('Нет подходящего адреса TURN. Проверьте настройки и выбранный транспорт.', true);
    if (qs.has('relay')) ICE = { ...ICE, iceTransportPolicy: 'relay' };
    setNote($('roomNote'), fallback ? noMic : turn ? '' : 'TURN недоступен. Возможна только прямая связь.', !turn);
    connectSocket();
  }

  // Dedicated rooms use the invitation fragment as a shared audio key.
  let voiceKey, capture, frameNumber = 0;
  const encode = bytes => btoa(String.fromCharCode(...bytes));
  const decode = str => Uint8Array.from(atob(str), ch => ch.charCodeAt(0));
  const header = (id, seq) => new TextEncoder().encode(roomId + '/' + id + '/' + seq);
  function newVoiceLink() {
    const secret = encode(crypto.getRandomValues(new Uint8Array(32)))
      .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    return '/r/voice-' + rnd(20) + location.search + '#' + secret;
  }

  async function startVoice() {
    const raw = decode(location.hash.slice(1).replaceAll('-', '+').replaceAll('_', '/'));
    voiceKey = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    await audioCtx.audioWorklet.addModule('/voice-worklet.js?v=3');
    if (!listening) bindCapture();
  }
  function bindCapture() {
    if (capture) { capture.port.onmessage = null; capture.port.postMessage('stop'); capture.port.close(); capture.disconnect(); micSource.disconnect(); }
    capture = new AudioWorkletNode(audioCtx, 'voice-capture');
    micSource = audioCtx.createMediaStreamSource(localStream);
    micGain?.disconnect();
    micGain = audioCtx.createGain();
    micGain.gain.value = Number(boost.value)/100;
    micSource.connect(micGain);
    micGain.connect(capture);
    // The worklet emits only silence. Keep it on the same live graph as remote voices.
    capture.connect(output);
    const node = capture;
    let queue = Promise.resolve();
    capture.port.onmessage = ({ data }) => {
      const at = performance.now();
      if (muted) { lastFrame = Date.now(); return; }
      // Feed only silence into the transport while monitoring locally.
      if (preview) {
        previewFrame(data);
        data = new ArrayBuffer(1280);
      }
      queue = queue.then(() => {
        if (node === capture && performance.now() - at < 240) return transmit(data);
      }).catch(() => {
        if (voiceKey) setNote($('roomNote'), 'Ошибка отправки звука. Войдите снова.', true);
      });
    };
  }

  async function transmit(data) {
    lastFrame = Date.now();
    if (!muted && new Int16Array(data).some(s => s !== 0)) lastSound = lastFrame;
    const socket = ws, sender = myId;
    if (!sender || muted || !peers.size || socket?.readyState !== 1 || socket.bufferedAmount > 12000) return;
    const seq = ++frameNumber, iv = crypto.getRandomValues(new Uint8Array(12));
    const compact = typeof VoiceCodec !== 'undefined' && [...peers.values()].every(p => p.adpcm);
    const frame = compact ? VoiceCodec.encode(data) : data;
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: header(sender, seq) }, voiceKey, frame);
    if (!muted && socket === ws && socket.readyState === 1 && sender === myId && voiceKey) {
      socket.send(JSON.stringify({ type: 'voice', seq, iv: encode(iv), body: encode(new Uint8Array(cipher)) }));
    }
  }

  function addListener(id, name, isMuted) {
    const gain = audioCtx.createGain();
    gain.connect(output);
    const player = new AudioWorkletNode(audioCtx, 'voice-playback', {
      numberOfInputs:0, numberOfOutputs:1, outputChannelCount:[1]
    });
    player.connect(gain);
    const p = { id, name, muted: isMuted, gain, player, vol: 1, state: 'connecting',
      last: 0, received: 0, level: 0, q: Promise.resolve(), meter: { level: () => p.level, stop() {} } };
    peers.set(id, p);
    return p;
  }

  async function playVoice(p, m) {
    if (m.seq <= p.last || peers.get(p.id) !== p) return;
    const data = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: decode(m.iv), additionalData: header(p.id, m.seq)
    }, voiceKey, decode(m.body));
    if (peers.get(p.id) !== p) return;
    const pcm = data.byteLength === 1280 ? new Int16Array(data) : VoiceCodec.decode(data);
    p.last = m.seq;
    p.received++;
    if (p.received % 50 === 0 && (audioCtx.state !== 'running' || keepEl?.paused || Date.now()-lastFrame > 3500)) recoverAudio();
    p.state = 'connected';
    clearTimeout(p.timer);
    p.timer = setTimeout(() => { p.level = 0; p.state = 'connecting'; updateStates(); }, 2500);
    if (p.muted) return;
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
    p.level = Math.min(1, Math.sqrt(sum / pcm.length) * 5 / 32768);
    p.player.port.postMessage(pcm, [pcm.buffer]);
    if (p.received === 1 || p.received % 10 === 0) updateStates();
  }

  function connectSocket() {
    const socket = ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    const deadline = setTimeout(() => {
      if (socket.readyState === WebSocket.CONNECTING) socket.close();
    }, 10000);
    socket.addEventListener('open', () => clearTimeout(deadline));
    socket.addEventListener('close', () => clearTimeout(deadline));
    socket.onopen = () => socket.send(JSON.stringify({ type: 'join', room: roomId, name: myName, clientId, avatar, muted, wantCode, adpcm: typeof VoiceCodec !== 'undefined' }));
    socket.onmessage = (ev) => { if (ws === socket) onMessage(JSON.parse(ev.data)); };
    socket.onclose = () => {
      if (socket !== ws || !localStream) return;
      camera?.disconnect();
      showCode(null);
      if (retries >= 4) return endCall('Нет связи с сервером. Войдите снова.', true);
      setNote(myId ? $('roomNote') : note, 'Восстанавливаем соединение…');
      reconnectTimer = setTimeout(connectSocket, 1000 * 2 ** retries++);
    };
  }

  async function onMessage(m) {
    if (m.type === 'code') return showCode(m);
    if (m.type === 'friend-wrap') return wrapLink(m,true).catch(()=>{});
    if (m.type === 'wrap-link') return wrapLink(m).catch(()=>{});
    if (m.type === 'full') { endCall('В этой комнате уже трое. Попросите создать новую.', true); }
    else if (m.type === 'error') { endCall('Неверная ссылка на комнату.', true); }
    else if (m.type === 'banned') { endCall('Хозяин комнаты убрал вас из этого звонка, войти снова нельзя.', true); }
    else if (m.type === 'kicked') { endCall('Хозяин комнаты убрал вас из звонка.', true); }
    else if (m.type === 'host') { hostId = m.id; render(); }
    else if (m.type === 'mute') { const p = peers.get(m.id); if (p) { p.muted = m.muted; if (m.muted) p.player?.port.postMessage('reset'); updateStates(); } }
    else if (m.type === 'joined') {
      loadCamera();
      wantCode = false;
      if (retries) {
        for (const id of [...peers.keys()]) removePeer(id);
        retries = 0;
        setNote($('roomNote'), '');
      }
      if (muted) ws.send(JSON.stringify({ type: 'mute', muted }));
      avatar = m.avatar; myId = m.id; hostId = m.hostId;
      window.linCall={room:roomId,peer:myId,proof:m.proof};
      window.dispatchEvent(new Event('lin-joined'));
      recoverAudio();
      cancelAnimationFrame(animation);
      animation = requestAnimationFrame(tick);
      lobby.classList.add('hidden'); roomEl.classList.remove('hidden'); roomEl.style.display = 'flex';
      for (const p of m.peers) { const peer = addPeer(p.id, p.name, p.muted); peer.avatar = p.avatar; peer.adpcm = p.adpcm; if (!voice) { peer.caller = true; queueOffer(peer); } }
      render();
    } else if (m.type === 'peer-joined') { Object.assign(addPeer(m.id, m.name, !!m.muted), { avatar: m.avatar, adpcm: m.adpcm }); beep(660); render(); }
    else if (m.type === 'peer-left') { removePeer(m.id); beep(330); render(); }
    else if (voice && m.type === 'check-audio') recoverAudio();
    else if (m.type === 'chat') receivePart(m);
    else if (voice && m.type === 'voice') {
      const p = peers.get(m.from);
      if (p) p.q = p.q.then(() => playVoice(p, m)).catch(() => {
        p.state = 'failed';
        if (!p.badKey) { p.badKey = true; updateStates(); }
      });
    }
    else if (m.type === 'signal' && m.data?.video) {
      if (camera) camera.receive(m.from,m.data.video);
      else if (peers.has(m.from)) {
        if (m.data.video.type === 'on') waitingCameras.add(m.from);
        if (m.data.video.type === 'off') waitingCameras.delete(m.from);
      }
    }
    else if (!voice && m.type === 'signal') { const sp = peers.get(m.from); if (sp) sp.q = sp.q.then(() => onSignal(m.from, m.data)); }
  }
  const sendSignal = (to, data) => ws?.readyState === 1 && ws.send(JSON.stringify({ type: 'signal', to, data }));

  function addPeer(id, name, isMuted) {
    camera?.announce(id);
    if (voice) return addListener(id, name, isMuted);
    const peer = { id, name, muted: !!isMuted, vol: 1, state: 'connecting', pc: new RTCPeerConnection(ICE), q: Promise.resolve(), caller: false, pending: [], attempts: 0, relay: ICE.iceTransportPolicy === 'relay', cand: {}, rp: {}, st: '', rc: 0, err: '', meter: null, gain: null, src: null, el: null };
    localStream.getTracks().forEach((t) => peer.pc.addTrack(t, localStream));
    peer.pc.onicecandidate = (e) => { if (e.candidate) { const t = e.candidate.type || '?'; peer.cand[t] = (peer.cand[t] || 0) + 1; if (t === 'relay') { const rp = e.candidate.relayProtocol || '?'; peer.rp[rp] = (peer.rp[rp] || 0) + 1; } sendSignal(id, { candidate: e.candidate }); } };
    peer.pc.onicecandidateerror = (e) => { const url = ICE.iceServers.flatMap(s => s.urls).indexOf(e.url);
      peer.err = ' err' + e.errorCode + (url >= 0 ? '@' + (url + 1) : ''); if (DEBUG) updateStates(); };
    peer.pc.oniceconnectionstatechange = () => { if (DEBUG) updateStates(); };
    peer.pc.ontrack = (e) => {
      const stream = e.streams[0];
      // элемент <audio> без звука нужен Chrome, чтобы поток пошёл в Web Audio; сам звук играет через усилитель
      peer.el = new Audio(); peer.el.srcObject = stream; peer.el.muted = true; peer.el.play().catch(() => {});
      peer.src = audioCtx.createMediaStreamSource(stream);
      peer.gain = audioCtx.createGain(); peer.gain.gain.value = peer.vol;
      peer.src.connect(peer.gain); peer.gain.connect(output);
      peer.meter = makeMeter(stream);
    };
    peer.pc.onconnectionstatechange = () => {
      const s = peer.pc.connectionState;
      peer.state = s === 'connected' ? 'connected' : s === 'failed' ? 'failed' : 'connecting';
      clearTimeout(peer.timer);
      if (s === 'connected') peer.attempts = 0;
      if (peer.caller && (s === 'failed' || s === 'disconnected')) scheduleRestart(peer);
      updateStates();
    };
    peers.set(id, peer);
    return peer;
  }

  // ICE already checks direct and relayed routes in parallel. Don't interrupt checking.
  function scheduleRestart(peer) {
    if (peer.attempts >= 2) return;
    peer.timer = setTimeout(() => {
      if (peers.get(peer.id) !== peer || ws?.readyState !== 1) return;
      if (!['disconnected', 'failed'].includes(peer.pc.connectionState)) return;
      if (peer.pc.signalingState !== 'stable') return;
      peer.attempts++;
      queueOffer(peer, true);
    }, peer.pc.connectionState === 'disconnected' ? 5000 : 1500 * (peer.attempts + 1));
  }

  function queueOffer(peer, restart = false) {
    peer.q = peer.q.then(async () => {
      if (peers.get(peer.id) !== peer || peer.pc.signalingState !== 'stable') return;
      const offer = await peer.pc.createOffer({ iceRestart: restart });
      await peer.pc.setLocalDescription(offer);
      sendSignal(peer.id, { sdp: peer.pc.localDescription });
    }).catch(() => { peer.err = ' offerErr'; });
  }

  async function acceptCandidate(peer, candidate) {
    try { await peer.pc.addIceCandidate(candidate); peer.rc++; }
    catch { peer.err = ' candidateErr'; }
  }
  async function onSignal(from, data) {
    const peer = peers.get(from);
    if (!peer) return;
    if (data.relay) return; // Ignore legacy fallback notices.
    try {
      if (data.sdp) {
        await peer.pc.setRemoteDescription(data.sdp);
        for (const candidate of peer.pending.splice(0)) await acceptCandidate(peer, candidate);
        if (data.sdp.type === 'offer') { const a = await peer.pc.createAnswer(); await peer.pc.setLocalDescription(a); sendSignal(from, { sdp: peer.pc.localDescription }); }
      } else if (data.candidate) {
        if (!peer.pc.remoteDescription || peer.pc.signalingState === 'have-local-offer') peer.pending.push(data.candidate);
        else await acceptCandidate(peer, data.candidate);
      }
    } catch (e) { console.warn('signal error', e); peer.err += ' sigErr'; }
  }
  function removePeer(id) {
    waitingCameras.delete(id);
    camera?.remove(id);
    const p = peers.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    p.pc?.close();
    if (p.player) {
      p.player.port.postMessage('stop');
      p.player.disconnect();
    }
    if (p.meter) p.meter.stop();
    try { if (p.src) p.src.disconnect(); if (p.gain) p.gain.disconnect(); } catch (e) {}
    if (p.el) p.el.srcObject = null;
    peers.delete(id);
  }

  function makeMeter(stream) {
    const src = audioCtx.createMediaStreamSource(stream), an = audioCtx.createAnalyser();
    an.fftSize = 512; src.connect(an);
    const buf = new Float32Array(an.fftSize);
    return {
      level() { an.getFloatTimeDomainData(buf); let s = 0; for (let i = 0; i < buf.length; i++) { const v = buf[i]; s += v * v; } return Math.min(1, Math.sqrt(s / buf.length) * 5); },
      stop() { try { src.disconnect(); } catch (e) {} }
    };
  }

  // ---------- интерфейс ----------
  function card(key, name, empty) {
    const el = document.createElement('div');
    el.className = 'slot' + (empty ? ' empty' : ''); el.dataset.key = key;
    let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
    h = 235 + (h % 80);
    el.innerHTML = `<div class="av"><span></span><i class="bd">${icon('mic')}</i></div><div class="nm"><span class="who"></span><b class="dot"></b></div><div class="st"></div>`;
    const av = el.querySelector('.av');
    if (!empty) av.style.background = `linear-gradient(145deg,hsl(${h},75%,60%),hsl(${h + 30},70%,26%))`;
    av.firstChild.textContent = face(key === 'me' ? myId : key);
    el.querySelector('.who').textContent = name;
    return el;
  }
  let started = null;
  function updateClock() {
    if (!myId) return;
    if (!started && [...peers.values()].some(p => p.state === 'connected')) started = Date.now();
    const seconds = Math.floor((Date.now() - started) / 1000);
    $('clock').textContent = started ? [Math.floor(seconds/60),seconds%60].map(n => String(n).padStart(2,'0')).join(':') : '';
  }
  setInterval(updateClock,1000);
  function render() {
    stage.innerHTML = '';
    const me = card('me', myName + ' (вы)', false);
    if (hostId === myId) me.querySelector('.nm').after(Object.assign(document.createElement('div'), { className: 'crown', textContent: 'хозяин комнаты' }));
    stage.appendChild(me);
    for (const p of peers.values()) {
      const c = card(p.id, p.name, false);
      if (p.id === hostId) c.querySelector('.nm').after(Object.assign(document.createElement('div'), { className: 'crown', textContent: 'хозяин комнаты' }));
      const v = document.createElement('label');
      v.className = 'vol';
      v.innerHTML = '<input type="range" min="0" max="300" step="5" aria-label="Громкость собеседника"><output></output>';
      const r = v.querySelector('input'), o = v.querySelector('output');
      const show = () => { o.textContent = 'Громкость ' + r.value + '%'; v.classList.toggle('boost', r.value > 100); };
      r.value = Math.round(p.vol * 100); show();
      r.addEventListener('input', () => { p.vol = r.value / 100; if (p.gain) p.gain.gain.value = p.vol; show(); });
      c.appendChild(v);
      if (hostId === myId) {
        const k = document.createElement('button');
        k.className = 'kick'; k.textContent = 'Убрать из звонка';
        k.addEventListener('click', () => { if (confirm('Убрать ' + p.name + ' из звонка? Он не сможет войти в эту комнату снова.')) ws.send(JSON.stringify({ type: 'kick', id: p.id })); });
        c.appendChild(k);
      }
      stage.appendChild(c);
    }
    refreshChat();
    updateCode();
    $('invite').hidden = peers.size > 0;
    stage.classList.toggle('trio', peers.size === 2);
    $('copyBtn').hidden = peers.size === 2 || (!peers.size && !navigator.share);
    if (!peers.size) started = null;
    updateClock();
    const n = peers.size + 1;
    $('count').textContent = `${n} из ${MAX}`;
    updateStates();
  }
  function label(key) {
    if (key === 'me') return listening ? 'Слушаю без микрофона' : muted ? 'Микрофон выключен' : 'На связи';
    const p = peers.get(key);
    if (!p) return '';
    const el = stage.querySelector(`[data-key="${key}"]`);
    let t;
    if (p.state === 'failed') t = 'Нет связи. Проверьте сеть или войдите снова.';
    else if (p.muted) t = 'Микрофон выключен';
    else if (p.state === 'connecting') t = 'Подключается…';
    else t = el && el.classList.contains('speaking') ? 'Говорит' : 'На связи';
    if (voice) {
      if (p.badKey && !p.received) return 'Проверьте ключ приглашения';
      return t + (DEBUG ? ' [WS audio' + p.received + ']' : '');
    }
    if (DEBUG) t += ` [h${p.cand.host || 0} s${p.cand.srflx || 0} r${p.cand.relay || 0} in${p.rc} ${p.pc.connectionState}/${p.pc.iceConnectionState}${p.relay ? ' RELAY' : ''}${p.err} ${Object.entries(p.rp).map(([k, v]) => k + v).join(',')}${p.st}]`;
    return t;
  }
  function updateStates() {
    for (const el of stage.querySelectorAll('.slot:not(.empty)')) {
      const key = el.dataset.key, p = peers.get(key), isMuted = key === 'me' ? muted : p && p.muted;
      el.classList.toggle('muted', !!isMuted);
      if (isMuted) el.classList.remove('speaking');
      el.dataset.s = key === 'me' ? 'connected' : p ? p.state : '';
      el.querySelector('.st').textContent = label(key);
      el.querySelector('.bd').innerHTML = icon(isMuted ? 'micoff' : 'mic');
    }
  }
  if (DEBUG && !voice) setInterval(async () => {
    for (const p of peers.values()) {
      try {
        let route = '', audio = 0;
        let n = 0, ok = 0, pr = 0, tx = 0, rx = 0;
        const stats = await p.pc.getStats();
        stats.forEach((x) => {
          if (x.type === 'inbound-rtp' && x.kind === 'audio') audio += x.packetsReceived || 0;
          if (x.type === 'transport' && x.selectedCandidatePairId) {
            const pair = stats.get(x.selectedCandidatePairId);
            const local = stats.get(pair?.localCandidateId), remote = stats.get(pair?.remoteCandidateId);
            route = ' ' + [local?.candidateType, remote?.candidateType].join('/') + ' ' + (local?.relayProtocol || local?.protocol || '');
          }
          if (x.type === 'candidate-pair') { n++; tx += x.requestsSent || 0; rx += x.responsesReceived || 0; if (x.state === 'succeeded') ok++; if (x.state === 'in-progress') pr++; } });
        p.st = ` pairs${n} ok${ok} wait${pr} tx${tx} rx${rx} restart${p.attempts} audio${audio}${route}`;
      } catch (e) {}
    }
    updateStates();
  }, 2000);
  function tick() {
    const apply = (key, lvl) => {
      const el = stage.querySelector(`[data-key="${key}"]`);
      if (!el) return;
      el.querySelector('.av').style.setProperty('--lvl', lvl.toFixed(2));
      if (lvl > 0.035) el.lastVoice = performance.now();
      const sp = performance.now() - el.lastVoice < 240 && !el.classList.contains('muted');
      if (sp !== el.classList.contains('speaking')) { el.classList.toggle('speaking', sp); el.querySelector('.st').textContent = label(key); }
    };
    if (selfMeter && myId) {
      const level = muted ? 0 : selfMeter.level() * (voice ? Number(boost.value)/100 : 1);
      apply('me', Math.min(1,level));
      if (sound.open) {
        peak = muted ? 0 : Math.max(peak*0.93, level);
        const bar = $('signal').firstElementChild;
        bar.style.transform = 'scaleX('+Math.min(1,Math.sqrt(peak))+')';
        bar.style.background = peak >= 1 ? '#ff9f65' : '#4bdfa0';
        const hint = muted ? 'Микрофон выключен.' : peak >= 1 ? 'Громко. Если слышен хрип, уменьшите усиление.' :
          peak < 0.005 ? 'Скажите несколько слов.' : 'Микрофон улавливает звук.';
        if ($('signalText').textContent !== hint) $('signalText').textContent = hint;
      }
    }
    for (const p of peers.values()) if (p.meter) apply(p.id, p.muted ? 0 : p.meter.level());
    if (myId) animation = requestAnimationFrame(tick);
  }
  let animation;

  function toggleMute() {
    if (!localStream || !myId || $('muteBtn').disabled) return;
    if (listening) return refreshMic(false);
    setMuted(!muted);
  }
  function setMuted(value) {
    stopPreview();
    muted = value;
    localStream.getAudioTracks().forEach((t) => { t.enabled = !muted; });
    lastSound = Date.now(); showMicState();
    syncMicButton();
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'mute', muted }));
    updateStates();
  }
  function syncMicButton() {
    $('muteBtn').setAttribute('aria-label', muted ? 'Включить микрофон' : 'Выключить микрофон');
    $('muteBtn').setAttribute('aria-pressed',String(muted));
    $('muteBtn').classList.toggle('on', muted);
    $('muteBtn').querySelector('.rb').innerHTML = icon(muted ? 'micoff' : 'mic');
    $('muteTxt').textContent = listening ? 'Включить' : muted ? 'Выключен' : 'Микрофон';
  }
  $('muteBtn').addEventListener('click', toggleMute);
  document.addEventListener('keydown', (e) => { if (!e.repeat && (e.key === 'm' || e.key === 'ь') && myId && !$('chat').open && !sound.open && e.target.tagName !== 'INPUT') toggleMute(); });

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(location.href);
      $('manual').hidden = true;
      setNote($('roomNote'), 'Ссылка скопирована. Отправьте её собеседнику.');
    } catch {
      const field = $('manual');
      field.hidden = false;
      field.value = location.href;
      field.focus();
      field.select();
      setNote($('roomNote'), 'Скопируйте выделенную ссылку целиком.');
    }
  }
  $('copyBtn').onclick = copyLink;
  $('inviteBtn').onclick = async () => {
    if (navigator.share) {
      try { await navigator.share({ title: 'Линия', url: location.href }); return; }
      catch (err) { if (err.name === 'AbortError') return; }
    }
    await copyLink();
  };

  function stopLocal() { if (localStream) localStream.getTracks().forEach((t) => t.stop()); }
  function endCall(message, isErr) {
    window.linCall=null;
    window.dispatchEvent(new Event('lin-ended'));
    camera?.reset();
    clearTimeout(retryMic);
    hiddenMic = null;
    gaming.checked = false;
    showCode(null);
    clearTimeout(reconnectTimer);
    resetChat();
    started = null;
    $('manual').hidden = true;
    $('muteBtn').setAttribute('aria-pressed','false');
    retries = 0;
    $('listenBtn').disabled = $('goBtn').disabled = false;
    for (const id of [...peers.keys()]) removePeer(id);
    voiceKey = null;
    if (capture) { capture.port.onmessage = null; capture.disconnect(); capture = null; }
    stopLocal();
    if (selfMeter) selfMeter.stop();
    selfMeter = null;
    if (ws) { ws.onclose = null; try { ws.close(); } catch (e) {} ws = null; }
    if (audioCtx) { try { audioCtx.close(); } catch (e) {} audioCtx = null; }
    clearInterval(watchdog);
    if (keepEl) { keepEl.pause(); keepEl.srcObject = null; keepEl.remove(); keepEl = null; }
    output?.stream.getTracks().forEach(t => t.stop());
    stopPreview();
    sound.close();
    micSource = output = micGain = null;
    selectedInput = '';
    boost.value = 100;
    boost.oninput();
    try { navigator.mediaSession?.setMicrophoneActive?.(false); } catch {}
    try { if (navigator.audioSession) navigator.audioSession.type = 'auto'; } catch {}
    if (wl) { wl.release().catch(() => {}); wl = null; }
    try { if (navigator.mediaSession) navigator.mediaSession.playbackState = 'none'; } catch (e) {}
    myId = null; hostId = null; listening = muted = false; localStream = null;
    $('muteBtn').disabled = direct.disabled = filter.disabled = $('repair').disabled = false;
    $('muteBtn').classList.remove('on'); $('muteBtn').querySelector('.rb').innerHTML = icon('mic'); $('muteTxt').textContent = 'Микрофон';
    roomEl.classList.add('hidden'); roomEl.style.display = ''; lobby.classList.remove('hidden');
    setNote(note, message, isErr);
    drawMark();
  }
  window.addEventListener('pageshow', event => {
    if (event.persisted && myId) location.reload();
  });
  if(document.documentElement.dataset.accounts==='on'){
    const script=document.createElement('script');
    script.src='/friends.js?v=1';
    document.head.append(script);
  }
  clearTimeout(window.loadingNotice);
  $('boot').remove();
  $('goBtn').disabled = $('listenBtn').disabled = $('codeBtn').disabled = false;
  function leave() { endCall(''); location.replace('/'); }
  $('leaveBtn').addEventListener('click', leave);
  window.addEventListener('pagehide', () => { camera?.reset(); clearTimeout(reconnectTimer); if (ws) { ws.onclose = null; ws.close(); } });
})();
