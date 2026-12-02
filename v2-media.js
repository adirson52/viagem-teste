import { mediaKinds, sessionPhase, sessionDeadline } from './v2-core.js';

// The master is a receiver. This module never asks for browser sensor permissions.
export class MediaReceiver {
  constructor({ createPeer = config => new RTCPeerConnection(config), send, onTrack = () => {}, onState = () => {}, onError = () => {}, now = Date.now }) {
    this.createPeer = createPeer;
    this.send = send;
    this.onTrack = onTrack;
    this.onState = onState;
    this.onError = onError;
    this.now = now;
    this.peer = null;
    this.generation = 0;
    this.tracks = new Set();
    this.earlyIce = [];
    this.chain = Promise.resolve();
  }
  start(session, iceServers) {
    if (sessionPhase(session, this.now()) !== 'accepted') throw new Error('A sessão precisa ser aceita no celular.');
    if (!Array.isArray(iceServers)) throw new Error('O serviço não enviou a configuração de conexão.');
    this.close();
    this.session = session;
    this.kinds = mediaKinds(session.kind);
    this.deadline = sessionDeadline(session, this.now());
    const generation = this.generation;
    const peer = this.createPeer({ iceServers });
    this.peer = peer;
    peer.onicecandidate = event => {
      if (!this.active(generation) || !event.candidate) return;
      const { candidate, sdpMid, sdpMLineIndex } = event.candidate;
      Promise.resolve(this.send({ type: 'ice', candidate, sdpMid, sdpMLineIndex })).catch(error => {
        if (this.active(generation)) this.onError(error);
      });
    };
    peer.ontrack = event => {
      if (!this.active(generation) || !this.kinds[event.track.kind]) { event.track.stop(); return; }
      this.tracks.add(event.track);
      this.onTrack(event.track);
    };
    peer.onconnectionstatechange = () => { if (this.active(generation)) this.onState(peer.connectionState); };
  }
  active(generation = this.generation) { return Boolean(this.peer) && generation === this.generation && this.now() < this.deadline; }
  receive(payload) {
    const generation = this.generation;
    const work = this.chain.then(() => this.consume(payload, generation));
    this.chain = work.catch(() => {});
    return work;
  }
  async consume(payload, generation) {
    if (!this.active(generation)) return;
    const peer = this.peer;
    if (payload?.type === 'ice') {
      if (typeof payload.candidate !== 'string' || payload.candidate.length > 4096) throw new Error('Candidato de conexão inválido.');
      const candidate = { candidate: payload.candidate, sdpMid: payload.sdpMid ?? null, sdpMLineIndex: payload.sdpMLineIndex ?? null };
      if (!peer.remoteDescription) {
        if (this.earlyIce.length >= 256) throw new Error('Muitos candidatos de conexão recebidos.');
        this.earlyIce.push(candidate);
      } else await peer.addIceCandidate(candidate);
      return;
    }
    if (payload?.type !== 'offer' || typeof payload.sdp !== 'string' || payload.sdp.length > 65536) throw new Error('A oferta de mídia recebida é inválida.');
    await peer.setRemoteDescription({ type: 'offer', sdp: payload.sdp });
    if (!this.active(generation)) return;
    for (const transceiver of peer.getTransceivers()) {
      transceiver.direction = this.kinds[transceiver.receiver.track.kind] ? 'recvonly' : 'inactive';
    }
    const queued = this.earlyIce.splice(0);
    for (const candidate of queued) {
      if (!this.active(generation)) return;
      await peer.addIceCandidate(candidate);
    }
    const answer = await peer.createAnswer();
    if (!this.active(generation)) return;
    await peer.setLocalDescription(answer);
    if (!this.active(generation)) return;
    await this.send({ type: 'answer', sdp: peer.localDescription.sdp });
  }
  close() {
    this.generation++;
    if (this.peer) {
      this.peer.onicecandidate = null;
      this.peer.ontrack = null;
      this.peer.onconnectionstatechange = null;
      this.peer.close();
    }
    for (const track of this.tracks) track.stop();
    this.tracks.clear();
    this.peer = null;
    this.session = null;
    this.deadline = 0;
    this.earlyIce = [];
    this.chain = Promise.resolve();
  }
}
