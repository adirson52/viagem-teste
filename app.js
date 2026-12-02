import { validateReport, summarize, duration } from './report.js';
const $ = id => document.getElementById(id);
const formatNumber = value => new Intl.NumberFormat('pt-BR').format(value);
const date = value => value != null && Number.isFinite(Number(value)) ? new Date(Number(value)).toLocaleString('pt-BR') : 'Sem envio';
let report = null, token = '', endpoint = '', currentDevice = null, timer = null, demo = false;
function toast(message) { $('toast').textContent = message; $('toast').hidden = false; clearTimeout(timer); timer = setTimeout(() => $('toast').hidden = true, 5500); }
function element(tag, text, className = '') { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (className) e.className = className; return e; }
function download(value, filename) { const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], {type:'application/json'})); const a = element('a'); a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
function checkedUrl(raw) { const url = new URL(raw); if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1','localhost'].includes(url.hostname))) throw new Error('Use HTTPS para conectar sua master.'); if (url.username || url.password || url.search || url.hash) throw new Error('Use o endereço da API sem senha ou parâmetros.'); return url.href.replace(/\/$/, ''); }
async function api(action, data = {}, authorization = token) {
  if (!endpoint) throw new Error('Informe o endereço do servidor da master.');
  const response = await fetch(endpoint, {method:'POST', headers:{'Content-Type':'application/json', ...(authorization ? {Authorization:`Bearer ${authorization}`} : {})}, body:JSON.stringify({action,...data}), cache:'no-store', credentials:'omit', signal:AbortSignal.timeout(25000)});
  let result; try { result = await response.json(); } catch { throw new Error('O endereço não respondeu como uma API da master.'); }
  if (!response.ok) throw new Error(result.error || 'Não foi possível concluir o pedido.');
  return result;
}
function showReport(value, isDemo = false) {
  report = validateReport(value); demo = isDemo;
  $('emptyState').hidden = true; $('reportContent').hidden = false;
  $('reportTitle').textContent = `${isDemo ? 'Exemplo · ' : ''}${String(report.name || 'Celular')}`;
  $('sessionSelect').replaceChildren();
  report.sessions.forEach((session, index) => { const start = session.events[0]; const option = element('option', date(start.at)); option.value = String(index); $('sessionSelect').append(option); });
  renderSession(0);
}
function renderSession(index) {
  const s = summarize(report.sessions[index], index === 0 && report.active_at_export);
  $('reportMeta').textContent = `${demo ? 'Dados demonstrativos · ' : ''}${s.start.model || 'Modelo não informado'} · Android ${s.start.android || '—'} · ${s.state}`;
  $('locationCount').textContent = formatNumber(s.locationCount);
  $('locationDetail').textContent = s.start.location_requested ? `${s.lockedLocations} posições recentes com a tela bloqueada` : 'Sensor não selecionado';
  $('cameraCount').textContent = formatNumber(s.cameraFrames);
  $('cameraDetail').textContent = s.start.camera_requested ? 'Quadros recebidos, sem gravação' : 'Sensor não selecionado';
  $('micCount').textContent = formatNumber(Math.round(s.microphoneSamples / 16000)) + ' s';
  $('micDetail').textContent = s.start.microphone_requested ? 'Amostras recebidas a 16 kHz' : 'Sensor não selecionado';
  $('duration').textContent = duration(s.durationMs); $('durationDetail').textContent = s.state;
  $('lockBadge').textContent = `${Math.round(s.lockedSeconds)} s observados`;
  $('lockResults').replaceChildren();
  const results = [
    ['Localização', s.start.location_requested ? (s.lockedLocations ? `${s.lockedLocations} pontos recebidos` : 'Sem posição recente confirmada') : 'Não selecionada', s.lockedLocations > 0],
    ['Câmera', s.start.camera_requested ? (s.lockedCameraFrames ? `${formatNumber(s.lockedCameraFrames)} quadros confirmados` : 'Sem quadros confirmados') : 'Não selecionada', s.lockedCameraFrames > 0],
    ['Microfone', s.start.microphone_requested ? (s.signalWhileLocked ? 'Amostras com sinal recebido' : s.lockedAudioSamples ? 'Amostras recebidas; sinal silencioso' : 'Sem amostras confirmadas') : 'Não selecionado', s.signalWhileLocked],
    ['Interrupções', s.errors.length ? `${s.errors.length} erros registrados` : s.gaps ? `${s.gaps} intervalos sem amostras` : 'Nenhum erro registrado', false],
  ];
  results.forEach(([label, value, positive]) => { const row = element('div', undefined, 'result-row'); row.append(element('span', label), element('strong', value, positive ? 'positive' : 'neutral')); $('lockResults').append(row); });
  renderRoute(s.coordinates);
  $('events').replaceChildren();
  const visible = s.events.filter((event, i) => event.kind !== 'sample' || i % 3 === 0).slice(-100);
  const labels = {start:'Início autorizado',foreground_started:'Serviço iniciado',sample:'Amostra de diagnóstico',location:'Posição recebida',stop:'Encerramento',device_state:'Estado do aparelho',camera_config:'Câmera preparada',error:'Erro',provider_disabled:'Localização desligada',provider_enabled:'Localização ligada',camera_error:'Erro de câmera',camera_disconnected:'Câmera desconectada',microphone_error:'Erro de microfone',location_unavailable:'Localização indisponível'};
  visible.forEach(event => {
    const row = element('tr'); let detail = '';
    if (event.kind === 'sample') detail = `${event.locked ? 'Bloqueado' : 'Desbloqueado'} · ${event.camera_frames || 0} quadros · ${event.microphone_dbfs ?? '—'} dBFS · bateria ${event.battery_pct ?? '—'}%`;
    else if (event.kind === 'location') detail = `${event.provider || 'Provedor não informado'} · precisão ${Number(event.accuracy_m ?? 0).toFixed(0)} m · ${event.locked ? 'tela bloqueada' : 'tela desbloqueada'}`;
    else if (event.kind === 'device_state') detail = `${event.interactive ? 'Tela ligada' : 'Tela apagada'} · ${event.location_enabled ? 'localização ligada' : 'localização desligada'}`;
    else detail = String(event.message || event.reason || event.stage || (event.kind === 'start' ? event.model || '' : event.kind === 'camera_config' ? `${event.width} × ${event.height} pixels` : ''));
    row.append(element('td', duration(Number(event.elapsed_ms) || 0)), element('td', labels[event.kind] || event.kind), element('td', detail)); $('events').append(row);
  });
}
function renderRoute(points) {
  $('route').replaceChildren(); $('mapLink').hidden = true;
  $('routeBadge').textContent = `${points.length} pontos`;
  if (!points.length) { $('routeInfo').textContent = 'Nenhuma coordenada neste relatório. No APK, você pode escolher incluir posições na exportação ou no envio à master.'; return; }
  const xs = points.map(p=>p.longitude), ys = points.map(p=>p.latitude);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const rangeX = maxX-minX || .001, rangeY = maxY-minY || .001;
  const coordinate = p => [maxX===minX?250:30+(p.longitude-minX)/rangeX*440,maxY===minY?90:150-(p.latitude-minY)/rangeY*120];
  const line = document.createElementNS('http://www.w3.org/2000/svg','polyline'); line.setAttribute('points', points.map(p=>coordinate(p).join(',')).join(' ')); line.setAttribute('fill','none'); line.setAttribute('stroke','#0d8b97'); line.setAttribute('stroke-width','3'); line.setAttribute('stroke-linecap','round'); line.setAttribute('stroke-linejoin','round'); $('route').append(line);
  for (const point of [points[0],points.at(-1)]) { const c = document.createElementNS('http://www.w3.org/2000/svg','circle'); const xy=coordinate(point); c.setAttribute('cx',xy[0]); c.setAttribute('cy',xy[1]); c.setAttribute('r','5'); c.setAttribute('fill','#edb14d'); c.setAttribute('stroke','white'); c.setAttribute('stroke-width','2'); $('route').append(c); }
  const last = points.at(-1); $('routeInfo').textContent = `Último ponto: ${last.latitude.toFixed(6)}, ${last.longitude.toFixed(6)}. Traçado esquemático, sem escala cartográfica.`;
  $('mapLink').href = `https://www.openstreetmap.org/?mlat=${last.latitude}&mlon=${last.longitude}#map=16/${last.latitude}/${last.longitude}`; $('mapLink').hidden = false;
}
async function devices() {
  if (!token) return;
  const result = await api('devices'); $('deviceList').replaceChildren();
  $('deviceMessage').textContent = result.devices.length ? `${result.devices.length} celulares cadastrados. Os relatórios chegam durante sessões iniciadas no aparelho.` : 'Crie o primeiro vínculo. O celular aparecerá depois de usar o código no aplicativo.';
  for (const device of result.devices) {
    const box = element('article', undefined, 'device'); const about = element('div'); about.append(element('h3',device.name),element('p',`${device.revoked?'Acesso revogado':`Último envio: ${date(device.last_seen)}`} · ${device.sessions} testes`));
    const actions = element('div',undefined,'inline-actions'); const read = element('button','Ver último teste','button secondary small');
    read.disabled = !device.sessions; read.onclick = () => openDevice(device.id).catch(e=>toast(e.message));
    const history = element('button','Histórico','button secondary small'); history.disabled = !device.sessions;
    history.onclick = async()=>{try{ const result=await api('history',{device_id:device.id}); const menu=element('select'); menu.setAttribute('aria-label',`Histórico de ${device.name}`); menu.append(element('option','Escolher teste')); for(const item of result.reports){const o=element('option',date(item.received_at));o.value=item.session_id;menu.append(o);} menu.onchange=()=>{if(menu.selectedIndex>0)openDevice(device.id,menu.value).catch(e=>toast(e.message));}; actions.append(menu); history.disabled=true;}catch(e){toast(e.message);}};
    const revoke = element('button','Revogar','button secondary small'); revoke.disabled=!!device.revoked; revoke.onclick=async()=>{if(!confirm(`Revogar o acesso de ${device.name}? O histórico será preservado.`))return;try{await api('revoke',{device_id:device.id});await devices();}catch(e){toast(e.message);}};
    actions.append(read,history,revoke);box.append(about,actions);$('deviceList').append(box);
  }
}
async function openDevice(id, sessionId=null) { const result=await api('read',{device_id:id,...(sessionId?{session_id:sessionId}:{})});currentDevice=sessionId?null:id;showReport(result.report);$('relatorios').scrollIntoView({behavior:'smooth'}); }
$('sessionSelect').onchange=()=>renderSession(Number($('sessionSelect').value));
$('importTop').onclick=()=>$('reportFile').click();
$('reportFile').onchange=async()=>{const file=$('reportFile').files[0];if(!file)return;try{if(file.size>5000000)throw new Error('Escolha um relatório com até 5 MB.');currentDevice=null;showReport(JSON.parse(await file.text()));$('relatorios').scrollIntoView({behavior:'smooth'});}catch(e){toast(e.message);}finally{$('reportFile').value='';}};
$('example').onclick=async()=>{try{currentDevice=null;showReport(await(await fetch('example.json')).json(),true);}catch(e){toast(e.message);}};
$('downloadReport').onclick=()=>{if(report)download(report,'viagem-relatorio.json');};
$('loginToggle').onclick=()=>{$('loginPanel').hidden=!$('loginPanel').hidden;if(!$('loginPanel').hidden)$('apiUrl').focus();};
$('loginForm').onsubmit=async event=>{event.preventDefault();const submit=event.submitter;submit.disabled=true;try{endpoint=checkedUrl($('apiUrl').value.trim());const result=await api('login',{password:$('password').value},'');token=result.token;$('password').value='';localStorage.setItem('viagem_api_url',endpoint);$('loginPanel').hidden=true;$('loginToggle').hidden=true;$('logout').hidden=false;$('inviteForm').hidden=false;$('refreshDevices').disabled=false;$('modeLabel').textContent='Master conectada';$('notice').textContent='Conexão ativa. Cada celular usa uma chave própria e só envia durante uma sessão autorizada ou ao tocar em sincronizar.';await devices();}catch(e){toast(e.message);}finally{submit.disabled=false;}};
$('inviteForm').onsubmit=async event=>{event.preventDefault();const submit=event.submitter;submit.disabled=true;try{const result=await api('invite',{name:$('deviceName').value});$('inviteResult').hidden=false;$('inviteName').textContent=result.name;$('inviteCode').textContent=result.code;$('openApp').href=`viagemteste://vincular?api=${encodeURIComponent(endpoint)}&code=${encodeURIComponent(result.code)}&name=${encodeURIComponent(result.name)}`;}catch(e){toast(e.message);}finally{submit.disabled=false;}};
$('refreshDevices').onclick=()=>devices().catch(e=>toast(e.message));
$('logout').onclick=()=>{token='';currentDevice=null;report=null;$('deviceList').replaceChildren();$('inviteResult').hidden=true;$('inviteCode').textContent='';$('openApp').removeAttribute('href');$('inviteForm').hidden=true;$('refreshDevices').disabled=true;$('logout').hidden=true;$('loginToggle').hidden=false;$('modeLabel').textContent='Desconectado';$('deviceMessage').textContent='Entre na master para acompanhar os celulares.';$('reportContent').hidden=true;$('emptyState').hidden=false;$('reportTitle').textContent='Nenhum relatório aberto';$('notice').textContent='Sessão encerrada nesta aba.';};
setInterval(async () => {
  if (!token || document.hidden) return;
  try {
    await devices();
    if (currentDevice) {
      const value = await api('read', {device_id: currentDevice});
      showReport(value.report);
    }
  } catch { /* Keep the last report during a temporary connection failure. */ }
}, 20000);
try { const config=await(await fetch('config.json',{cache:'no-store'})).json(); const saved=localStorage.getItem('viagem_api_url'); $('apiUrl').value=config.apiUrl||saved||''; if(config.published)$('modeLabel').textContent='Aplicativo de teste'; }catch{}
