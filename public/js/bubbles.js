// Floating, draggable camera bubbles. Positions are stored as fractions of the free
// space, so they survive rotation and resizing and can never leave the stage.
import { icon } from './icons.js';

export function createBubbles(layer) {
  const bubbles = new Map(); // id -> { el, video, x, y, moved }
  let top = 1;

  const clamp = v => Math.max(0, Math.min(1, v));
  const space = el => ({ w: Math.max(0, layer.clientWidth - el.offsetWidth), h: Math.max(0, layer.clientHeight - el.offsetHeight) });

  function place(bubble) {
    const { w, h } = space(bubble.el);
    bubble.el.style.transform = `translate3d(${Math.round(bubble.x * w)}px, ${Math.round(bubble.y * h)}px, 0)`;
  }

  // Default spot: a column down the right-hand side, starting at the bottom.
  function arrange() {
    let index = 0;
    for (const bubble of bubbles.values()) {
      if (bubble.moved) { place(bubble); continue; }
      const size = bubble.el.offsetWidth || 72;
      const gap = 8;
      const perColumn = Math.max(1, Math.floor((layer.clientHeight - gap) / (size + gap)));
      const column = Math.floor(index / perColumn);
      const row = index % perColumn;
      const { w, h } = space(bubble.el);
      bubble.x = w ? clamp((w - gap - column * (size + gap)) / w) : 1;
      bubble.y = h ? clamp((h - gap - row * (size + gap)) / h) : 1;
      place(bubble);
      index += 1;
    }
  }

  function drag(bubble) {
    const { el } = bubble;
    let start = null;
    el.addEventListener('pointerdown', event => {
      if (event.button > 0) return;
      event.preventDefault();
      event.stopPropagation();
      const { w, h } = space(el);
      start = { id: event.pointerId, px: event.clientX, py: event.clientY, x: bubble.x * w, y: bubble.y * h };
      el.setPointerCapture(event.pointerId);
      el.style.zIndex = ++top;
      el.classList.add('dragging');
    });
    el.addEventListener('pointermove', event => {
      if (!start || event.pointerId !== start.id) return;
      const { w, h } = space(el);
      bubble.x = w ? clamp((start.x + event.clientX - start.px) / w) : 0;
      bubble.y = h ? clamp((start.y + event.clientY - start.py) / h) : 0;
      bubble.moved = true;
      place(bubble);
    });
    const end = () => { start = null; el.classList.remove('dragging'); };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
    el.addEventListener('keydown', event => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!step) return;
      event.preventDefault();
      event.stopPropagation();
      bubble.x = clamp(bubble.x + step[0] * 0.05);
      bubble.y = clamp(bubble.y + step[1] * 0.05);
      bubble.moved = true;
      place(bubble);
    });
  }

  function create(id) {
    const el = document.createElement('div');
    el.className = 'bubble';
    el.tabIndex = 0;
    el.dataset.id = id;
    const face = document.createElement('div');
    face.className = 'bubble-face';
    const initial = document.createElement('span');
    initial.className = 'bubble-initial';
    const video = document.createElement('video');
    video.autoplay = true;
    video.muted = true; // sound is played by a separate audio element
    video.playsInline = true;
    face.append(initial, video);
    const name = document.createElement('span');
    name.className = 'bubble-name';
    const flags = document.createElement('span');
    flags.className = 'bubble-flags';
    el.append(face, flags, name);
    layer.append(el);
    const bubble = { el, video, initial, name, flags, x: 1, y: 1, moved: false };
    bubbles.set(id, bubble);
    drag(bubble);
    return bubble;
  }

  new ResizeObserver(() => requestAnimationFrame(arrange)).observe(layer);

  return {
    // entries: [{ id, label, self, mic, cam, stream, link }]
    update(entries) {
      const keep = new Set(entries.map(e => e.id));
      for (const [id, bubble] of bubbles) if (!keep.has(id)) { bubble.video.srcObject = null; bubble.el.remove(); bubbles.delete(id); }
      for (const entry of entries) {
        const bubble = bubbles.get(entry.id) || create(entry.id);
        const showVideo = entry.cam && !!entry.stream?.getVideoTracks().length;
        bubble.el.classList.toggle('self', entry.self);
        bubble.el.classList.toggle('has-video', showVideo);
        bubble.name.textContent = entry.label;
        bubble.initial.textContent = (entry.name || '?').trim().charAt(0).toUpperCase();
        bubble.el.setAttribute('aria-label', `${entry.label}. Camera ${entry.cam ? 'on' : 'off'}, microphone ${entry.mic ? 'on' : 'off'}.${entry.link ? ' ' + entry.link : ''} Drag or use arrow keys to move.`);
        const flags = (entry.cam ? '' : icon('camOff')) + (entry.mic ? '' : icon('micOff'));
        if (bubble.flags.dataset.value !== flags) { bubble.flags.innerHTML = flags; bubble.flags.dataset.value = flags; }
        bubble.el.classList.toggle('linking', !!entry.link);
        const wanted = showVideo ? entry.stream : null;
        if (bubble.video.srcObject !== wanted) bubble.video.srcObject = wanted;
        if (wanted && bubble.video.paused) bubble.video.play().catch(() => {});
      }
      arrange();
    },
  };
}
