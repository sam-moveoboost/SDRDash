// ── My Brief: pure helpers ────────────────────────────────────────
// Grouping and text parsing for the Sally Briefs board, kept free of React
// and the monday SDK so they can be tested on their own.

// How many earlier days the day switcher offers besides the newest one
export const PREVIOUS_DAYS = 7;

// Days with a brief, newest first: [{ date, summary, actions }].
// Only items whose Rep includes userId are kept, whoever can read the board.
// summary is the Order 0 item (or null); actions are the rest, by Order.
export function groupBriefs(items, userId) {
  const mine = items.filter(i => i.date && i.repIds.includes(String(userId)));
  const byDate = new Map();
  mine.forEach(i => {
    if (!byDate.has(i.date)) byDate.set(i.date, []);
    byDate.get(i.date).push(i);
  });
  return [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .slice(0, PREVIOUS_DAYS + 1)
    .map(([date, list]) => {
      const sorted = [...list].sort((a, b) => order(a) - order(b) || Number(a.id) - Number(b.id));
      const summary = sorted.find(i => i.order === 0) ?? null;
      return { date, summary, actions: sorted.filter(i => i !== summary) };
    });
}

// Items with no Order go last
function order(i) {
  return i.order === null ? Number.MAX_SAFE_INTEGER : i.order;
}

// The badge: number of actions in today's brief, or 0 when there is no brief
// for today or it has already been opened today.
export function unopenedActions(days, today, openedDate) {
  const newest = days[0];
  if (!newest || newest.date !== today || openedDate === today) return 0;
  return newest.actions.length;
}

// Splits text into lines of segments: { type: 'text' | 'bold' | 'link', text, href? }.
// *text* becomes bold and http(s) URLs become links. The result is rendered as
// React text nodes, never as HTML.
const TOKEN = /(\*[^*\n]+\*)|(https?:\/\/[^\s<>"]+)/g;
const TRAILING = /[.,;:!?)\]'"]+$/;

export function parseBriefText(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map(parseLine);
}

function parseLine(line) {
  const out = [];
  let last = 0;
  for (const m of line.matchAll(TOKEN)) {
    let [whole] = m;
    let tail = '';
    if (m[2]) {
      // Leave closing punctuation out of the link: "see https://x.com/a."
      const t = whole.match(TRAILING);
      if (t) { tail = t[0]; whole = whole.slice(0, -tail.length); }
    }
    if (m.index > last) out.push({ type: 'text', text: line.slice(last, m.index) });
    if (m[1]) out.push({ type: 'bold', text: whole.slice(1, -1) });
    else out.push({ type: 'link', text: whole, href: whole });
    if (tail) out.push({ type: 'text', text: tail });
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push({ type: 'text', text: line.slice(last) });
  return out;
}

// Plain text for the Copy button: the title, a blank line, then the detail
// with the *bold* markers removed.
export function briefCopyText(item) {
  const detail = String(item.detail ?? '').replace(/\*([^*\n]+)\*/g, '$1');
  return detail ? `${item.title}\n\n${detail}` : item.title;
}
