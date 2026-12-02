export function validateReport(report) {
  if (!report || report.schema !== 'viagem-diagnostics-v1' || !Array.isArray(report.sessions) || report.sessions.length > 20 || !report.sessions.length) throw new Error('Este arquivo não é um relatório do Viagem Teste.');
  for (const session of report.sessions) {
    if (!session || !Array.isArray(session.events) || !session.events.length || session.events.length > 10000 || session.events.some(e => !e || typeof e !== 'object' || Array.isArray(e) || typeof e.kind !== 'string')) throw new Error('A sessão está incompleta ou tem formato inválido.');
    if (session.events[0].kind !== 'start') throw new Error('A sessão não contém um início válido.');
  }
  return report;
}
export function summarize(session, active = false) {
  const events = session.events;
  const start = events.find(e => e.kind === 'start') || {};
  const samples = events.filter(e => e.kind === 'sample');
  const last = samples.at(-1) || {};
  const stop = events.findLast(e => e.kind === 'stop');
  let lockedSeconds = 0, lockedCameraFrames = 0, lockedAudioSamples = 0, signalWhileLocked = false, gaps = 0;
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1], sample = samples[i];
    const delta = sample.elapsed_ms - prev.elapsed_ms;
    if (delta > 15000) gaps++;
    if (prev.locked && sample.locked && !prev.interactive && !sample.interactive && delta > 0 && delta <= 15000) {
      lockedSeconds += delta / 1000;
      lockedCameraFrames += Math.max(0, (sample.camera_frames || 0) - (prev.camera_frames || 0));
      const audioDelta = Math.max(0, (sample.microphone_samples || 0) - (prev.microphone_samples || 0));
      lockedAudioSamples += audioDelta;
      if (audioDelta > 0 && !sample.microphone_silenced && sample.microphone_dbfs > -90) signalWhileLocked = true;
    }
  }
  const positions = events.filter(e => e.kind === 'location');
  const coordinates = positions.filter(e => Number.isFinite(e.latitude) && Number.isFinite(e.longitude) && e.latitude >= -90 && e.latitude <= 90 && e.longitude >= -180 && e.longitude <= 180);
  return {start, last, stop, samples, events, coordinates, locationCount: positions.length,
    lockedLocations: positions.filter(e => e.locked && !e.interactive && e.fix_age_ms <= 60000).length,
    cameraFrames: stop?.camera_frames ?? last.camera_frames ?? 0,
    microphoneSamples: stop?.microphone_samples ?? last.microphone_samples ?? 0,
    durationMs: Math.max(0, ...events.map(e => Number(e.elapsed_ms) || 0)),
    lockedSeconds, lockedCameraFrames, lockedAudioSamples, signalWhileLocked, gaps,
    state: stop ? (stop.reason === 'start_failed' ? 'Início recusado' : 'Encerrado') : active ? 'Em andamento no momento da exportação' : 'Sem encerramento registrado',
    errors: events.filter(e => e.kind === 'error' || e.kind.endsWith('_error'))};
}
export function duration(ms) { const total = Math.floor(ms / 1000); return total >= 60 ? `${Math.floor(total / 60)} min ${total % 60} s` : `${total} s`; }
