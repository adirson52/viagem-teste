export const IDLE_MS = 10 * 60_000;
export const REQUEST_MS = 2 * 60_000;
export const MEDIA_MS = 10 * 60_000;
const DAY_MS = 86400_000;

export class StaleResponseError extends Error {
  constructor() { super('Esta resposta pertence a uma sessão encerrada.'); this.name = 'StaleResponseError'; }
}
export class ApiError extends Error {
  constructor(message, status = 0) { super(message); this.name = 'ApiError'; this.status = status; }
}

export function readConfig(value = {}, pageUrl = '') {
  const config = { ready: false, apiUrl: '', release: '0.2', apkUrl: 'downloads/viagem-teste-0.2.apk',
    message: 'O serviço online ainda não foi ativado. O endereço HTTPS da master está pendente.' };
  if (value.apiVersion !== 2 || value.ready !== true || !value.apiUrl) return config;
  try {
    const url = new URL(value.apiUrl);
    const page = pageUrl ? new URL(pageUrl) : null;
    const localPreview = value.development === true && page?.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(page.hostname) && url.origin === page.origin;
    if ((!localPreview && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) return config;
    config.ready = true;
    config.apiUrl = url.href;
    config.message = 'Entre com sua senha para acompanhar os celulares.';
  } catch { /* An incomplete public configuration must never activate the master. */ }
  return config;
}

export function mediaKinds(kind) {
  if (!['camera', 'microphone', 'camera_microphone'].includes(kind)) throw new Error('Pedido de sensor inválido.');
  return { video: kind !== 'microphone', audio: kind !== 'camera' };
}

export function sessionDeadline(session, acceptedSeenAt = Date.now()) {
  if (!session) return 0;
  if (session.status === 'pending') return Math.min(Number(session.expiresAt) || 0, (Number(session.createdAt) || 0) + REQUEST_MS);
  if (session.status === 'accepted') return Math.min(Number(session.endsAt) || 0, acceptedSeenAt + MEDIA_MS);
  return 0;
}

export function sessionPhase(session, now = Date.now(), acceptedSeenAt = now) {
  if (!session) return 'none';
  if (session.status === 'pending') return now < sessionDeadline(session) ? 'pending' : 'expired';
  if (session.status === 'accepted') return now < sessionDeadline(session, acceptedSeenAt) ? 'accepted' : 'ended';
  return ['declined', 'ended', 'expired'].includes(session.status) ? session.status : 'ended';
}

export function recentPoints(points, now = Date.now()) {
  if (!Array.isArray(points)) return [];
  return points.filter(p => p && typeof p.lat === 'number' && Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 &&
    typeof p.lon === 'number' && Number.isFinite(p.lon) && Math.abs(p.lon) <= 180 &&
    typeof p.capturedAt === 'number' && Number.isFinite(p.capturedAt) &&
    p.capturedAt >= now - 30 * DAY_MS && p.capturedAt <= now + 60_000)
    .sort((a, b) => a.capturedAt - b.capturedAt).slice(-1440);
}

export function devicePresentation(device, now = Date.now()) {
  if (!device) return { code: 'empty', label: 'Nenhum celular selecionado', detail: 'Escolha um aparelho para ver o acompanhamento.' };
  if (device.revoked) return { code: 'revoked', label: 'Acesso revogado', detail: 'Este aparelho não pode enviar novos dados. O histórico autorizado permanece disponível.' };
  if (!device.sharing || Number(device.shareUntil) <= now) return { code: 'paused', label: 'Compartilhamento pausado', detail: 'A pessoa precisa retomar o compartilhamento no aplicativo.' };
  if (device.status?.locationEnabled === false) return { code: 'gps_off', label: 'Localização desligada', detail: 'O último estado recebido informa que a localização do Android está desligada.' };
  if (!device.lastSeen || now - Number(device.lastSeen) > 45 * 60_000) return { code: 'offline', label: 'Sem contato recente', detail: 'O celular pode estar sem internet, sem bateria ou com o aplicativo interrompido.' };
  return { code: 'online', label: 'Compartilhando', detail: 'Localizações previstas a cada 30 minutos. Android, rede e bateria podem atrasar os envios.' };
}

export class SessionLease {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.token = '';
    this.expiresAt = 0;
    this.lastActivity = 0;
    this.generation = 0;
    this.deviceGeneration = 0;
    this.selectedDevice = '';
    this.controllers = new Map();
  }
  start(token, expiresAt) {
    if (typeof token !== 'string' || !token || !Number.isFinite(expiresAt) || expiresAt <= this.now()) throw new ApiError('O servidor não retornou uma sessão válida.');
    this.clear();
    this.token = token;
    this.expiresAt = expiresAt;
    this.lastActivity = this.now();
  }
  touch() { if (this.token && !this.expiryReason()) this.lastActivity = this.now(); }
  expiryReason() {
    if (!this.token) return '';
    if (this.now() >= this.expiresAt) return 'expired';
    if (this.now() - this.lastActivity >= IDLE_MS) return 'idle';
    return '';
  }
  capture(deviceScoped = false) {
    return { generation: this.generation, deviceGeneration: this.deviceGeneration, deviceScoped, token: this.token };
  }
  current(snapshot, allowAnonymous = false) {
    return snapshot.generation === this.generation && snapshot.token === this.token &&
      (!snapshot.deviceScoped || snapshot.deviceGeneration === this.deviceGeneration) &&
      (allowAnonymous || (Boolean(this.token) && !this.expiryReason()));
  }
  track(controller, deviceScoped = false) { this.controllers.set(controller, deviceScoped); }
  release(controller) { this.controllers.delete(controller); }
  select(deviceId) {
    if (this.selectedDevice === deviceId) return;
    this.selectedDevice = deviceId;
    this.deviceGeneration++;
    for (const [controller, deviceScoped] of this.controllers) if (deviceScoped) controller.abort();
  }
  clear() {
    this.generation++;
    this.deviceGeneration++;
    for (const controller of this.controllers.keys()) controller.abort();
    this.controllers.clear();
    this.token = '';
    this.expiresAt = 0;
    this.lastActivity = 0;
    this.selectedDevice = '';
  }
}

export class ApiClient {
  constructor(endpoint, lease, fetcher = globalThis.fetch.bind(globalThis)) {
    this.endpoint = endpoint;
    this.lease = lease;
    this.fetcher = fetcher;
  }
  async login(password) {
    const value = await this.call('login', { password }, { anonymous: true });
    this.lease.start(value.token, value.expiresAt);
    return value;
  }
  async call(action, data = {}, { deviceScoped = false, anonymous = false } = {}) {
    const snapshot = this.lease.capture(deviceScoped);
    if (!this.lease.current(snapshot, anonymous)) throw new StaleResponseError();
    const controller = new AbortController();
    this.lease.track(controller, deviceScoped);
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await this.fetcher(this.endpoint, {
        method: 'POST', credentials: 'omit', cache: 'no-store', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', ...(snapshot.token && !anonymous ? { Authorization: `Bearer ${snapshot.token}` } : {}) },
        body: JSON.stringify({ ...data, action }),
      });
      let value;
      try { value = await response.json(); } catch { throw new ApiError('O serviço respondeu em um formato inesperado.', response.status); }
      if (!this.lease.current(snapshot, anonymous)) throw new StaleResponseError();
      if (!response.ok) throw new ApiError(typeof value?.error === 'string' ? value.error : 'Não foi possível concluir o pedido.', response.status);
      if (!value || typeof value !== 'object') throw new ApiError('A resposta do serviço está incompleta.');
      return value;
    } catch (error) {
      if (!this.lease.current(snapshot, anonymous)) throw new StaleResponseError();
      if (error.name === 'AbortError') throw new ApiError('O servidor demorou a responder. Tente novamente.');
      if (error instanceof TypeError) throw new ApiError('Sem conexão com o serviço. Confira a internet e tente novamente.');
      throw error;
    } finally {
      clearTimeout(timer);
      this.lease.release(controller);
    }
  }
  stopQuietly(sessionId) {
    const token = this.lease.token;
    if (!token || !sessionId) return;
    // This last, bounded request is intentionally detached. Its response never updates UI.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    this.fetcher(this.endpoint, { method: 'POST', credentials: 'omit', cache: 'no-store', keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: 'session_stop', sessionId }), signal: controller.signal,
    }).catch(() => {}).finally(() => clearTimeout(timeout));
  }
}
