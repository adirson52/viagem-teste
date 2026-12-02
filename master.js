import { ApiClient, SessionLease, StaleResponseError, readConfig, devicePresentation, recentPoints, mediaKinds, sessionPhase, sessionDeadline } from './v2-core.js';
import { MediaReceiver } from './v2-media.js';
import { LocationMap } from './v2-map.js';

const $ = id => document.getElementById(id);
const element = (tag, text, className = '') => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; };
const date = timestamp => Number.isFinite(Number(timestamp)) && Number(timestamp) > 0 ? new Date(Number(timestamp)).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : 'Sem contato';
const precision = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? `± ${Math.round(value)} m` : 'Não informada';
const clock = milliseconds => { const seconds = Math.max(0, Math.ceil(milliseconds / 1000)); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`; };
const names = { camera: 'Câmera', microphone: 'Microfone', camera_microphone: 'Câmera e microfone' };
const lease = new SessionLease();
let config = readConfig(), client = null, devices = [], selected = null, points = [], snapshotAt = 0;
let refreshTicket = null, locationRevision = 0, requestTicket = null, sessionPollTicket = null;
let mediaSession = null, acceptedSeenAt = 0, signalCursor = 0, lastControlAt = 0, disconnectedAt = 0, receiver = null, mediaGeneration = 0;
let videoTrack = null, audioTrack = null, revokeTarget = '', loginBusy = false;
const map = new LocationMap($('map'), { onStatus: message => { $('mapNotice').textContent = message; $('mapNotice').hidden = !message || !lease.token; } });

function badge(id, label, tone = 'neutral') { $(id).textContent = label; $(id).className = `badge ${tone}`; }
function notice(message = '', type = '') { $('masterNotice').textContent = message; $('masterNotice').className = `notice ${type}`; $('masterNotice').hidden = !message; }
function showError(error) {
  if (error instanceof StaleResponseError || error.name === 'AbortError') return;
  if (error.status === 401 && lease.token) { logout('Seu acesso expirou. Entre novamente.'); return; }
  notice(error.message || 'Não foi possível concluir a ação. Tente novamente.', 'error');
}
function openSession() { return mediaSession && ['pending', 'accepted'].includes(sessionPhase(mediaSession, Date.now(), acceptedSeenAt || Date.now())); }

function clearMediaElements() {
  for (const id of ['remoteVideo', 'remoteAudio']) { const media = $(id); media.pause(); media.srcObject = null; media.removeAttribute('src'); media.hidden = true; }
  videoTrack = null; audioTrack = null;
  $('mediaPlaceholder').hidden = false;
  $('playAudioButton').hidden = true;
  $('mediaTimer').hidden = true;
}
function closeMedia(message = 'Escolha o que deseja solicitar', detail = 'Pedido válido por 2 minutos. Sessão de até 10 minutos.', label = 'Pronto', tone = 'neutral') {
  mediaGeneration++;
  receiver?.close(); receiver = null;
  clearMediaElements();
  mediaSession = null; acceptedSeenAt = 0; signalCursor = 0; lastControlAt = 0; disconnectedAt = 0;
  sessionPollTicket = null;
  $('mediaStatus').textContent = message;
  $('mediaDetail').textContent = detail;
  $('mediaSymbol').textContent = '↗';
  $('relayNotice').textContent = ''; $('relayNotice').hidden = true;
  badge('mediaBadge', label, tone);
  refreshControls();
}
function stopQuietly() { if (mediaSession) client?.stopQuietly(mediaSession.id); }
function clearDeviceView() {
  selected = null; points = []; snapshotAt = 0; locationRevision++;
  map.clear();
  $('deviceContent').hidden = true;
  $('historyBody').replaceChildren();
  $('historyEmpty').hidden = false;
  $('pointCount').textContent = '0 posições';
  $('lastCoordinates').textContent = '';
  $('lastLocationTime').textContent = 'Nenhuma posição';
  $('deviceDetail').textContent = '';
  $('snapshotTime').textContent = '';
  $('accuracyBadge').textContent = ''; $('accuracyBadge').hidden = true;
  $('mapEmpty').hidden = false; $('mapAttribution').hidden = true;
  $('deviceLastSeen').textContent = '—';
  badge('deviceBadge', 'Aguardando');
  closeMedia();
}
function logout(message = 'Você saiu. Os dados desta aba foram limpos.') {
  stopQuietly();
  lease.clear();
  refreshTicket = null; requestTicket = null; sessionPollTicket = null;
  devices = []; clearDeviceView();
  $('deviceSelect').replaceChildren(element('option', 'Escolha um celular'));
  $('deviceSelect').disabled = true;
  $('loginForm').reset();
  $('dashboard').hidden = true; $('noDevices').hidden = true;
  $('welcome').hidden = false; $('logoutButton').hidden = true;
  $('loginError').textContent = ''; $('loginError').hidden = true;
  $('revokeDialog').close(); $('revokeName').textContent = ''; revokeTarget = '';
  badge('connectionBadge', config.ready ? 'Acesso encerrado' : 'Serviço não ativado', config.ready ? 'neutral' : 'warning');
  notice(message);
  $('password').disabled = !config.ready;
  $('loginButton').disabled = !config.ready;
  refreshControls();
}

function refreshControls() {
  const allowed = Boolean(lease.token && selected && selected.sharing && !selected.revoked && Number(selected.shareUntil) > Date.now());
  const capable = typeof RTCPeerConnection !== 'undefined';
  for (const id of ['requestCamera', 'requestMicrophone', 'requestBoth']) $(id).disabled = !allowed || !capable || Boolean(requestTicket) || Boolean(openSession());
  $('stopButton').disabled = !openSession();
  $('revokeButton').disabled = !lease.token || !selected || Boolean(selected.revoked);
  if (allowed && !capable) {
    $('mediaStatus').textContent = 'Chamadas indisponíveis neste navegador';
    $('mediaDetail').textContent = 'Use um navegador com suporte a WebRTC.';
  }
}
function paintDevice() {
  if (!lease.token || !selected) return;
  const state = devicePresentation(selected);
  badge('deviceBadge', state.label, state.code === 'online' ? 'good' : state.code === 'revoked' ? 'bad' : 'warning');
  $('deviceLastSeen').textContent = `Último contato: ${date(selected.lastSeen)}`;
  $('deviceDetail').textContent = state.detail;
  if (['paused', 'revoked'].includes(state.code) && openSession()) {
    stopQuietly(); closeMedia('Sessão encerrada', state.detail, 'Encerrada');
  }
  refreshControls();
}
function renderLocations({ fit = false } = {}) {
  if (!lease.token || !selected) return;
  const cutoff = Date.now() - Number($('historyRange').value) * 86400_000;
  const visible = points.filter(point => point.capturedAt >= cutoff);
  map.setPoints(visible, { fit });
  $('mapEmpty').hidden = visible.length > 0;
  $('mapAttribution').hidden = !visible.length;
  $('mapEmpty').querySelector('strong').textContent = points.length ? 'Nenhuma posição neste período' : 'Aguardando a primeira posição';
  $('mapEmpty').querySelector('p').textContent = points.length ? 'Escolha um período maior para consultar o histórico.' : 'O mapa aparece quando o celular envia uma localização.';
  for (const id of ['zoomIn', 'zoomOut', 'fitMap']) $(id).disabled = !visible.length;
  const last = points.at(-1);
  $('lastLocationTime').textContent = last ? date(last.capturedAt) : 'Nenhuma posição recebida';
  $('lastCoordinates').textContent = last ? `${last.lat.toFixed(6)}, ${last.lon.toFixed(6)}` : '';
  $('accuracyBadge').textContent = last ? precision(last.accuracy) : '';
  $('accuracyBadge').hidden = !last;
  $('snapshotTime').textContent = snapshotAt ? `Dados consultados em ${date(snapshotAt)}.` : '';
  $('pointCount').textContent = `${visible.length} ${visible.length === 1 ? 'posição' : 'posições'}`;
  $('historyBody').replaceChildren();
  for (const point of visible.slice().reverse().slice(0, 200)) {
    const row = element('tr');
    const action = element('td');
    const button = element('button', 'Ver no mapa ↗', 'table-button');
    button.addEventListener('click', () => { if (lease.token && points.includes(point)) { map.focus(point); $('map').focus({ preventScroll: true }); $('map').scrollIntoView({ block: 'center', behavior: 'smooth' }); } });
    action.append(button);
    row.append(element('td', date(point.capturedAt)), element('td', `${point.lat.toFixed(6)}, ${point.lon.toFixed(6)}`), element('td', precision(point.accuracy)), action);
    $('historyBody').append(row);
  }
  $('historyEmpty').hidden = visible.length > 0;
  $('historyNote').textContent = `${visible.length > 200 ? 'A tabela mostra as 200 posições mais recentes; o mapa inclui todas do período. ' : ''}Histórico de até 30 dias e 1.440 posições. Horários no fuso deste navegador. Os pontos não representam um trajeto contínuo.`;
}
async function loadLocations({ fit = false } = {}) {
  const id = lease.selectedDevice;
  if (!id || !lease.token) return;
  const revision = ++locationRevision;
  const value = await client.call('locations', { deviceId: id, limit: 1440 }, { deviceScoped: true });
  if (revision !== locationRevision || id !== lease.selectedDevice || !lease.token) return;
  if (!value.device || value.device.id !== id) throw new Error('O serviço retornou um aparelho diferente do selecionado.');
  selected = value.device;
  points = recentPoints(value.points);
  snapshotAt = Date.now();
  $('deviceContent').hidden = false;
  paintDevice(); renderLocations({ fit });
}
async function chooseDevice(id) {
  if (!lease.token) return;
  stopQuietly();
  lease.select(id);
  clearDeviceView();
  selected = devices.find(device => device.id === id) || null;
  $('deviceSelect').value = id;
  if (!selected) return;
  $('deviceContent').hidden = false;
  paintDevice();
  await loadLocations({ fit: true });
}
async function refreshDevices() {
  if (!lease.token || refreshTicket) return;
  const ticket = {};
  refreshTicket = ticket;
  $('refreshButton').disabled = true;
  try {
    const value = await client.call('devices');
    if (!Array.isArray(value.devices)) throw new Error('O serviço não retornou a lista de celulares.');
    devices = value.devices;
    $('deviceSelect').replaceChildren();
    for (const device of devices) { const option = element('option', device.name || 'Celular'); option.value = device.id; $('deviceSelect').append(option); }
    $('deviceSelect').disabled = !devices.length;
    $('noDevices').hidden = devices.length > 0;
    if (!devices.length) {
      stopQuietly(); lease.select(''); clearDeviceView();
      const option = element('option', 'Nenhum celular vinculado'); option.value = ''; $('deviceSelect').append(option);
    } else if (!devices.some(device => device.id === lease.selectedDevice)) {
      await chooseDevice(devices[0].id);
    } else {
      $('deviceSelect').value = lease.selectedDevice;
      selected = devices.find(device => device.id === lease.selectedDevice);
      paintDevice();
      await loadLocations();
    }
    if (lease.token) badge('connectionBadge', 'Master conectada', 'good');
  } finally {
    if (refreshTicket === ticket) { refreshTicket = null; $('refreshButton').disabled = false; }
  }
}

function onTrack(track, sessionId) {
  if (!mediaSession || mediaSession.id !== sessionId || !lease.token) { track.stop(); return; }
  const kinds = mediaKinds(mediaSession.kind);
  if (!kinds[track.kind]) { track.stop(); return; }
  if (track.kind === 'video') {
    videoTrack?.stop(); videoTrack = track;
    $('remoteVideo').srcObject = new MediaStream([track]);
    $('remoteVideo').hidden = false; $('mediaPlaceholder').hidden = true;
    $('remoteVideo').play().catch(() => {});
  } else {
    audioTrack?.stop(); audioTrack = track;
    $('remoteAudio').srcObject = new MediaStream([track]); $('remoteAudio').hidden = false;
    $('mediaStatus').textContent = 'Áudio recebido'; $('mediaSymbol').textContent = '◉';
    $('mediaDetail').textContent = 'Você pode ajustar o volume no controle abaixo.';
    $('remoteAudio').play().catch(() => { if (mediaSession?.id === sessionId) $('playAudioButton').hidden = false; });
  }
}
function createReceiver(state) {
  const sessionId = mediaSession.id;
  acceptedSeenAt = Date.now();
  const expectedKind = mediaSession.kind;
  receiver = new MediaReceiver({
    send: payload => {
      if (!lease.token || mediaSession?.id !== sessionId || mediaSession.kind !== expectedKind || sessionPhase(mediaSession, Date.now(), acceptedSeenAt) !== 'accepted') return Promise.resolve();
      return client.call('session_signal', { sessionId, payload }, { deviceScoped: true });
    },
    onTrack: track => onTrack(track, sessionId),
    onState: state => {
      if (mediaSession?.id !== sessionId) return;
      if (state === 'connected') { disconnectedAt = 0; badge('mediaBadge', 'Conectada', 'good'); }
      if (state === 'disconnected') { disconnectedAt ||= Date.now(); badge('mediaBadge', 'Reconectando', 'warning'); }
      if (state === 'failed') { stopQuietly(); closeMedia('Não foi possível conectar', 'A rede pode bloquear a chamada. Você pode tentar novamente.', 'Sem conexão', 'warning'); }
    },
    onError: error => { if (mediaSession?.id === sessionId) { stopQuietly(); closeMedia('Conexão interrompida', 'A sessão foi fechada nesta aba. Faça um novo pedido para tentar novamente.', 'Interrompida', 'warning'); showError(error); } },
  });
  receiver.start(mediaSession, state.iceServers);
  $('mediaStatus').textContent = 'Pedido aceito no celular';
  $('mediaDetail').textContent = 'Preparando a conexão para receber a mídia…';
  badge('mediaBadge', 'Conectando', 'warning');
}
async function requestMedia(kind) {
  if (requestTicket || openSession() || !selected || !lease.token) return;
  const ticket = {};
  requestTicket = ticket;
  closeMedia('Enviando pedido…', `${names[kind]}. Aguarde a confirmação no celular.`, 'Enviando');
  try {
    const value = await client.call('request_session', { deviceId: selected.id, kind }, { deviceScoped: true });
    if (!value.session || value.session.kind !== kind || value.session.deviceId !== lease.selectedDevice) throw new Error('A solicitação retornada pelo serviço está incompleta.');
    mediaSession = value.session;
    acceptedSeenAt = 0; signalCursor = 0; lastControlAt = Date.now();
    $('mediaStatus').textContent = 'Aguardando aceite no celular';
    $('mediaDetail').textContent = `${names[kind]} solicitada. A pessoa pode aceitar ou recusar.`;
    badge('mediaBadge', 'Aguardando', 'warning');
    await pollSession();
  } catch (error) {
    if (!(error instanceof StaleResponseError)) closeMedia('O pedido não foi enviado', 'Tente novamente após verificar a conexão.', 'Não enviado', 'warning');
    showError(error);
  } finally { if (requestTicket === ticket) { requestTicket = null; refreshControls(); } }
}
async function pollSession() {
  if (!mediaSession || !openSession() || sessionPollTicket || !lease.token) return;
  const expected = { id: mediaSession.id, kind: mediaSession.kind, deviceId: mediaSession.deviceId };
  const ticket = {};
  sessionPollTicket = ticket;
  try {
    const value = await client.call('session_state', { sessionId: expected.id, after: signalCursor }, { deviceScoped: true });
    if (!mediaSession || mediaSession.id !== expected.id || sessionPollTicket !== ticket) return;
    if (value.session?.id !== expected.id || value.session.kind !== expected.kind || value.session.deviceId !== expected.deviceId) throw new Error('A resposta da chamada não corresponde à solicitação.');
    mediaSession = value.session;
    lastControlAt = Date.now();
    const phase = sessionPhase(mediaSession, Date.now(), acceptedSeenAt || Date.now());
    if (phase === 'declined') { closeMedia('Pedido recusado no celular', 'Nenhum sensor foi iniciado para este pedido.', 'Recusado'); return; }
    if (phase === 'expired') { closeMedia('O pedido expirou', 'Não houve aceite dentro de 2 minutos. Você pode enviar outro pedido.', 'Expirado'); return; }
    if (phase === 'ended') { closeMedia('Sessão encerrada', 'A transmissão foi encerrada. Uma nova sessão exige outro aceite.', 'Encerrada'); return; }
    if (phase !== 'accepted') return;
    $('relayNotice').hidden = value.relayConfigured === true;
    $('relayNotice').textContent = value.relayConfigured === true ? '' : 'Sem servidor de retransmissão configurado. Algumas redes podem impedir a chamada, inclusive durante a viagem.';
    if (!receiver) createReceiver(value);
    const messages = Array.isArray(value.signals) ? value.signals.slice().sort((a, b) => a.id - b.id) : [];
    for (const signal of messages) {
      if (!mediaSession || mediaSession.id !== expected.id || !receiver) return;
      if (signal.from !== 'device' || !Number.isSafeInteger(signal.id) || signal.id <= signalCursor) continue;
      await receiver.receive(signal.payload);
      if (mediaSession?.id === expected.id) signalCursor = Math.max(signalCursor, signal.id);
    }
    if (mediaSession?.id === expected.id && Number.isSafeInteger(value.cursor)) signalCursor = Math.max(signalCursor, value.cursor);
  } catch (error) {
    if (error instanceof StaleResponseError) return;
    if (error.status === 401) { showError(error); return; }
    if (mediaSession?.id === expected.id) {
      badge('mediaBadge', 'Sem contato', 'warning');
      if ([403, 404, 409, 410].includes(error.status)) { stopQuietly(); closeMedia('Sessão indisponível', 'O compartilhamento pode ter sido pausado ou revogado no celular.', 'Encerrada'); }
      else if (!(error.name === 'ApiError')) { stopQuietly(); closeMedia('Falha na conexão de mídia', 'Faça um novo pedido para tentar novamente.', 'Interrompida', 'warning'); }
    }
    showError(error);
  } finally { if (sessionPollTicket === ticket) { sessionPollTicket = null; refreshControls(); } }
}
async function stopMedia() {
  if (!mediaSession) return;
  const sessionId = mediaSession.id;
  closeMedia('Reprodução encerrada nesta aba', 'Confirmando o encerramento no celular…', 'Encerrando');
  const generation = mediaGeneration;
  const scope = lease.capture(true);
  const current = () => generation === mediaGeneration && lease.current(scope);
  try {
    await client.call('session_stop', { sessionId }, { deviceScoped: true });
    if (!current()) return;
    closeMedia('Sessão encerrada', 'Uma nova sessão exige outro aceite no celular.', 'Encerrada');
  } catch (error) {
    if (!current()) return;
    if (!(error instanceof StaleResponseError)) closeMedia('Reprodução encerrada nesta aba', 'Não foi possível confirmar o encerramento no celular.', 'Sem confirmação', 'warning');
    showError(error);
  }
}
function tick() {
  const expiry = lease.expiryReason();
  if (expiry) { logout(expiry === 'idle' ? 'Acesso encerrado após 10 minutos sem uso. Entre novamente.' : 'Seu acesso expirou. Entre novamente.'); return; }
  if (!lease.token) return;
  paintDevice();
  if (!mediaSession) return;
  const phase = sessionPhase(mediaSession, Date.now(), acceptedSeenAt || Date.now());
  if (['expired', 'ended'].includes(phase)) {
    stopQuietly();
    closeMedia(phase === 'expired' ? 'O pedido expirou' : 'Tempo da sessão encerrado', phase === 'expired' ? 'Não houve aceite dentro de 2 minutos. Você pode enviar outro pedido.' : 'O limite é de 10 minutos. Faça outro pedido para continuar.', phase === 'expired' ? 'Expirado' : 'Encerrada');
    return;
  }
  if (phase === 'accepted' && ((Date.now() - lastControlAt > 30_000) || (disconnectedAt && Date.now() - disconnectedAt > 20_000))) {
    stopQuietly(); closeMedia('Sessão interrompida', 'O contato com o celular ou com o serviço foi perdido. Faça um novo pedido quando a conexão voltar.', 'Sem contato', 'warning'); return;
  }
  $('mediaTimer').textContent = `${phase === 'pending' ? 'Aceite em' : 'Restam'} ${clock(sessionDeadline(mediaSession, acceptedSeenAt || Date.now()) - Date.now())}`;
  $('mediaTimer').hidden = false;
  refreshControls();
}

$('loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!config.ready || !client || loginBusy) return;
  loginBusy = true; $('loginButton').disabled = true;
  $('loginError').textContent = ''; $('loginError').hidden = true; notice();
  const password = $('password').value; $('password').value = '';
  try {
    await client.login(password);
    $('welcome').hidden = true; $('dashboard').hidden = false; $('logoutButton').hidden = false;
    badge('connectionBadge', 'Master conectada', 'good');
    await refreshDevices();
  } catch (error) {
    if (!(error instanceof StaleResponseError)) {
      if (lease.token) showError(error);
      else { $('loginError').textContent = error.message; $('loginError').hidden = false; }
    }
  } finally { loginBusy = false; $('loginButton').disabled = !config.ready; }
});
$('logoutButton').addEventListener('click', () => logout());
$('refreshButton').addEventListener('click', () => { notice(); refreshDevices().catch(showError); });
$('deviceSelect').addEventListener('change', () => { notice(); chooseDevice($('deviceSelect').value).catch(showError); });
$('historyRange').addEventListener('change', () => renderLocations({ fit: true }));
$('zoomIn').addEventListener('click', () => map.changeZoom(1));
$('zoomOut').addEventListener('click', () => map.changeZoom(-1));
$('fitMap').addEventListener('click', () => map.fit());
for (const id of ['requestCamera', 'requestMicrophone', 'requestBoth']) $(id).addEventListener('click', () => { notice(); requestMedia($(id).dataset.kind); });
$('stopButton').addEventListener('click', stopMedia);
$('playAudioButton').addEventListener('click', () => $('remoteAudio').play().then(() => { $('playAudioButton').hidden = true; }).catch(() => notice('Use o controle de áudio para iniciar a reprodução.', 'warning')));
$('revokeButton').addEventListener('click', () => { if (!selected) return; revokeTarget = selected.id; $('revokeName').textContent = selected.name; $('revokeDialog').showModal(); });
$('confirmRevoke').addEventListener('click', async event => {
  event.preventDefault();
  const deviceId = revokeTarget;
  $('revokeDialog').close(); $('revokeName').textContent = ''; revokeTarget = '';
  if (!deviceId || !lease.token) return;
  stopQuietly(); closeMedia('Reprodução encerrada', 'Revogando o vínculo do celular…', 'Encerrada');
  try {
    await client.call('revoke', { deviceId }, { deviceScoped: true });
    if (selected?.id === deviceId) { selected.revoked = true; selected.sharing = false; paintDevice(); }
    notice('Vínculo revogado. O histórico recebido foi preservado.');
    await refreshDevices();
  } catch (error) { showError(error); }
});
for (const type of ['pointerdown', 'keydown', 'touchstart', 'scroll']) window.addEventListener(type, () => lease.touch(), { passive: true });
function networkState() { $('networkNotice').hidden = navigator.onLine; if (lease.token && !navigator.onLine) badge('connectionBadge', 'Navegador sem internet', 'warning'); }
window.addEventListener('online', () => { networkState(); if (lease.token) refreshDevices().catch(showError); });
window.addEventListener('offline', networkState);
window.addEventListener('pagehide', () => logout('Acesso encerrado. Entre novamente.'));
document.addEventListener('visibilitychange', () => { if (!document.hidden) { tick(); if (lease.token) refreshDevices().catch(showError); } });
setInterval(tick, 1000);
setInterval(() => { if (lease.token && !document.hidden && navigator.onLine) refreshDevices().catch(error => { if (!(error instanceof StaleResponseError)) badge('connectionBadge', 'Sem contato com o serviço', 'warning'); showError(error); }); }, 20_000);
setInterval(() => { if (lease.token && mediaSession) pollSession(); }, 1500);
networkState(); refreshControls();

try {
  const response = await fetch('config.json', { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error('Configuração indisponível.');
  config = readConfig(await response.json(), location.href);
} catch { config = { ...readConfig(), message: 'Não foi possível consultar a disponibilidade do serviço. Verifique a internet e recarregue a página.' }; }
$('configMessage').textContent = config.message;
$('password').disabled = !config.ready;
$('loginButton').disabled = !config.ready;
badge('connectionBadge', config.ready ? 'Acesso protegido' : 'Serviço não ativado', config.ready ? 'neutral' : 'warning');
if (config.ready) client = new ApiClient(config.apiUrl, lease);
