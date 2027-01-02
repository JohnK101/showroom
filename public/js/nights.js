// "Our nights": ticket stubs for evenings watched together and the next one planned.
// Everything stays in this browser; nothing is sent to the server.

const STUBS = 'showroom.stubs';
const NEXT = 'showroom.next';
const $ = id => document.getElementById(id);

const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } };
const make = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};
const dayKey = d => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

// Called while a movie plays with company. One stub per room per day.
export function recordNight({ room, title, withNames }) {
  const now = new Date();
  const id = `${room}:${dayKey(now)}`;
  const stubs = read(STUBS, []);
  const old = stubs.find(s => s.id === id);
  const stub = {
    id,
    at: old?.at || now.getTime(),
    title: title || old?.title || 'Movie night',
    with: [...new Set([...(old?.with || []), ...withNames])].slice(0, 6),
  };
  if (old && old.title === stub.title && old.with.join() === stub.with.join()) return;
  write(STUBS, [stub, ...stubs.filter(s => s.id !== id)].slice(0, 60));
}

function renderStubs() {
  const stubs = read(STUBS, []);
  $('stubCount').textContent = stubs.length === 1 ? '1 night together' : `${stubs.length} nights together`;
  $('stubsBlock').hidden = !stubs.length;
  $('stubList').replaceChildren(...stubs.slice(0, 12).map((s, i) => {
    const li = make('li', 'stub');
    const date = new Date(s.at);
    const when = make('div', 'stub-date');
    when.append(make('b', '', String(date.getDate())), make('span', '', date.toLocaleDateString(undefined, { month: 'short' })));
    const about = make('div', 'stub-about');
    about.append(make('b', '', s.title), make('span', '', `Night ${stubs.length - i}, with ${s.with.join(', ')}`));
    li.append(when, about);
    return li;
  }));
}

function countdownText(ms) {
  if (ms <= 0) return 'It’s movie night. Open your room.';
  const minutes = Math.ceil(ms / 60000);
  const d = Math.floor(minutes / 1440), h = Math.floor(minutes / 60) % 24, m = minutes % 60;
  const part = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (d) return `${part(d, 'day')}, ${part(h, 'hour')} to go`;
  if (h) return `${part(h, 'hour')}, ${part(m, 'minute')} to go`;
  return `${part(m, 'minute')} to go`;
}

function renderNext() {
  let at = read(NEXT, null);
  if (at && Date.now() - at > 4 * 3600e3) { at = null; write(NEXT, null); }
  $('nextCount').textContent = at ? countdownText(at - Date.now()) : 'Pick a time to look forward to.';
  $('nextCalendar').hidden = !at;
  $('nextWhen').textContent = at
    ? new Date(at).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
    : '';
}

// A calendar file both people can open, so each gets a reminder.
function calendarFile(at) {
  const stamp = t => new Date(t).toISOString().replace(/[-:]|\.\d{3}/g, '');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Showroom//EN', 'BEGIN:VEVENT',
    `UID:${at}@showroom`, `DTSTAMP:${stamp(Date.now())}`, `DTSTART:${stamp(at)}`, `DTEND:${stamp(at + 2 * 3600e3)}`,
    'SUMMARY:Movie night', `DESCRIPTION:Join at ${location.origin}`,
    'BEGIN:VALARM', 'TRIGGER:-PT30M', 'ACTION:DISPLAY', 'DESCRIPTION:Movie night', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}

export function initNights() {
  $('nextInput').addEventListener('change', () => {
    const at = new Date($('nextInput').value).getTime();
    write(NEXT, Number.isFinite(at) && at > Date.now() ? at : null);
    renderNext();
  });
  $('nextCalendar').onclick = () => {
    const at = read(NEXT, null);
    if (!at) return;
    const link = make('a');
    link.href = URL.createObjectURL(new Blob([calendarFile(at)], { type: 'text/calendar' }));
    link.download = 'movie-night.ics';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  renderStubs();
  renderNext();
  setInterval(() => { if (!$('lobby').hidden) renderNext(); }, 30000);
  // Refresh each time the lobby comes back into view.
  new MutationObserver(() => { if (!$('lobby').hidden) { renderStubs(); renderNext(); } })
    .observe($('lobby'), { attributes: true, attributeFilter: ['hidden'] });
}
