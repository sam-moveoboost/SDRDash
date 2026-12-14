import { gql } from './monday';

// The Sally Briefs board is written by the Daily sales brief run: one item per
// action per rep per day, plus an Order 0 summary. This module only reads it.
// The board is private, so it is always read with the viewer's own monday
// session (forceBridge), never a shared token: someone who is not on the board
// gets nothing back and is told to ask for access.
export const BRIEFS_BOARD = '5110175411';

const COL = {
  REP: 'multiple_person_mma1ypfm',
  DATE: 'date_mma183p',
  DETAIL: 'long_text_mma1s35x',
  ORDER: 'numeric_mma1zcmc',
};

export class BriefsAccessError extends Error {
  constructor() {
    super('Ask Sam for access to Sally Briefs');
    this.name = 'BriefsAccessError';
  }
}

function parseItem(item) {
  const c = id => item.column_values?.find(v => v.id === id);
  let repIds = [];
  try { repIds = (JSON.parse(c(COL.REP)?.value ?? '{}').personsAndTeams ?? []).map(p => String(p.id)); }
  catch { /* no reps */ }
  let date = '';
  try { date = JSON.parse(c(COL.DATE)?.value ?? 'null')?.date ?? ''; }
  catch { /* fall back to the text */ }
  if (!date) date = (c(COL.DATE)?.text ?? '').slice(0, 10);
  const orderText = (c(COL.ORDER)?.text ?? '').trim();
  const order = orderText === '' ? null : Number(orderText);
  return {
    id: item.id,
    title: item.name,
    repIds,
    date,
    order: Number.isFinite(order) ? order : null,
    detail: c(COL.DETAIL)?.text ?? '',
  };
}

// All brief items for this person, newest dates first. Throws BriefsAccessError
// when the board cannot be read.
export async function fetchMyBriefItems(userId) {
  const data = await gql(`
    query {
      boards(ids: ["${BRIEFS_BOARD}"]) {
        items_page(limit: 300, query_params: {
          rules: [{ column_id: "${COL.REP}", compare_value: ["person-${Number(userId)}"], operator: any_of }],
          order_by: [{ column_id: "${COL.DATE}", direction: desc }]
        }) {
          items {
            id name
            column_values(ids: ["${COL.REP}", "${COL.DATE}", "${COL.DETAIL}", "${COL.ORDER}"]) { id text value }
          }
        }
      }
    }
  `, { forceBridge: true });
  const board = data?.boards?.[0];
  if (!board) throw new BriefsAccessError();
  return (board.items_page?.items ?? []).map(parseItem);
}

// Short-lived shared copy so the nav badge and the tab do not both read the
// board on start-up. The tab passes maxAgeMs: 0 to read fresh.
let _cache = null;
export function fetchMyBriefItemsCached(userId, { maxAgeMs = 5 * 60 * 1000 } = {}) {
  const key = String(userId);
  if (_cache && _cache.key === key && Date.now() - _cache.at < maxAgeMs) return _cache.promise;
  const promise = fetchMyBriefItems(userId);
  _cache = { key, at: Date.now(), promise };
  promise.catch(() => { if (_cache?.promise === promise) _cache = null; });
  return promise;
}

// Which day's brief this person last opened, kept in this browser only.
const OPENED_KEY = id => `sdrhub.brief.opened.${id}`;
export function briefOpenedDate(userId) {
  try { return localStorage.getItem(OPENED_KEY(userId)) ?? ''; } catch { return ''; }
}
export function markBriefOpened(userId, date) {
  try { localStorage.setItem(OPENED_KEY(userId), date); } catch { /* storage blocked */ }
}
