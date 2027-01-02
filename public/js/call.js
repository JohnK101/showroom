// Camera and microphone as a peer-to-peer mesh (one connection per other person).
// For each pair only one side (the "leader") ever makes offers, so offers cannot collide.
// Every connection carries one audio and one video slot from the start; turning a
// device on or off only swaps the track in its slot and needs no renegotiation.

export function createCall({ signal, onRemoteStream, onPeerState, onLocalChange, onError }) {
  let myId = null;
  let iceServers = [];
  const peers = new Map(); // id -> peer record
  const attempts = new Map();
  let roster = [];
  const local = { audio: null, video: null }; // live tracks
  const busy = { audio: false, video: false };
  const stream = new MediaStream();
  let micOn = false;
  let camOn = false;

  const report = () => onLocalChange({ mic: micOn, cam: camOn, stream, busy: { ...busy } });

  function drop(id) {
    const peer = peers.get(id);
    if (!peer) return;
    peers.delete(id);
    clearTimeout(peer.retry);
    clearTimeout(peer.watchdog);
    peer.pc.ontrack = peer.pc.onicecandidate = peer.pc.onnegotiationneeded = peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    onRemoteStream(id, null);
    onPeerState(id, null);
  }

  const leads = id => myId > id;

  function open(id, generation) {
    const pc = new RTCPeerConnection({ iceServers });
    const peer = { pc, generation, remote: new MediaStream(), retry: null, watchdog: null, queue: Promise.resolve() };
    peers.set(id, peer);
    const current = () => peers.get(id) === peer;

    pc.ontrack = ({ track }) => {
      peer.remote.getTracks().filter(t => t.kind === track.kind && t !== track).forEach(t => peer.remote.removeTrack(t));
      if (!peer.remote.getTracks().includes(track)) peer.remote.addTrack(track);
      onRemoteStream(id, peer.remote);
    };
    pc.onicecandidate = ({ candidate }) => { if (candidate) signal(id, { generation, candidate }); };
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      onPeerState(id, state);
      clearTimeout(peer.retry);
      if (state === 'connected') { clearTimeout(peer.watchdog); attempts.delete(id); }
      if (!leads(id)) return;
      if (state === 'failed') pc.restartIce();
      else if (state === 'disconnected') peer.retry = setTimeout(() => { if (current() && pc.connectionState === 'disconnected') pc.restartIce(); }, 4000);
    };
    return peer;
  }

  // Leader side: create the connection, both slots, and offer.
  function lead(id) {
    if (peers.has(id)) return;
    const peer = open(id, Math.random().toString(36).slice(2, 10));
    const { pc } = peer;
    for (const kind of ['audio', 'video']) {
      const transceiver = pc.addTransceiver(kind, { direction: 'sendrecv' });
      if (local[kind]) transceiver.sender.replaceTrack(local[kind]).catch(() => {});
    }
    pc.onnegotiationneeded = async () => {
      try {
        await pc.setLocalDescription();
        signal(id, { generation: peer.generation, description: pc.localDescription });
      } catch (error) {
        if (peers.get(id) === peer) onError('Could not set up the call. Turn your camera or mic off and on to retry.');
      }
    };
    // A link that never connects is thrown away and rebuilt, a few times at most.
    peer.watchdog = setTimeout(() => {
      const tries = attempts.get(id) || 0;
      if (peers.get(id) !== peer || pc.connectionState === 'connected' || tries >= 3) return;
      attempts.set(id, tries + 1);
      drop(id);
      lead(id);
    }, 10000);
  }

  function publish() {
    for (const peer of peers.values()) {
      for (const transceiver of peer.pc.getTransceivers()) {
        transceiver.sender.replaceTrack(local[transceiver.receiver.track.kind]).catch(() => {});
      }
    }
  }

  // Connect to anyone when either end has a device on.
  function connectAll() {
    for (const person of roster) {
      if (person.id !== myId && leads(person.id) && (local.audio || local.video || person.mic || person.cam)) lead(person.id);
    }
  }

  async function capture(kind) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw Object.assign(new Error('insecure'), { name: 'InsecureContext' });
    }
    const constraints = kind === 'audio'
      ? { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }
      : { video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 320 }, frameRate: { ideal: 24 } } };
    const media = await navigator.mediaDevices.getUserMedia(constraints);
    return media.getTracks()[0];
  }

  function explain(kind, error) {
    const device = kind === 'audio' ? 'microphone' : 'camera';
    if (error.name === 'InsecureContext') return 'Camera and microphone need a secure (https) address.';
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return `Permission for the ${device} was denied. Allow it in your browser's site settings, then try again.`;
    if (error.name === 'NotFoundError') return `No ${device} was found on this device.`;
    if (error.name === 'NotReadableError') return `The ${device} is in use by another app.`;
    return `Could not start the ${device}.`;
  }

  function release(kind) {
    const track = local[kind];
    if (!track) return;
    local[kind] = null;
    track.onended = null;
    stream.removeTrack(track);
    track.stop();
  }

  async function set(kind, on) {
    if (busy[kind]) return;
    busy[kind] = true;
    report();
    try {
      if (on) {
        if (!local[kind]) {
          const track = await capture(kind);
          local[kind] = track;
          stream.addTrack(track);
          // The device can disappear (unplugged, permission revoked, phone call).
          track.onended = () => {
            release(kind);
            if (kind === 'audio') micOn = false; else camOn = false;
            publish();
            report();
            onError(`Your ${kind === 'audio' ? 'microphone' : 'camera'} stopped.`);
          };
        }
        local[kind].enabled = true;
      } else if (kind === 'audio') {
        if (local.audio) local.audio.enabled = false;
      } else {
        release('video'); // stops the camera so its light goes out
      }
      if (kind === 'audio') micOn = on; else camOn = on;
      publish();
      connectAll();
    } catch (error) {
      if (kind === 'audio') micOn = false; else camOn = false;
      onError(explain(kind, error));
    } finally {
      busy[kind] = false;
      report();
    }
  }

  async function handle(from, peer, data) {
    const { pc } = peer;
    try {
      if (data.description?.type === 'offer' && !leads(from)) {
        await pc.setRemoteDescription(data.description);
        for (const transceiver of pc.getTransceivers()) {
          transceiver.direction = 'sendrecv';
          await transceiver.sender.replaceTrack(local[transceiver.receiver.track.kind]);
        }
        await pc.setLocalDescription();
        signal(from, { generation: peer.generation, description: pc.localDescription });
      } else if (data.description?.type === 'answer') {
        if (pc.signalingState === 'have-local-offer') await pc.setRemoteDescription(data.description);
      } else if (data.candidate) {
        await pc.addIceCandidate(data.candidate);
      }
    } catch (error) {
      if (peers.get(from) === peer) onError('The call was interrupted. Turn your camera or mic off and on to retry.');
    }
  }

  const sessions = new Map();

  return {
    configure(id, servers) { myId = id; iceServers = servers; },
    // Called with the full participant list. A new session means that person reconnected.
    sync(people) {
      roster = people;
      const present = new Set();
      for (const person of people) {
        if (person.id === myId) continue;
        present.add(person.id);
        if (sessions.get(person.id) !== person.session) {
          drop(person.id);
          attempts.delete(person.id);
          sessions.set(person.id, person.session);
        }
      }
      for (const id of [...sessions.keys()]) if (!present.has(id)) { drop(id); sessions.delete(id); }
      connectAll();
    },
    // Signals are handled one at a time per peer so candidates never overtake descriptions.
    receive(from, data) {
      let peer = peers.get(from);
      if (!leads(from) && data.description?.type === 'offer' && peer?.generation !== data.generation) {
        drop(from);
        peer = open(from, data.generation);
      }
      if (!peer || peer.generation !== data.generation) return; // left over from an older connection
      peer.queue = peer.queue.then(() => (peers.get(from) === peer ? handle(from, peer, data) : null));
    },
    toggleMic: () => set('audio', !micOn),
    toggleCam: () => set('video', !camOn),
    reset() {
      for (const id of [...peers.keys()]) drop(id);
      sessions.clear();
    },
    stop() {
      this.reset();
      release('audio');
      release('video');
      micOn = camOn = false;
      report();
    },
    state: () => ({ mic: micOn, cam: camOn }),
  };
}
