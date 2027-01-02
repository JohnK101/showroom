// Chat formatting: *bold*, _italic_, ~strikethrough~ and links. Builds nodes, never HTML.
const TOKEN = /(https?:\/\/[^\s<]+)|(?<![\w*_~])([*_~])(?=\S)(.*?\S)\2(?![\w*_~])/g;
const TAG = { '*': 'strong', _: 'em', '~': 's' };

export function richText(text) {
  const out = document.createDocumentFragment();
  let from = 0;
  for (const match of text.matchAll(TOKEN)) {
    out.append(text.slice(from, match.index));
    if (match[1]) {
      const a = document.createElement('a');
      a.href = a.textContent = match[1];
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      out.append(a);
    } else {
      const el = document.createElement(TAG[match[2]]);
      el.textContent = match[3];
      out.append(el);
    }
    from = match.index + match[0].length;
  }
  out.append(text.slice(from));
  return out;
}

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
