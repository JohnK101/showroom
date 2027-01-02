// Player adapters. Every adapter exposes the same small interface:
//   ready, play(), pause(), seek(t), time(), duration(), paused(), buffering(), ended(),
//   setRate(r), canRate, setVolume(v, muted), destroy()
// and reports back through the callbacks in `on`:
//   ready(), change(), blocked(), external(playing), jumped(t), error(text)

const VIDEO_EXT = /\.(mp4|webm|ogv|ogg|mov|m4v|mkv)$/i;

export function parseSource(input) {
  if (!input) return null;
  if (input.startsWith('local:')) return { kind: 'local', name: input.slice(6) };
  let url;
  try { url = new URL(input); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.replace(/^(www|m|music)\./, '');

  let id = null;
  if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = url.searchParams.get('v') || (url.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]+)/) || [])[1];
  }
  if (id && /^[\w-]{6,20}$/.test(id)) return { kind: 'youtube', id };
  if (VIDEO_EXT.test(url.pathname)) return { kind: 'video', src: url.href };
  if (/\.m3u8$/i.test(url.pathname)) return { kind: 'hls', src: url.href };
  if (host === 'dropbox.com') {
    url.searchParams.delete('dl');
    url.searchParams.set('raw', '1');
    return { kind: 'video', src: url.href };
  }
  // Pages that can be shown but not controlled.
  let m;
  const embed = src => ({ kind: 'embed', src });
  if (host === 'drive.google.com' && (m = url.pathname.match(/\/file\/d\/([^/]+)/))) return embed(`https://drive.google.com/file/d/${m[1]}/preview`);
  if (host === 'vimeo.com' && (m = url.pathname.match(/^\/(\d+)/))) return embed(`https://player.vimeo.com/video/${m[1]}`);
  if (host === 'dailymotion.com' && (m = url.pathname.match(/^\/video\/(\w+)/))) return embed(`https://www.dailymotion.com/embed/video/${m[1]}`);
  if (host === 'archive.org' && (m = url.pathname.match(/^\/details\/([^/]+)/))) return embed(`https://archive.org/embed/${m[1]}`);
  return embed(url.href);
}

const scripts = new Map();
function loadScript(src) {
  if (!scripts.has(src)) {
    scripts.set(src, new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = src;
      tag.onload = resolve;
      tag.onerror = () => { scripts.delete(src); tag.remove(); reject(new Error('load failed')); };
      document.head.append(tag);
    }));
  }
  return scripts.get(src);
}

export function createVideoPlayer(mount, source, on) {
  const video = document.createElement('video');
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.preload = 'auto';
  video.disableRemotePlayback = true;
  mount.append(video);

  let hls = null;
  let dead = false;
  let wanted = false; // what our code last asked for, to tell apart outside play/pause

  const player = {
    ready: false,
    canRate: true,
    play() {
      wanted = true;
      return video.play().catch(error => {
        if (dead) return;
        if (error.name === 'NotAllowedError') { wanted = false; on.blocked(); }
      });
    },
    pause() { wanted = false; video.pause(); },
    seek(t) { video.currentTime = Math.max(0, Math.min(t, video.duration || t)); },
    time: () => video.currentTime || 0,
    duration: () => (Number.isFinite(video.duration) ? video.duration : 0),
    paused: () => video.paused,
    buffering: () => video.seeking || video.readyState < 3,
    ended: () => video.ended,
    setRate(rate) { if (video.playbackRate !== rate) video.playbackRate = rate; },
    setVolume(volume, muted) { video.volume = volume; video.muted = muted; },
    destroy() {
      dead = true;
      player.ready = false;
      hls?.destroy();
      video.removeAttribute('src');
      video.load();
      video.remove();
    },
  };

  const fail = () => {
    if (dead) return;
    on.error('This video will not play here. The link may not point to a video file, the site may block it, or your browser does not support the format.');
  };
  video.addEventListener('loadedmetadata', () => { if (!dead) { player.ready = true; on.ready(); } });
  video.addEventListener('durationchange', () => !dead && on.change());
  for (const name of ['waiting', 'playing', 'canplay', 'seeked']) video.addEventListener(name, () => !dead && on.change());
  video.addEventListener('ended', () => { if (!dead) { wanted = false; on.external(false); } });
  // Play or pause that we did not ask for: lock screen, media keys, phone call, headphones pulled.
  video.addEventListener('play', () => { if (!dead && !wanted && !video.paused) { wanted = true; on.external(true); } });
  video.addEventListener('pause', () => { if (!dead && wanted && video.paused && !video.ended) { wanted = false; on.external(false); } });
  video.addEventListener('error', fail);

  if (source.kind === 'hls' && !video.canPlayType('application/vnd.apple.mpegurl')) {
    loadScript('https://cdn.jsdelivr.net/npm/hls.js@1.5.20/dist/hls.min.js').then(() => {
      if (dead) return;
      if (!window.Hls?.isSupported()) return fail();
      hls = new window.Hls();
      hls.on(window.Hls.Events.ERROR, (_, data) => { if (data.fatal) fail(); });
      hls.loadSource(source.src);
      hls.attachMedia(video);
    }).catch(() => !dead && on.error('Could not load the HLS streaming library. Check your connection and try again.'));
  } else {
    video.src = source.src;
  }
  return player;
}

let youtubeReady;
function youtubeApi() {
  if (!youtubeReady) {
    youtubeReady = new Promise((resolve, reject) => {
      if (window.YT?.Player) return resolve();
      const timer = setTimeout(() => reject(new Error('timeout')), 15000);
      window.onYouTubeIframeAPIReady = () => { clearTimeout(timer); resolve(); };
      loadScript('https://www.youtube.com/iframe_api').catch(error => { clearTimeout(timer); reject(error); });
    }).catch(error => { youtubeReady = null; throw error; });
  }
  return youtubeReady;
}

const YT_ERRORS = {
  2: 'That YouTube link is not valid.',
  5: 'YouTube could not play this video in this browser.',
  100: 'This YouTube video was removed or is private.',
  101: 'The owner of this video does not allow it to play outside YouTube.',
  150: 'The owner of this video does not allow it to play outside YouTube.',
  153: 'YouTube rejected the player request. Open Showroom over http or https and check that your browser sends a referrer.',
};

export function createYouTubePlayer(mount, source, on) {
  const holder = document.createElement('div');
  mount.append(holder);

  let yt = null;
  let dead = false;
  let timer = null;
  let wanted = false;
  let quietUntil = 0; // ignore state echoes caused by our own commands
  let last = null;
  let pendingVolume = null;
  const hush = () => { quietUntil = Date.now() + 1000; last = null; };
  const state = () => (yt ? yt.getPlayerState() : -1);

  const player = {
    ready: false,
    canRate: false, // YouTube only offers coarse speeds, so drift is fixed by seeking
    play() {
      wanted = true;
      hush();
      yt.playVideo();
      setTimeout(() => { if (!dead && wanted && ![1, 3].includes(state())) { wanted = false; on.blocked(); } }, 2500);
    },
    pause() { wanted = false; hush(); yt.pauseVideo(); },
    seek(t) {
      hush();
      // seekTo on a video that has not started would start it, so cue instead.
      if (!wanted && (state() === -1 || state() === 5)) return yt.cueVideoById({ videoId: source.id, startSeconds: t });
      yt.seekTo(t, true);
      if (!wanted) yt.pauseVideo();
    },
    time: () => yt?.getCurrentTime?.() || 0,
    duration: () => yt?.getDuration?.() || 0,
    paused: () => ![1, 3].includes(state()),
    buffering: () => state() === 3,
    ended: () => state() === 0,
    setRate() {},
    setVolume(volume, muted) {
      pendingVolume = [volume, muted];
      if (!player.ready) return;
      yt.setVolume(Math.round(volume * 100));
      if (muted) yt.mute(); else yt.unMute();
    },
    destroy() {
      dead = true;
      player.ready = false;
      clearInterval(timer);
      try { yt?.destroy(); } catch { /* already gone */ }
      mount.textContent = '';
    },
  };

  youtubeApi().then(() => {
    if (dead) return;
    yt = new window.YT.Player(holder, {
      videoId: source.id,
      width: '100%',
      height: '100%',
      playerVars: { playsinline: 1, rel: 0, controls: 0, disablekb: 1, fs: 0, origin: location.origin },
      events: {
        onReady() {
          if (dead) return;
          player.ready = true;
          if (pendingVolume) player.setVolume(...pendingVolume);
          on.ready();
          // There is no "seeked" event, so look for jumps the user made inside the player.
          timer = setInterval(() => {
            const now = Date.now();
            const time = player.time();
            if (last && now > quietUntil) {
              const expectedMove = state() === 1 ? (now - last.now) / 1000 : 0;
              if (Math.abs(time - last.time - expectedMove) > 2) on.jumped(time);
            }
            last = { time, now };
          }, 500);
        },
        onStateChange(event) {
          if (dead) return;
          on.change();
          if (Date.now() < quietUntil) return;
          if (event.data === 1 && !wanted) { wanted = true; on.external(true); }
          else if ((event.data === 2 || event.data === 0) && wanted) { wanted = false; on.external(false); }
        },
        onError(event) {
          if (!dead) on.error(YT_ERRORS[event.data] || 'YouTube could not play this video.');
        },
      },
    });
  }).catch(() => {
    if (!dead) on.error('Could not load the YouTube player. Check your connection or any content blocker, then press Re-sync.');
  });

  return player;
}

export function createEmbed(mount, source) {
  const frame = document.createElement('iframe');
  // No allow-top-navigation or allow-popups: the page cannot redirect or open windows.
  frame.sandbox = 'allow-scripts allow-same-origin allow-forms allow-presentation';
  frame.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture';
  frame.title = 'External video page';
  frame.src = source.src;
  mount.append(frame);
}
