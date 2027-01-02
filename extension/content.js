// Injected into every frame of the synced tab. Finds the movie and follows the room.
(() => {
  if (window.__showroomSync) return;
  window.__showroomSync = true;

  let port = null;
  let video = null;
  let room = null;        // { state, offset, isHost, apply }
  let chosen = false;
  let appliedRev = -1;
  let quietUntil = 0;
  let lastSeek = 0;
  let blocked = false;
  let restoring = true;   // a freshly loaded player must catch up before it may lead

  // Players are often tucked inside open shadow roots.
  function videos(root = document, found = []) {
    for (const el of root.querySelectorAll('*')) {
      if (el.tagName === 'VIDEO') found.push(el);
      if (el.shadowRoot) videos(el.shadowRoot, found);
    }
    return found;
  }
  const area = v => { const r = v.getBoundingClientRect(); return r.width * r.height; };
  const length = v => (Number.isFinite(v.duration) ? v.duration : 0);

  function pick() {
    // The longest video is the film; short ones are adverts and previews.
    const best = videos().sort((a, b) => length(b) - length(a) || area(b) - area(a))[0] || null;
    if (best === video) return;
    for (const name of ['play', 'pause', 'seeked']) {
      video?.removeEventListener(name, userAction);
      best?.addEventListener(name, userAction);
    }
    video = best;
    appliedRev = -1;
    restoring = true;
  }

  const expected = () => {
    const s = room.state;
    const t = s.time + (s.playing && !s.stalled ? Math.max(0, Date.now() + room.offset - s.at) / 1000 : 0);
    return Math.min(t, length(video) || t);
  };
  const post = message => { try { port?.postMessage(message); } catch { port = null; } };

  // The host pressing play, pause or seek on the site itself moves the whole room.
  function userAction(event) {
    if (!chosen || restoring || !room?.isHost || !room.state.url.startsWith('sync:') || Date.now() < quietUntil || video.ended) return;
    const s = room.state;
    if (event.type === 'seeked') {
      if (Math.abs(video.currentTime - expected()) < 1.2) return;
      post({ type: 'action', action: 'seek', time: video.currentTime });
    } else {
      const playing = !video.paused;
      if ((event.type === 'play') !== playing || playing === s.playing) return;
      post({ type: 'action', action: playing ? 'play' : 'pause', time: video.currentTime });
    }
  }

  function play() {
    video.play().then(() => { blocked = false; }).catch(e => { if (e.name === 'NotAllowedError') blocked = true; });
  }
  function seek(t) {
    lastSeek = Date.now();
    video.currentTime = t;
  }

  function follow() {
    if (!chosen || !video || !room?.apply || !room.state.url.startsWith('sync:') || video.readyState < 1) return;
    const s = room.state;
    const fresh = s.rev !== appliedRev;
    if (room.isHost) {
      // A reloaded page starts at zero: put it back where the room is (same film only).
      if (restoring) {
        restoring = false;
        appliedRev = s.rev;
        if (Math.abs(length(video) - (s.meta?.duration || 0)) > 3) return;
        quietUntil = Date.now() + 1500;
        if (Math.abs(video.currentTime - expected()) > 1) seek(expected());
        if (s.playing && video.paused) play();
        return;
      }
      // The host's player leads. Only act on commands that came from elsewhere.
      if (!fresh) return;
      appliedRev = s.rev;
      if (room.own || room.action === 'tick') return;
      quietUntil = Date.now() + 900;
      if (Math.abs(video.currentTime - expected()) > 0.3) seek(expected());
      if (s.playing && video.paused) play();
      if (!s.playing && !video.paused) video.pause();
      return;
    }
    appliedRev = s.rev;
    const drift = expected() - video.currentTime;
    if (!s.playing || s.stalled) {
      if (!video.paused) video.pause();
      if (Math.abs(drift) > 0.4) seek(expected());
      video.playbackRate = 1;
      return;
    }
    if (video.paused && !video.ended) play();
    if (video.seeking || video.readyState < 3) return;
    if (Math.abs(drift) > 1) { if (Date.now() - lastSeek > 2500) seek(expected() + 0.15); }
    else video.playbackRate = Math.abs(drift) > 0.08 ? 1 + Math.max(-0.08, Math.min(0.08, drift * 0.12)) : 1;
  }

  function connect() {
    try { port = chrome.runtime.connect({ name: 'frame' }); } catch { return; }
    port.onMessage.addListener(message => {
      if (message.type === 'room') { chosen = message.chosen; room = message.room; follow(); }
      if (message.type === 'stop') { clearInterval(timer); if (video) video.playbackRate = 1; chosen = false; window.__showroomSync = false; port.disconnect(); }
    });
    port.onDisconnect.addListener(() => { port = null; });
  }

  const timer = setInterval(() => {
    if (!chrome.runtime?.id) return clearInterval(timer); // extension was reloaded
    if (!port) connect();
    pick();
    if (!video) return;
    follow();
    post({
      type: 'status', duration: length(video), area: area(video), time: video.currentTime,
      paused: video.paused, restoring: restoring || Date.now() < quietUntil, buffering: !video.paused && (video.seeking || video.readyState < 3), blocked,
      title: window === top ? document.title : '',
    });
  }, 500);
})();
