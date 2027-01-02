// One line-icon set: 24px grid, 1.5 stroke, inherits text colour.
const PATHS = {
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
  pause: '<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="2.4"/>',
  back: '<path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5"/><text x="12.3" y="15.2" text-anchor="middle">10</text>',
  forward: '<path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v4.5h-4.5"/><text x="11.7" y="15.2" text-anchor="middle">10</text>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
  micOff: '<path d="M9 9v2a3 3 0 0 0 5 2.2M15 9.5V6a3 3 0 0 0-5.8-1.1M5.5 11.5a6.5 6.5 0 0 0 10.4 5.2M18.5 11.5a7 7 0 0 1-.4 2M12 18v3M4 4l16 16"/>',
  cam: '<rect x="3" y="6.5" width="12.5" height="11" rx="2"/><path d="m15.5 10.5 5.5-3v9l-5.5-3"/>',
  camOff: '<path d="M10 6.500h3.500a2 2 0 0 1 2 2V12m0 3.500a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 1.700-2M15.500 10.500l5.500-3v9l-3-1.600M4 4l16 16"/>',
  bubbles: '<circle cx="8.5" cy="9" r="4.5"/><circle cx="16" cy="15.5" r="4.5"/>',
  volume: '<path d="M4 9.500h3.500L12 5.500v13l-4.500-4H4zM15.500 9a4.200 4.200 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11"/>',
  mute: '<path d="M4 9.500h3.500L12 5.500v13l-4.500-4H4zM16 9.500l5 5M21 9.500l-5 5"/>',
  full: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  exit: '<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/>',
  sync: '<path d="M19.500 9A8 8 0 0 0 5 8M4.500 15A8 8 0 0 0 19 16M5 4v4h4M19 20v-4h-4"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.700-5.700l-1.500 1.500M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.700 5.700l1.500-1.500"/>',
  share: '<path d="M12 15V4M8 7.500 12 3.500l4 4M6 11H5v9h14v-9h-1"/>',
  copy: '<rect x="8.500" y="8.500" width="11" height="11" rx="2"/><path d="M5.500 15.500h-1v-11h11v1"/>',
  film: '<rect x="3.500" y="5" width="17" height="14" rx="2"/><path d="M8 5v14M16 5v14M3.500 9.500H8M3.500 14.500H8M16 9.500h4.500M16 14.500h4.500"/>',
  file: '<path d="M6 3.500h8l4 4v13H6zM14 3.500v4h4"/>',
  chat: '<path d="M4.500 5h15v11h-9l-4 3.500V16h-2z"/>',
  smile: '<circle cx="12" cy="12" r="8.500"/><path d="M8.500 14a4.500 4.500 0 0 0 7 0M9 9.500v.5M15 9.500v.5"/>',
  send: '<path d="M4 12 20 4.500 15.500 20l-3.500-6.500zM12 13.500l8-9"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  leave: '<path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9"/>',
  down: '<path d="M12 5v14M6.500 13.500 12 19l5.500-5.500"/>',
};

export const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${PATHS[name] || ''}</svg>`;

export function paintIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    if (el.dataset.painted === el.dataset.icon) continue;
    el.innerHTML = icon(el.dataset.icon);
    el.dataset.painted = el.dataset.icon;
  }
}
