import mondaySdk from 'monday-sdk-js';
import { MEETING_COLS, EXCLUDED_CHANNELS, isQualifyingMeeting } from '../utils/meetingAttribution';

const monday = mondaySdk();

// ── API token strategy ─────────────────────────────────────────────────────
// monday.api() inside the iframe uses the app's OAuth token, which only has
// the scopes declared in the app's Monday developer-console settings.
// If that app never had write scopes added, ALL mutations are rejected by the
// postMessage bridge before they reach our error handler.
//
// Workaround: set VITE_MONDAY_API_TOKEN in .env.local to a personal Monday
// API token (Profile → Developers → Personal API Tokens).  That token carries
// your full user permissions and is used via direct fetch, bypassing the bridge.
//
// Long-term fix: add boards:write / items:write scopes to the app in Monday's
// developer console and reinstall the app.
const DIRECT_TOKEN = import.meta.env.VITE_MONDAY_API_TOKEN;

const DEFAULT_API_VERSION = '2024-01';

async function mondayFetch(query, apiVersion = DEFAULT_API_VERSION) {
  const res = await fetch('https://api.monday.com/v2', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: DIRECT_TOKEN,
      'API-Version': apiVersion,
    },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  if (json.errors?.length) {
    const raw = JSON.stringify(json.errors);
    console.error('[mondayFetch] errors:', raw);
    throw new Error(raw.slice(0, 400));
  }
  return json.data;
}

// The Monday SDK postMessage bridge cannot handle concurrent API calls — it returns
// "Invalid content-type" when two calls race.  The serial queue below fixes that.
// BUT: when DIRECT_TOKEN is set we use plain HTTP (mondayFetch), which is a standard
// concurrent-safe REST endpoint.  Skip the queue entirely in that case — serialising
// HTTP fetches is the main reason the Scoreboard was slow (~30 s instead of ~8 s).
let _apiQueue = Promise.resolve();

export function gql(query, { forceBridge = false, apiVersion } = {}) {
  // Direct fetch (HTTP) → fire immediately, no queue needed.
  // forceBridge skips this even when DIRECT_TOKEN is set — required for anything
  // that must reflect the actual embedded viewer (e.g. "who am I"), since the
  // direct token always resolves to whichever person's personal token it is,
  // not whoever currently has the app open.
  if (DIRECT_TOKEN && !forceBridge) return mondayFetch(query, apiVersion);

  // SDK postMessage bridge → must serialise.
  const call = () => monday.api(query, apiVersion ? { apiVersion } : undefined).then(res => {
    if (res.errors?.length) {
      const raw = JSON.stringify(res.errors);
      console.error('[gql] errors:', raw);
      throw new Error(raw.slice(0, 400));
    }
    if (!res.data) throw new Error('No data returned from Monday API');
    return res.data;
  });

  // Chain onto the queue. Use .then(call, call) so a prior failure doesn't stall the queue.
  const result = _apiQueue.then(call, call);
  _apiQueue = result.then(() => {}, () => {});
  return result;
}

export const BOARDS = {
  PROSPECTS:     '5089407333',
  LEADS:         '5089407338',
  OPPORTUNITIES: '5089407336',
  ACCOUNTS:      '5089407341',
  CONTACTS:      '5089407337',
  AIRCALL:       '5092898618',
  TEAM_REGISTER: '5098805673',
  ARCHIVE:       '5098805642',
  EVENTS:        '5100871165',
};

// Walks every page via cursor — a board this size (the Opportunities board alone
// has 1000+ items) blows past a single 100-item page, which silently dropped
// almost all historical Won/Lost deals from every downstream calculation
// (win rate, closed value, quarter/year cards) since they weren't in whatever
// arbitrary 100 items monday happened to return first.
async function paginateBoard(boardId, fields) {
  console.log(`[monday] querying board ${boardId}...`);
  const first = await gql(`
    query {
      boards(ids: ["${boardId}"]) {
        items_page(limit: 500) {
          cursor
          items { ${fields} }
        }
      }
    }
  `);
  let allItems = first.boards[0]?.items_page?.items ?? [];
  let cursor   = first.boards[0]?.items_page?.cursor ?? null;

  let pages = 0;
  while (cursor && pages < 20) {
    const next = await gql(`
      query {
        next_items_page(limit: 500, cursor: "${cursor}") {
          cursor
          items { ${fields} }
        }
      }
    `);
    allItems = [...allItems, ...(next.next_items_page?.items ?? [])];
    cursor   = next.next_items_page?.cursor ?? null;
    pages++;
  }
  if (cursor) console.warn(`[monday] board ${boardId} has more items beyond the ${pages}-page cap — results are incomplete`);

  console.log(`[monday] board ${boardId} returned ${allItems.length} items`);
  return allItems;
}

// Filtered variant of paginateBoard — same cursor walk, but with an
// items_page query_params block (rules etc.) applied server-side.
export async function paginateQuery(boardId, fields, queryParams, maxPages = 10) {
  const first = await gql(`
    query {
      boards(ids: ["${boardId}"]) {
        items_page(limit: 500, query_params: ${queryParams}) {
          cursor
          items { ${fields} }
        }
      }
    }
  `);
  let allItems = first.boards[0]?.items_page?.items ?? [];
  let cursor   = first.boards[0]?.items_page?.cursor ?? null;
  let pages = 0;
  while (cursor && pages < maxPages) {
    const next = await gql(`
      query {
        next_items_page(limit: 500, cursor: "${cursor}") {
          cursor
          items { ${fields} }
        }
      }
    `);
    allItems = [...allItems, ...(next.next_items_page?.items ?? [])];
    cursor   = next.next_items_page?.cursor ?? null;
    pages++;
  }
  return allItems;
}

// Fetches items by id in batches — items(ids:) accepts at most 100 ids per call.
async function fetchItemsByIds(ids, fields) {
  const unique = [...new Set(ids.map(String))];
  const out = [];
  for (let i = 0; i < unique.length; i += 100) {
    const batch = unique.slice(i, i + 100);
    const data = await gql(`query { items(ids: [${batch.join(', ')}]) { ${fields} } }`);
    out.push(...(data.items ?? []));
  }
  return out;
}

// ── Connect-board columns used for event attribution ─────────────
// Each pair is two-way (verified live: linking a lead from the lead side shows
// up on the event's Leads Boost column). Reads use BoardRelationValue's
// linked_item_ids — the older `linked_items` field returns an empty list for
// these columns, which is why event insights always showed zero.
export const REL = {
  EVENT_LEADS:  'board_relation_mm7g9cm7', // Events → Leads
  EVENT_OPPS:   'board_relation_mm5hvv3n', // Events → Opportunities
  LEAD_EVENT:   'board_relation_mm7gjat2', // Leads → Events
  LEAD_OPPS:    'board_relation_mkyh8bbz', // Leads → Opportunities (set by lead conversion)
  OPP_EVENT:    'board_relation_mm5h61mf', // Opportunities → Events
  OPP_LEADS:    'board_relation_mkyhhjta', // Opportunities → Leads
  PROSPECT_EVENT: 'board_relation_mm7qczjc', // Prospects → Events ("UK Event", one-way)
};

export const LEAD_COLS = {
  STATUS:     'lead_status',
  COMPANY:    'lead_company',
  EMAIL:      'lead_email',
  REGION:     'color_mkz4y1yv',
  SDR:        'multiple_person_mm2bjm2z',
  BIZDEV:     'lead_owner',
  SOURCE:     'color_mkwrdphn',
  CONVERSION: 'color_mkxeqbfx',
};

export const EVENT_ACTUAL_SPEND = 'numeric_mm7hyyma'; // numbers, GBP

const REL_FRAGMENT = '... on BoardRelationValue { linked_item_ids }';

// Linked item ids of a board_relation column (requires REL_FRAGMENT in the query).
export function relIds(item, columnId) {
  const cv = item?.column_values?.find(c => c.id === columnId);
  return (cv?.linked_item_ids ?? []).map(String);
}

// Replaces a connect-boards column's links. Uses change_column_value because
// change_multiple_column_values silently ignores board_relation values.
export async function setRelation(boardId, itemId, columnId, linkedIds) {
  const value = JSON.stringify(JSON.stringify({ item_ids: (linkedIds ?? []).map(Number) }));
  await gql(`
    mutation {
      change_column_value(
        board_id: ${boardId},
        item_id: ${itemId},
        column_id: "${columnId}",
        value: ${value}
      ) { id }
    }
  `);
}

// Adds eventId to an opportunity's event links without dropping existing ones.
// Reads the current value first so a stale local copy can't clobber links
// someone else added in monday.
export async function addOpportunityEvent(oppId, eventId) {
  const data = await gql(`query { items(ids: [${oppId}]) { column_values(ids: ["${REL.OPP_EVENT}"]) { id ${REL_FRAGMENT} } } }`);
  const current = relIds(data.items?.[0], REL.OPP_EVENT);
  if (current.includes(String(eventId))) return false;
  await setRelation(BOARDS.OPPORTUNITIES, oppId, REL.OPP_EVENT, [...current, String(eventId)]);
  return true;
}

export async function removeOpportunityEvent(oppId, eventId) {
  const data = await gql(`query { items(ids: [${oppId}]) { column_values(ids: ["${REL.OPP_EVENT}"]) { id ${REL_FRAGMENT} } } }`);
  const current = relIds(data.items?.[0], REL.OPP_EVENT);
  await setRelation(BOARDS.OPPORTUNITIES, oppId, REL.OPP_EVENT, current.filter(id => id !== String(eventId)));
}

// One event (or none) on a prospect or an opportunity — replaces whatever was
// linked, matching the one-event-per-record rule used for leads.
export async function setProspectEvent(prospectId, eventId) {
  await setRelation(BOARDS.PROSPECTS, prospectId, REL.PROSPECT_EVENT, eventId ? [eventId] : []);
}
export async function setOpportunityEvent(oppId, eventId) {
  await setRelation(BOARDS.OPPORTUNITIES, oppId, REL.OPP_EVENT, eventId ? [eventId] : []);
}

// Links a lead to exactly one event (or none), then write-through links the
// lead's existing opportunities to that event too, so monday's own views match
// what the Events report derives. Returns the ids of opportunities newly linked.
export async function setLeadEvent(leadId, eventId, leadOppIds = []) {
  await setRelation(BOARDS.LEADS, leadId, REL.LEAD_EVENT, eventId ? [eventId] : []);
  const linked = [];
  if (eventId) {
    for (const oppId of leadOppIds) {
      if (await addOpportunityEvent(oppId, eventId)) linked.push(String(oppId));
    }
  }
  return linked;
}

// ── Lead search / quick-add (event Leads tab) ─────────────────────
const LEAD_SEARCH_FIELDS = `
  id name
  column_values(ids: ["${LEAD_COLS.STATUS}", "${LEAD_COLS.COMPANY}", "${LEAD_COLS.SOURCE}", "${LEAD_COLS.CONVERSION}", "${REL.LEAD_EVENT}", "${REL.LEAD_OPPS}"]) {
    id text value ${REL_FRAGMENT}
  }
`;

// Name and company are matched with two contains_text queries in parallel —
// monday can't OR two contains_text rules on different columns reliably.
export async function searchLeads(term) {
  if (!term || term.trim().length < 2) return [];
  const safe = term.replace(/["\n\r\\]/g, ' ').trim();
  const q = col => gql(`
    query {
      boards(ids: ["${BOARDS.LEADS}"]) {
        items_page(limit: 25, query_params: {
          rules: [{ column_id: "${col}", compare_value: ["${safe}"], operator: contains_text }]
        }) { items { ${LEAD_SEARCH_FIELDS} } }
      }
    }
  `).then(d => d.boards[0]?.items_page?.items ?? []);
  const [byName, byCompany] = await Promise.all([q('name'), q(LEAD_COLS.COMPANY)]);
  const seen = new Set();
  return [...byName, ...byCompany].filter(i => !seen.has(i.id) && seen.add(i.id));
}

// Creates a lead already attached to an event. Status is left to the board's
// default so the Leads board's own creation automations behave as normal.
export async function createEventLead({ name, company, email, sdrId, source, conversion }, eventId) {
  const cv = { [LEAD_COLS.REGION]: { label: 'UK' } };
  if (company)    cv[LEAD_COLS.COMPANY] = company;
  if (email)      cv[LEAD_COLS.EMAIL] = { email, text: email };
  if (sdrId)      cv[LEAD_COLS.SDR] = { personsAndTeams: [{ id: parseInt(sdrId, 10), kind: 'person' }] };
  if (source)     cv[LEAD_COLS.SOURCE] = { label: source };
  if (conversion) cv[LEAD_COLS.CONVERSION] = { label: conversion };
  const data = await gql(`
    mutation {
      create_item(
        board_id: ${BOARDS.LEADS},
        item_name: ${JSON.stringify(name)},
        column_values: ${JSON.stringify(JSON.stringify(cv))}
      ) { id }
    }
  `);
  const id = data.create_item.id;
  await setRelation(BOARDS.LEADS, id, REL.LEAD_EVENT, [eventId]);
  return id;
}

// Helper: get a column value's text by ID. Formula columns never populate
// `text` (monday's API only computes it into `display_value`), so fall back
// to that — otherwise every formula column silently reads as empty/zero.
function colText(item, id) {
  const cv = item.column_values?.find(c => c.id === id);
  return cv?.text || cv?.display_value || '';
}

// ── Current user ──────────────────────────────────────────────────
// Always goes through the SDK bridge (forceBridge) — this must reflect whoever
// currently has the app open, not the fixed identity behind DIRECT_TOKEN.
export async function fetchCurrentUser() {
  const data = await gql(`query { me { id name email photo_thumb account { slug } } }`, { forceBridge: true });
  return data.me;
}

// ── Team Register ─────────────────────────────────────────────────
export async function fetchTeamRegister() {
  const data = await gql(`
    query {
      boards(ids: ["${BOARDS.TEAM_REGISTER}"]) {
        items_page(limit: 20) {
          items {
            id
            name
            column_values {
              id
              text
              value
            }
          }
        }
      }
    }
  `);
  const members = (data.boards[0]?.items_page?.items ?? []).map(parseTeamMember);

  const userIds = members.map(m => m.mondayUserId).filter(Boolean);
  if (userIds.length === 0) return members;

  const photoData = await gql(`
    query {
      users(ids: [${userIds.join(', ')}]) {
        id
        photo_thumb
      }
    }
  `);
  const photoMap = {};
  (photoData.users ?? []).forEach(u => { photoMap[String(u.id)] = u.photo_thumb; });

  return members.map(m => ({
    ...m,
    photoThumb: m.mondayUserId ? (photoMap[m.mondayUserId] ?? null) : null,
  }));
}

function parseTeamMember(item) {
  let mondayUserId = null;
  try {
    const raw = item.column_values?.find(c => c.id === 'multiple_person_mm4xaq63')?.value;
    if (raw) {
      const parsed = JSON.parse(raw);
      const first = parsed.personsAndTeams?.[0];
      if (first) mondayUserId = String(first.id);
    }
  } catch {}

  return {
    id:                 item.id,
    name:               item.name,
    mondayUserId,
    role:               colText(item, 'color_mm4e2v55'),
    rampMonth:          colText(item, 'color_mm4ehd9w'),
    multiplier:         parseFloat(colText(item, 'numeric_mm4e7k4w') || '1'),
    monthlyTarget:      parseFloat(colText(item, 'numeric_mm4e6n5n') || '0'),
    fullQuota:          parseFloat(colText(item, 'numeric_mm4ezckh') || '0'),
    region:             colText(item, 'color_mm4f4gaj'),
    weeklyCallTarget:   parseFloat(colText(item, 'numeric_mm4xwgdb') || '0'),
    weeklyEmailTarget:  parseFloat(colText(item, 'numeric_mm4xt7bt') || '0'),
    weeklyLinkedIn:     parseFloat(colText(item, 'numeric_mm4xnzej') || '0'),
    weeklyProspects:    parseFloat(colText(item, 'numeric_mm4xce7f') || '0'),
    weeklyConvos:       parseFloat(colText(item, 'numeric_mm4xvdy5') || '0'),
  };
}

// ── Qualified Meetings ────────────────────────────────────────────
// month: "YYYY-MM" — server-side filter on Qualified Date (date_mm4wkg8g).
// Returns every region: the region filter is applied client-side after
// attribution (utils/meetingAttribution), because a lead with a blank Region
// column belongs to the region of the rep who booked it — filtering on the
// raw column here silently dropped those meetings from regional views.
export async function fetchQualifiedMeetings({ month }) {
  const startDate = `${month}-01`;
  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  const endDate = `${month}-${String(lastDay).padStart(2, '0')}`;

  const rules = [
    `{ column_id: "${MEETING_COLS.QUALIFIED}", compare_value: ["${startDate}"], operator: greater_than_or_equals }`,
    `{ column_id: "${MEETING_COLS.QUALIFIED}", compare_value: ["${endDate}"],   operator: lower_than_or_equal }`,
  ];

  const LEAD_FIELDS = `
    id name created_at updated_at
    column_values(ids: [${Object.values(MEETING_COLS).map(c => `"${c}"`).join(', ')}]) {
      id text value
    }
  `;

  const first = await gql(`
    query {
      boards(ids: ["${BOARDS.LEADS}"]) {
        items_page(limit: 500, query_params: { rules: [${rules.join(', ')}] }) {
          cursor
          items { ${LEAD_FIELDS} }
        }
      }
    }
  `);

  let allItems = first.boards[0]?.items_page?.items ?? [];
  let cursor   = first.boards[0]?.items_page?.cursor ?? null;

  let pages = 0;
  while (cursor && pages < 20) {
    const next = await gql(`
      query {
        next_items_page(limit: 500, cursor: "${cursor}") {
          cursor
          items { ${LEAD_FIELDS} }
        }
      }
    `);
    allItems = [...allItems, ...(next.next_items_page?.items ?? [])];
    cursor = next.next_items_page?.cursor ?? null;
    pages++;
  }

  return allItems.filter(isQualifyingMeeting);
}

// ── Leads with a meeting date ─────────────────────────────────────
// Every lead with MB Date set, for the "booked" (created in period + has a
// meeting date) and "sitting" (meeting date in period) metrics. One query
// covers both, for any week or month, and the set is small because a lead
// only lands here once someone fills in its meeting date.
export async function fetchLeadsWithMeetingDate() {
  const LEAD_FIELDS = `
    id name created_at updated_at
    column_values(ids: [${Object.values(MEETING_COLS).map(c => `"${c}"`).join(', ')}]) {
      id text value
    }
  `;
  const rule = `{ column_id: "${MEETING_COLS.MEETING_DATE}", compare_value: [], operator: is_not_empty }`;

  const first = await gql(`
    query {
      boards(ids: ["${BOARDS.LEADS}"]) {
        items_page(limit: 500, query_params: { rules: [${rule}] }) {
          cursor
          items { ${LEAD_FIELDS} }
        }
      }
    }
  `);

  let allItems = first.boards[0]?.items_page?.items ?? [];
  let cursor   = first.boards[0]?.items_page?.cursor ?? null;

  let pages = 0;
  while (cursor && pages < 20) {
    const next = await gql(`
      query {
        next_items_page(limit: 500, cursor: "${cursor}") {
          cursor
          items { ${LEAD_FIELDS} }
        }
      }
    `);
    allItems = [...allItems, ...(next.next_items_page?.items ?? [])];
    cursor = next.next_items_page?.cursor ?? null;
    pages++;
  }

  // Same channel rule as qualified meetings: monday.com-sourced leads aren't SDR-generated
  return allItems.filter(item => !EXCLUDED_CHANNELS.has(colText(item, MEETING_COLS.CHANNEL)));
}

// ── Aircall calls (outbound, date-range filtered) ─────────────────
// startDate / endDate: "YYYY-MM-DD" strings (Monday API date column format)
export async function fetchAircallCalls({ startDate, endDate }) {
  const rules = [];
  if (startDate) rules.push(`{ column_id: "date_mm19a9qc", compare_value: ["${startDate}"], operator: greater_than_or_equals }`);
  if (endDate)   rules.push(`{ column_id: "date_mm19a9qc", compare_value: ["${endDate}"],   operator: lower_than_or_equal }`);

  const qp = rules.length ? `query_params: { rules: [${rules.join(', ')}] }` : '';

  const CALL_FIELDS = `
    id name
    column_values(ids: [
      "date_mm19a9qc",
      "date_mm19jrq",
      "date_mm19artx",
      "text_mm195peh",
      "text_mm19p3gx",
      "multiple_person_mm2cff2x",
      "link_mm19c866",
      "tag_mm193gqc"
    ]) { id text value }
  `;

  // First page
  const first = await gql(`
    query {
      boards(ids: ["${BOARDS.AIRCALL}"]) {
        items_page(limit: 500, ${qp}) {
          cursor
          items { ${CALL_FIELDS} }
        }
      }
    }
  `);

  let allItems = first.boards[0]?.items_page?.items ?? [];
  let cursor   = first.boards[0]?.items_page?.cursor ?? null;

  // Paginate if needed (cap at 4 extra pages = 2500 total items)
  let pages = 0;
  while (cursor && pages < 20) {
    const next = await gql(`
      query {
        next_items_page(limit: 500, cursor: "${cursor}") {
          cursor
          items { ${CALL_FIELDS} }
        }
      }
    `);
    allItems = [...allItems, ...(next.next_items_page?.items ?? [])];
    cursor = next.next_items_page?.cursor ?? null;
    pages++;
  }

  return allItems.filter(item => {
    const direction = item.column_values?.find(c => c.id === 'text_mm195peh')?.text?.toLowerCase();
    return direction === 'outbound';
  });
}

// ── Opportunities ─────────────────────────────────────────────────
// Explicit ids — the Opportunities board carries many more formula/mirror
// columns than this. Querying `column_values` unfiltered forces monday to
// compute `display_value` for every one of them on every item across every
// paginated page, which blows past monday's per-minute rate limit for that
// field (FIELD_MINUTE_RATE_LIMIT_EXCEEDED). Only two columns here are
// formulas (PS_VALUE_USD, HOURLY_RATE) — keep this list to what the
// Pipeline list and OpportunityDetailPanel actually read. HOURLY_RATE is
// deliberately left out: only the detail panel shows it, and the panel
// already refetches it for the one item being opened, so computing it for
// every item on the board was pure overhead on the bulk load.
const OPPORTUNITY_FIELD_IDS = [
  'color_mkz28c27',   // STAGE
  'color_mkz2atw5',   // TYPE_OF_DEAL
  'color_mkz2wqw4',   // ARR_SOURCE_TYPE
  'color_mkxerb02',   // REGION
  'color_mm4xexb2',   // TRANSACTION_CURRENCY
  'numeric_mm1j3hkq', // NET_ADDED_ARR
  'numeric_mm4x1a5e', // TOTAL_ACCOUNT_ARR
  'numeric_mkz3h4rp', // PS_VALUE_TXN
  'formula_mm5qaewe', // PS_VALUE_USD (formula)
  'color_mkzaet62',   // SOURCE
  'color_mm0gr7a7',   // REASON_LOST
  'dropdown_mkz4ve72', // INDUSTRY
  'dropdown_mm1ad53y', // USE_CASE
  'dropdown_mm1akj8y', // DEPARTMENTS
  'dropdown_mm4xjwjm', // PRODUCTS
  'color_mm01sykt',   // SF_REGISTRATION
  'dropdown_mm7gk2vd', // MONDAY_REP
  'deal_expected_close_date',
  'deal_close_date',
  'deal_creation_date',
  'deal_owner',            // BIZDEV
  'multiple_person_mm4xadea', // SDR
  'numeric_mm5pgbax', // WIN_PROBABILITY
  'color_mm5phjr9',   // FORECAST_CATEGORY
  'numeric_mm4xe0qv', // HOURS_ACQUIRED
  'text_mkz2m8qz',    // NEXT_STEP
  'date_mkz2b26d',    // NEXT_STEP_DATE
  'color_mm3hgc8e',   // DISCOVERY_STATUS
  'color_mkza93q9',   // CONVERSION_ACTIVITY
  'multiple_person_mm1cxqfr', // IC_CSM
  'color_mkz4dtzp',   // ARR_LENGTH
  'color_mm59ttnd',   // CALCULATE_TRIGGER
  'connect_boards31', // ACCOUNT
  'text8',            // COMPANY
  'color_mm4x2xm1',   // PAYMENT_TERMS
  'board_relation_mm5h61mf', // UK event (REL.OPP_EVENT)
];

// ── Opportunities board cache ─────────────────────────────────────
// The whole board is always fetched (region is filtered client-side), so
// Scoreboard, Pipeline and My Work all share one copy instead of each
// re-paginating 1000+ items on every mount, tab switch and region change.
//   - In memory: reused while younger than OPP_CACHE_TTL_MS; concurrent
//     callers share one in-flight request.
//   - In IndexedDB: the last snapshot survives a reload, so the Pipeline can
//     paint it immediately and revalidate in the background.
// Mutations below patch or invalidate it so edits don't disappear on the
// next tab switch.
const OPP_CACHE_TTL_MS = 2 * 60 * 1000;
const OPP_SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// Keyed on the field list so a column change never paints a snapshot that's
// missing a field the UI now expects.
const OPP_SNAPSHOT_KEY = `opportunities:${OPPORTUNITY_FIELD_IDS.join(',')}`;

let _oppCache = null;    // { items, fetchedAt, stale }
let _oppInFlight = null; // Promise<{ items, fetchedAt }>

function filterByRegion(items, region) {
  if (!region || region === 'All') return items;
  return items.filter(item => colText(item, 'color_mkxerb02') === region);
}

function setOppCache(items, fetchedAt, stale = false) {
  _oppCache = { items, fetchedAt, stale };
  idbSet(OPP_SNAPSHOT_KEY, { items, fetchedAt });
}

function loadOpportunityBoard() {
  if (!_oppInFlight) {
    _oppInFlight = paginateBoard(BOARDS.OPPORTUNITIES, `
      id
      name
      created_at
      updated_at
      column_values(ids: ${JSON.stringify(OPPORTUNITY_FIELD_IDS)}) {
        id
        text
        value
        ... on FormulaValue { display_value }
        ${REL_FRAGMENT}
      }
    `)
      .then(items => { setOppCache(items, Date.now()); return _oppCache; })
      .finally(() => { _oppInFlight = null; });
  }
  return _oppInFlight;
}

// maxAgeMs: 0 forces a network refetch (the Pipeline's Refresh button).
export async function fetchOpportunitySnapshot({ region, maxAgeMs = OPP_CACHE_TTL_MS } = {}) {
  const fresh = _oppCache && !_oppCache.stale && Date.now() - _oppCache.fetchedAt < maxAgeMs
    ? _oppCache
    : await loadOpportunityBoard();
  return { items: filterByRegion(fresh.items, region), fetchedAt: fresh.fetchedAt };
}

export async function fetchOpportunities({ region, maxAgeMs } = {}) {
  return (await fetchOpportunitySnapshot({ region, maxAgeMs })).items;
}

// Whatever is already on hand — memory first, then the persisted snapshot —
// without touching the network. Resolves null when there's nothing usable.
export async function peekCachedOpportunities({ region } = {}) {
  let snap = _oppCache;
  if (!snap) {
    const stored = await idbGet(OPP_SNAPSHOT_KEY);
    if (!stored?.items || Date.now() - stored.fetchedAt > OPP_SNAPSHOT_MAX_AGE_MS) return null;
    // A network load may have landed while IndexedDB was being read.
    if (!_oppCache) _oppCache = { ...stored, stale: true }; // usable, but always revalidated
    snap = _oppCache;
  }
  return { items: filterByRegion(snap.items, region), fetchedAt: snap.fetchedAt };
}

// Replace one item's column_values (and name) in the shared cache, e.g. after
// a save or a formula refetch in the detail panel.
export function patchCachedOpportunity(itemId, { column_values, name } = {}) {
  if (!_oppCache) return;
  const items = _oppCache.items.map(o => (o.id === itemId
    ? { ...o, ...(column_values ? { column_values } : {}), ...(name !== undefined ? { name } : {}) }
    : o));
  setOppCache(items, _oppCache.fetchedAt, _oppCache.stale);
}

// Mark the cache stale without dropping it — the next view still paints it
// instantly but refetches in the background.
function invalidateOpportunityCache() {
  if (_oppCache) _oppCache = { ..._oppCache, stale: true };
}

// ── Tiny IndexedDB key/value store ────────────────────────────────
// Best-effort only: storage can be unavailable (private mode, blocked
// third-party storage inside the monday iframe), in which case every call
// quietly resolves to nothing and the app just behaves as before.
let _idb = null;
function idbOpen() {
  if (!_idb) {
    _idb = new Promise((resolve, reject) => {
      const req = indexedDB.open('sdr-os-cache', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch(() => null);
  }
  return _idb;
}

export async function idbGet(key) {
  try {
    const db = await idbOpen();
    if (!db) return null;
    return await new Promise(resolve => {
      const req = db.transaction('kv').objectStore('kv').get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
  } catch { return null; }
}

export async function idbSet(key, value) {
  try {
    const db = await idbOpen();
    if (!db) return;
    const tx = db.transaction('kv', 'readwrite');
    const store = tx.objectStore('kv');
    // Drop snapshots written under an older field list.
    const keysReq = store.getAllKeys();
    keysReq.onsuccess = () => {
      keysReq.result
        .filter(k => typeof k === 'string' && k.startsWith('opportunities:') && k !== key)
        .forEach(k => store.delete(k));
    };
    store.put(value, key);
  } catch {}
}

// ── Short-lived memo for rarely-changing lookups ──────────────────
// Board schemas and the workspace user list are requested by nearly every
// page; share one in-flight request and reuse the result for a few minutes.
function memoizeAsync(fn, ttlMs) {
  const entries = new Map();
  return (...args) => {
    const key = JSON.stringify(args);
    const hit = entries.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.promise;
    const promise = fn(...args);
    entries.set(key, { promise, at: Date.now() });
    promise.catch(() => entries.delete(key));
    return promise;
  };
}

// columnValues must already be in Monday's per-column wire shape
// (e.g. { label: "X" } for status, { date: "YYYY-MM-DD" } for date,
// { personsAndTeams: [...] } for person, plain string for text/numeric).
// createLabelsIfMissing lets a dropdown value that isn't one of the column's
// labels yet (e.g. a new monday rep) be added to the column instead of rejected.
export async function createOpportunity(name, columnValues, { createLabelsIfMissing = false } = {}) {
  const cvJson = JSON.stringify(JSON.stringify(columnValues ?? {}));
  const data = await gql(`
    mutation {
      create_item(
        board_id: ${BOARDS.OPPORTUNITIES},
        item_name: ${JSON.stringify(name)},
        column_values: ${cvJson}${createLabelsIfMissing ? ',\n        create_labels_if_missing: true' : ''}
      ) {
        id
        name
        created_at
        updated_at
        column_values {
          id
          text
          value
          ... on FormulaValue { display_value }
        }
      }
    }
  `);
  if (_oppCache) setOppCache([data.create_item, ..._oppCache.items], _oppCache.fetchedAt, _oppCache.stale);
  return data.create_item;
}

// ── New prospects added in a date range ──────────────────────────
// Returns lightweight items: created_at + person column only.
// Paginates up to 2,500 items (5 pages × 500). New items are typically
// near the top of the default board sort so this should capture them.
export async function fetchNewProspects({ startDate, endDate }) {
  // Filtered server-side on the Creation log column. Previously this read the
  // first 2,500 items unfiltered and filtered by date in the browser, but the
  // board returns oldest first and has 8,000+ items, so the newest prospects —
  // the ones this count is about — were never read.
  const FIELDS = `
    id
    created_at
    column_values(ids: ["person"]) { id value }
  `;
  const items = await paginateQuery(BOARDS.PROSPECTS, FIELDS, `{ rules: [
    { column_id: "pulse_log_mm4e2db2", compare_value: ["${startDate}", "${endDate}"], operator: between }
  ] }`, 40);

  // Keep the exact UTC window check as a safety net on the server-side filter
  const start = new Date(startDate + 'T00:00:00Z');
  const end   = new Date(endDate   + 'T23:59:59Z');
  return items.filter(item => {
    if (!item.created_at) return false;
    const d = new Date(item.created_at);
    return d >= start && d <= end;
  });
}

// ── Workspace users (for owner filter dropdown) ───────────────────
export const fetchWorkspaceUsers = memoizeAsync(async () => {
  const data = await gql(`query { users(kind: non_guests) { id name email photo_thumb } }`);
  return data.users ?? [];
}, 10 * 60 * 1000);

// ── UK opportunity search (for event linking) ─────────────────────
// Uses column_id:"name" with contains_text — the correct Monday API approach.
// search_value is NOT a valid ItemsQuery field. UK filtered client-side
// because combining a status-column rule with contains_text via operator:and
// returns empty results in Monday's API.
export async function searchUKOpportunities(term) {
  if (!term || term.trim().length < 2) return [];
  const safe = term.replace(/["\n\r\\]/g, ' ').trim();
  const data = await gql(`
    query {
      boards(ids: ["${BOARDS.OPPORTUNITIES}"]) {
        items_page(limit: 50, query_params: {
          rules: [{ column_id: "name", compare_value: ["${safe}"], operator: contains_text }]
        }) {
          items {
            id name
            column_values(ids: ["color_mkxerb02"]) { id text }
          }
        }
      }
    }
  `);
  return (data.boards[0]?.items_page?.items ?? []).filter(item => {
    const region = item.column_values?.find(c => c.id === 'color_mkxerb02')?.text;
    return region === 'UK';
  });
}

// ── Event board column options ─────────────────────────────────────
// Works for both status columns (labels is a numeric-keyed object of strings)
// and dropdown columns (labels is an array of {id, name} objects).
export async function fetchEventColumnOptions(columnId) {
  const data = await gql(`
    query {
      boards(ids: ["${BOARDS.EVENTS}"]) {
        columns(ids: ["${columnId}"]) { settings_str }
      }
    }
  `);
  const settingsStr = data.boards[0]?.columns?.[0]?.settings_str;
  if (!settingsStr) return [];
  try {
    const s = JSON.parse(settingsStr);
    // Dropdown: labels is an array of {id, name}
    if (Array.isArray(s.labels)) {
      return s.labels.map(l => l.name).filter(Boolean);
    }
    // Status/color: labels is a numeric-keyed object of label strings
    if (s.labels && typeof s.labels === 'object') {
      return Object.values(s.labels).filter(l => l && typeof l === 'string' && l.trim());
    }
  } catch {}
  return [];
}

// ── Prospects (server-side filtered by person, then paginated) ────
// userId null = no person filter (all prospects — use with caution on 7k board)
const PROSPECT_FIELDS = `
  id name
  column_values(ids: [
    "status", "person", "text_mkw7ezh6", "color_mm4fna6",
    "date4", "date_mkwr8xcd", "numeric_mkwrtyh6", "numeric_mkwr3x6d",
    "text_mm4hbfhh", "text_mm441v8n", "email_mm14rb30", "text_mm09kzh1", "board_relation_mm7qczjc"
  ]) { id text value ${REL_FRAGMENT} }
`;

export async function fetchProspects({ userId }) {
  // Every prospect assigned to the user, filtered server-side and paged in
  // full (it used to return only the first 50). monday's people filter needs
  // the "person-<id>" form — a bare id silently matches nothing.
  if (!userId) return { items: [], cursor: null };
  const items = await paginateQuery(BOARDS.PROSPECTS, PROSPECT_FIELDS, `{ rules: [
    { column_id: "person", compare_value: ["person-${userId}"], operator: any_of }
  ] }`, 40);
  return { items, cursor: null };
}

// ── Item name lookup (used to resolve connected board column values) ─
// board_relation columns never populate `text` — only `value` with linkedPulseIds
export async function fetchItemNames(ids) {
  if (!ids || ids.length === 0) return [];
  const data = await gql(`
    query {
      items(ids: [${ids.map(String).join(', ')}]) {
        id
        name
      }
    }
  `);
  return data.items ?? [];
}

// Refetch a handful of columns for one item — used to poll for values that
// update asynchronously via monday automations/formulas (e.g. the FX
// Calculator recomputing Hourly Rate / PS Value (USD) after being triggered),
// since the app otherwise only has the board snapshot from initial load.
export async function fetchItemColumnValues(itemId, columnIds) {
  const idsStr = columnIds.map(id => `"${id}"`).join(', ');
  const data = await gql(`
    query {
      items(ids: [${itemId}]) {
        id
        column_values(ids: [${idsStr}]) {
          id
          text
          value
          ... on FormulaValue { display_value }
        }
      }
    }
  `);
  return data.items?.[0]?.column_values ?? [];
}

// ── Board column schema ───────────────────────────────────────────
// settings_str included so status columns can render their label options as a dropdown
export const fetchBoardColumns = memoizeAsync(async boardId => {
  const data = await gql(`
    query {
      boards(ids: ["${boardId}"]) {
        columns { id title type settings_str }
      }
    }
  `);
  return data.boards[0]?.columns ?? [];
}, 10 * 60 * 1000);

// change_simple_column_value was deprecated in newer Monday API versions.
// Use change_column_value for everything — the value format depends on column type.
const PEOPLE_COL_KEYS = new Set(['sdr', 'bizdev']);

export async function updateOpportunityColumn(itemId, columnId, value, fieldKey, columnType) {
  let innerJson;

  if (PEOPLE_COL_KEYS.has(fieldKey)) {
    // People: {"personsAndTeams":[{"id":123,"kind":"person"}]}
    innerJson = JSON.stringify({ personsAndTeams: [{ id: parseInt(value, 10), kind: 'person' }] });
  } else if (columnType === 'color' || columnType === 'status') {
    // Status: {"label":"On hold"}
    innerJson = JSON.stringify({ label: String(value) });
  } else if (columnType === 'date') {
    // Date: {"date":"2026-07-03"}
    innerJson = JSON.stringify({ date: String(value) });
  } else {
    // Numbers, text: the column's JSON value IS the plain string itself, so it
    // must still be JSON-encoded (quoted) — a bare unquoted string isn't valid JSON.
    innerJson = JSON.stringify(String(value));
  }

  // change_column_value value: JSON! expects a JSON-encoded string literal in the query
  const gqlVal = JSON.stringify(innerJson);

  const data = await gql(`
    mutation {
      change_column_value(
        board_id: ${BOARDS.OPPORTUNITIES},
        item_id: ${itemId},
        column_id: "${columnId}",
        value: ${gqlVal}
      ) { id }
    }
  `);
  invalidateOpportunityCache();
  return data.change_column_value;
}

// ── Events board ──────────────────────────────────────────────────
const EVENT_COLUMN_IDS = `
    "timerange_mm5hahhc",
    "multiple_person_mm5hnbf2",
    "color_mm5g1ye5",
    "color_mm5hm4ye",
    "color_mm5g6xz0",
    "color_mm5h7kxk",
    "text_mm5gwa0a",
    "dropdown_mm5g237s",
    "text_mm5gf376",
    "text_mm5gj1xb",
    "link_mm5gn10g",
    "${EVENT_ACTUAL_SPEND}"
`;

// Used by mutations — board_relation excluded because change_multiple_column_values
// returns it as null; callers merge the links they just wrote into local state.
const EVENT_FIELDS = `
  id name
  column_values(ids: [${EVENT_COLUMN_IDS}]) { id text value }
`;

const EVENT_FETCH_FIELDS = `
  id name
  column_values(ids: [${EVENT_COLUMN_IDS}, "${REL.EVENT_LEADS}", "${REL.EVENT_OPPS}"]) {
    id text value ${REL_FRAGMENT}
  }
`;

function parseEventItem(item) {
  const col  = id => item.column_values?.find(c => c.id === id);
  const text = id => col(id)?.text ?? '';
  const json = id => { try { return JSON.parse(col(id)?.value || 'null'); } catch { return null; } };
  const range  = json('timerange_mm5hahhc');
  const people = json('multiple_person_mm5hnbf2');
  const link   = json('link_mm5gn10g');
  return {
    id:                   item.id,
    name:                 item.name,
    startDate:            range?.from ?? null,
    endDate:              range?.to   ?? null,
    location:             text('text_mm5gwa0a'),
    attendOrHostText:     text('color_mm5g1ye5'),
    eventTypeText:        text('color_mm5hm4ye'),
    bookingStatusText:    text('color_mm5g6xz0'),
    scaleText:            text('color_mm5h7kxk'),
    sector:               text('dropdown_mm5g237s'),
    visitorCost:          text('text_mm5gf376'),
    standCost:            text('text_mm5gj1xb'),
    website:              link?.url ?? text('link_mm5gn10g'),
    actualSpend:          text(EVENT_ACTUAL_SPEND),
    attendeeIds:          (people?.personsAndTeams ?? []).map(p => String(p.id)),
    // Populated by fetchEvents; mutation responses omit them, so callers merge
    // in the links they just wrote.
    linkedOpportunityIds: relIds(item, REL.EVENT_OPPS),
    linkedLeadIds:        relIds(item, REL.EVENT_LEADS),
  };
}

export async function fetchEvents() {
  const items = await paginateBoard(BOARDS.EVENTS, EVENT_FETCH_FIELDS);
  return items.map(parseEventItem);
}

// Same list, shared for 5 minutes — for the Event pickers in sidebars, which
// only need names and dates and shouldn't refetch on every record opened.
export const fetchEventsCached = memoizeAsync(() => fetchEvents(), 5 * 60 * 1000);

// ── Event attribution report ──────────────────────────────────────
// Pulls only what's attached to an event, never whole boards:
//   1. every event (with its lead + opp links)
//   2. every lead whose event column is set
//   3. every opportunity whose event column is set
//   4. every opportunity reached through (1)-(3), including the ones a linked
//      lead converted into, fetched by id with the fields reporting needs
// plus two small data-quality lists: event-sourced leads/opps with no event.
const REPORT_LEAD_FIELDS = `
  id name created_at
  column_values(ids: [
    "${LEAD_COLS.STATUS}", "${LEAD_COLS.COMPANY}", "${LEAD_COLS.SOURCE}", "${LEAD_COLS.CONVERSION}",
    "${LEAD_COLS.SDR}", "${LEAD_COLS.REGION}", "date_mm4wkg8g", "${REL.LEAD_EVENT}", "${REL.LEAD_OPPS}"
  ]) { id text value ${REL_FRAGMENT} }
`;

const REPORT_OPP_FIELDS = `
  id name created_at updated_at
  column_values(ids: ${JSON.stringify([...new Set([...OPPORTUNITY_FIELD_IDS, 'numeric_mm5qaeda', REL.OPP_EVENT, REL.OPP_LEADS])])}) {
    id text value
    ... on FormulaValue { display_value }
    ${REL_FRAGMENT}
  }
`;

// Resolves a status label to its index — status rules filter by index, not text.
async function statusIndex(boardId, columnId, label) {
  const data = await gql(`query { boards(ids: ["${boardId}"]) { columns(ids: ["${columnId}"]) { settings_str } } }`);
  try {
    const labels = JSON.parse(data.boards[0]?.columns?.[0]?.settings_str ?? '{}').labels ?? {};
    const hit = Object.entries(labels).find(([, l]) => l === label);
    return hit ? Number(hit[0]) : null;
  } catch { return null; }
}

async function fetchUnlinkedEventSourced(boardId, sourceCol, eventCol, fields) {
  const idx = await statusIndex(boardId, sourceCol, 'Events/Conferences');
  if (idx === null) return [];
  return paginateQuery(boardId, fields, `{ rules: [
    { column_id: "${sourceCol}", compare_value: [${idx}], operator: any_of },
    { column_id: "${eventCol}", compare_value: [], operator: is_empty }
  ], operator: and }`, 2);
}

export async function fetchEventReport() {
  const [events, leads, directOpps, unlinkedLeads, unlinkedOpps] = await Promise.all([
    fetchEvents(),
    paginateQuery(BOARDS.LEADS, REPORT_LEAD_FIELDS,
      `{ rules: [{ column_id: "${REL.LEAD_EVENT}", compare_value: [], operator: is_not_empty }] }`),
    paginateQuery(BOARDS.OPPORTUNITIES, `id ${`column_values(ids: ["${REL.OPP_EVENT}"]) { id ${REL_FRAGMENT} }`}`,
      `{ rules: [{ column_id: "${REL.OPP_EVENT}", compare_value: [], operator: is_not_empty }] }`),
    fetchUnlinkedEventSourced(BOARDS.LEADS, LEAD_COLS.SOURCE, REL.LEAD_EVENT, REPORT_LEAD_FIELDS).catch(() => []),
    fetchUnlinkedEventSourced(BOARDS.OPPORTUNITIES, 'color_mkzaet62', REL.OPP_EVENT, REPORT_OPP_FIELDS).catch(() => []),
  ]);

  // Leads linked only from the event side (shouldn't happen with a two-way
  // column, but cheap insurance) are fetched by id.
  const leadIdSet = new Set(leads.map(l => l.id));
  const missingLeadIds = events.flatMap(e => e.linkedLeadIds).filter(id => !leadIdSet.has(id));
  const extraLeads = missingLeadIds.length ? await fetchItemsByIds(missingLeadIds, REPORT_LEAD_FIELDS) : [];
  const allLeads = [...leads, ...extraLeads];

  const oppIds = [
    ...directOpps.map(o => o.id),
    ...events.flatMap(e => e.linkedOpportunityIds),
    ...allLeads.flatMap(l => relIds(l, REL.LEAD_OPPS)),
  ];
  const opportunities = oppIds.length ? await fetchItemsByIds(oppIds, REPORT_OPP_FIELDS) : [];

  return { events, leads: allLeads, opportunities, unlinkedLeads, unlinkedOpps };
}

const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];

function sortableMonthLabel(dateStr) {
  if (!dateStr) return null;
  const [y, m] = dateStr.split('-').map(Number);
  if (!y || !m) return null;
  return `${y} ${String(m).padStart(2, '0')} - ${MONTH_NAMES[m - 1]}`;
}

function buildEventColumnValues(form) {
  const cv = {};
  if (form.startDate && form.endDate) {
    cv['timerange_mm5hahhc'] = { from: form.startDate, to: form.endDate };
  } else if (form.startDate) {
    cv['timerange_mm5hahhc'] = { from: form.startDate, to: form.startDate };
  }
  const monthLabel = sortableMonthLabel(form.startDate);
  if (monthLabel) cv['dropdown_mm5h62kd'] = { labels: [monthLabel] };
  if (form.attendeeIds?.length) {
    cv['multiple_person_mm5hnbf2'] = {
      personsAndTeams: form.attendeeIds.map(id => ({ id: parseInt(id, 10), kind: 'person' })),
    };
  } else {
    cv['multiple_person_mm5hnbf2'] = { personsAndTeams: [] };
  }
  if (form.attendOrHost)  cv['color_mm5g1ye5']   = { label: form.attendOrHost };
  if (form.eventType)     cv['color_mm5hm4ye']   = { label: form.eventType };
  if (form.bookingStatus) cv['color_mm5g6xz0']   = { label: form.bookingStatus };
  if (form.scale)         cv['color_mm5h7kxk']   = { label: form.scale };
  cv['text_mm5gwa0a'] = form.location  ?? '';
  cv['text_mm5gf376'] = form.visitorCost ?? '';
  cv['text_mm5gj1xb'] = form.standCost   ?? '';
  if (form.sector)   cv['dropdown_mm5g237s'] = { labels: [form.sector] };
  if (form.website)  cv['link_mm5gn10g']    = { url: form.website, text: form.website };
  if (form.actualSpend !== undefined) cv[EVENT_ACTUAL_SPEND] = buildColumnValue('numbers', form.actualSpend);
  // board_relation is intentionally excluded — change_multiple_column_values silently
  // ignores it. Use linkEventOpportunities() separately after the main mutation.
  return cv;
}

// board_relation columns are silently ignored by change_multiple_column_values,
// so the direct opportunity links go through setRelation. An empty list clears
// the column (previously it returned early, so removing the last opp did nothing).
async function linkEventOpportunities(itemId, opportunityIds) {
  await setRelation(BOARDS.EVENTS, itemId, REL.EVENT_OPPS, opportunityIds ?? []);
}

export async function createEvent(form) {
  const cvJson = JSON.stringify(JSON.stringify(buildEventColumnValues(form)));
  const data = await gql(`
    mutation {
      create_item(
        board_id: ${BOARDS.EVENTS},
        group_id: "group_mm5ghera",
        item_name: ${JSON.stringify(form.name)},
        column_values: ${cvJson}
      ) { ${EVENT_FIELDS} }
    }
  `);
  const created = parseEventItem(data.create_item);
  if (form.linkedOpportunityIds?.length) {
    await linkEventOpportunities(created.id, form.linkedOpportunityIds);
  }
  return created;
}

export async function updateEvent(itemId, form) {
  // name is included in column_values for updates — Monday API supports "name" as a column key
  const cv = { name: form.name, ...buildEventColumnValues(form) };
  const cvJson = JSON.stringify(JSON.stringify(cv));
  const data = await gql(`
    mutation {
      change_multiple_column_values(
        board_id: ${BOARDS.EVENTS},
        item_id: ${itemId},
        column_values: ${cvJson}
      ) { ${EVENT_FIELDS} }
    }
  `);
  if (form.linkedOpportunityIds !== undefined) {
    await linkEventOpportunities(itemId, form.linkedOpportunityIds);
  }
  return { ...parseEventItem(data.change_multiple_column_values), name: form.name };
}

// ── Mutations ─────────────────────────────────────────────────────
export async function updateItemStatus(boardId, itemId, columnId, statusLabel) {
  const data = await gql(`
    mutation {
      change_simple_column_value(
        board_id: "${boardId}",
        item_id: "${itemId}",
        column_id: "${columnId}",
        value: "${statusLabel}"
      ) { id }
    }
  `);
  return data.change_simple_column_value;
}

// Keep old name for any existing callers
export const fetchProspectsByOwner = fetchProspects;

// ── All leads (for My Work — client-side user filter) ─────────────
// Fetches only the columns needed for display and person-matching so
// we don't pull every column's full JSON blob for 1,000+ lead items.
export async function fetchAllLeads({ userId } = {}) {
  // Only leads where the user is the SDR or the Bizdev, filtered server-side
  // and paged in full. This used to read the first 1,200 leads of the whole
  // board and filter in the browser; the board returns oldest first and has
  // 2,000+ leads, so every recent lead (e.g. anything created this month)
  // silently never appeared in My Work.
  // Event, source, conversion and the lead's opportunities feed the sidebar's
  // Event field (and its write-through to converted opportunities).
  const FIELDS = `
    id name updated_at
    column_values(ids: [
      "lead_status", "color_mkz4y1yv", "multiple_person_mm2bjm2z", "lead_owner", "lead_company", "lead_email", "date_mm45gm2e",
      "date_mm7qvv38", "${LEAD_COLS.SOURCE}", "${LEAD_COLS.CONVERSION}", "${REL.LEAD_EVENT}", "${REL.LEAD_OPPS}"
    ]) { id text value ${REL_FRAGMENT} }
  `;
  if (!userId) return [];
  return paginateQuery(BOARDS.LEADS, FIELDS, `{ rules: [
    { column_id: "multiple_person_mm2bjm2z", compare_value: ["person-${userId}"], operator: any_of },
    { column_id: "lead_owner", compare_value: ["person-${userId}"], operator: any_of }
  ], operator: or }`, 40);
}

// Builds the per-column value structure change_multiple_column_values (and, once
// JSON-encoded, change_column_value) expects for a given column type. Blank
// values are mapped to `null` rather than an empty string/object — monday's API
// silently coerces "" to 0 on numbers columns and rejects "" as an invalid date
// structure, so clearing a field has to go through `null` for those two types.
export function buildColumnValue(type, value) {
  const isEmpty = value === undefined || value === null || String(value).trim() === '';
  if (type === 'multiple-person' || type === 'person') {
    return isEmpty ? null : { personsAndTeams: [{ id: parseInt(value, 10), kind: 'person' }] };
  } else if (type === 'color' || type === 'status') {
    return isEmpty ? null : { label: String(value) };
  } else if (type === 'dropdown') {
    // A list of label names (multi-select) or one name
    if (Array.isArray(value)) return value.length ? { labels: value.map(String) } : null;
    return isEmpty ? null : { labels: [String(value)] };
  } else if (type === 'date') {
    return isEmpty ? null : { date: String(value) };
  } else if (type === 'numbers') {
    return isEmpty ? null : String(value);
  } else if (type === 'email') {
    return isEmpty ? null : { email: String(value).trim(), text: String(value).trim() };
  }
  return String(value ?? '');
}

// ── Generic column mutation (any board) ──────────────────────────
// Used by the My Work detail panel to save edits across all boards.
export async function updateItemColumnValue(boardId, itemId, columnId, value, columnType) {
  const gqlVal = JSON.stringify(JSON.stringify(buildColumnValue(columnType, value)));

  const data = await gql(`
    mutation {
      change_column_value(
        board_id: ${boardId},
        item_id: ${itemId},
        column_id: "${columnId}",
        value: ${gqlVal}
      ) { id }
    }
  `);
  if (String(boardId) === BOARDS.OPPORTUNITIES) invalidateOpportunityCache();
  return data.change_column_value;
}

// ── Multi-column mutation (any board) ─────────────────────────────
// Saves several columns in one atomic call — if monday rejects any single
// value, NONE of them are applied, so the app's local state and the board
// never end up half-saved the way sequential change_column_value calls could
// leave them. Also returns the item's fresh column_values (with the
// FormulaValue fragment) so callers don't need a separate refetch to pick up
// recalculated formula columns (e.g. Hourly Rate / PS Value (USD)).
// createLabelsIfMissing: see createOpportunity.
export async function updateItemColumns(boardId, itemId, columnValues, { createLabelsIfMissing = false } = {}) {
  const cvJson = JSON.stringify(JSON.stringify(columnValues));
  const data = await gql(`
    mutation {
      change_multiple_column_values(
        board_id: ${boardId},
        item_id: ${itemId},
        column_values: ${cvJson}${createLabelsIfMissing ? ',\n        create_labels_if_missing: true' : ''}
      ) {
        id
        name
        column_values {
          id
          text
          value
          ... on FormulaValue { display_value }
        }
      }
    }
  `);
  if (String(boardId) === BOARDS.OPPORTUNITIES) {
    const updated = data.change_multiple_column_values;
    patchCachedOpportunity(String(updated.id), { column_values: updated.column_values, name: updated.name });
  }
  return data.change_multiple_column_values;
}

// ── Missing data (UK leads + open UK opportunities) ───────────────
// Only the columns the missing-data rules check (see utils/missingData.js),
// filtered server-side so closed deals and other regions never load.
const MISSING_OPP_FIELDS = `
  id name updated_at
  column_values(ids: [
    "color_mkz28c27", "color_mkz2atw5", "color_mkxerb02", "color_mm4xexb2",
    "numeric_mm1j3hkq", "numeric_mkz3h4rp", "color_mkzaet62", "color_mkza93q9",
    "deal_expected_close_date", "deal_owner", "numeric_mm5pgbax", "color_mm5phjr9",
    "text_mkz2m8qz", "date_mkz2b26d", "deal_contact", "email", "text8",
    "color_mkz2wqw4", "color_mm01sykt", "dropdown_mkz4ve72", "dropdown_mm1ad53y", "dropdown_mm1akj8y", "dropdown_mm4xjwjm"
  ]) { id text value ${REL_FRAGMENT} }
`;

const MISSING_LEAD_FIELDS = `
  id name created_at updated_at
  column_values(ids: [
    "${LEAD_COLS.STATUS}", "${LEAD_COLS.COMPANY}", "${LEAD_COLS.EMAIL}", "${LEAD_COLS.SDR}",
    "${LEAD_COLS.BIZDEV}", "${LEAD_COLS.SOURCE}", "${LEAD_COLS.CONVERSION}",
    "${LEAD_COLS.REGION}", "date_mm45gm2e"
  ]) { id text value }
`;

const MISSING_PROSPECT_FIELDS = `
  id name
  column_values(ids: [
    "status", "person", "text_mkw7ezh6", "email_mm14rb30", "phone_mm1t253", "text_mm4hkx37", "color_mm4fna6"
  ]) { id text value }
`;

export async function fetchMissingDataCandidates() {
  const [prospectUK, newProspect, notRelevant, oppUK, won, lost, leadUK] = await Promise.all([
    statusIndex(BOARDS.PROSPECTS, 'color_mm4fna6', 'UK'),
    statusIndex(BOARDS.PROSPECTS, 'status', 'New Prospect'),
    statusIndex(BOARDS.PROSPECTS, 'status', 'Not Relevant'),
    statusIndex(BOARDS.OPPORTUNITIES, 'color_mkxerb02', 'UK'),
    statusIndex(BOARDS.OPPORTUNITIES, 'color_mkz28c27', 'Won'),
    statusIndex(BOARDS.OPPORTUNITIES, 'color_mkz28c27', 'Lost'),
    statusIndex(BOARDS.LEADS, LEAD_COLS.REGION, 'UK'),
  ]);
  if ([prospectUK, newProspect, notRelevant, oppUK, won, lost, leadUK].includes(null)) {
    throw new Error('Could not resolve the status labels the missing-data rules filter on');
  }
  const [prospects, opportunities, leads] = await Promise.all([
    paginateQuery(BOARDS.PROSPECTS, MISSING_PROSPECT_FIELDS, `{ rules: [
      { column_id: "color_mm4fna6", compare_value: [${prospectUK}], operator: any_of },
      { column_id: "status", compare_value: [${newProspect}, ${notRelevant}], operator: not_any_of }
    ], operator: and }`, 20),
    paginateQuery(BOARDS.OPPORTUNITIES, MISSING_OPP_FIELDS, `{ rules: [
      { column_id: "color_mkxerb02", compare_value: [${oppUK}], operator: any_of },
      { column_id: "color_mkz28c27", compare_value: [${won}, ${lost}], operator: not_any_of }
    ], operator: and }`, 20),
    paginateQuery(BOARDS.LEADS, MISSING_LEAD_FIELDS, `{ rules: [
      { column_id: "${LEAD_COLS.REGION}", compare_value: [${leadUK}], operator: any_of }
    ] }`, 20),
  ]);
  return { prospects, opportunities, leads };
}

// Short-lived shared copy for the nav badge, so counting does not re-read four boards on every tab
// switch. The Missing Data tab itself still reads fresh, so it never shows already-fixed items.
let _missingCache = null;
export function fetchMissingDataCounted({ maxAgeMs = 3 * 60 * 1000 } = {}) {
  if (_missingCache && Date.now() - _missingCache.at < maxAgeMs) return _missingCache.promise;
  const promise = fetchMissingDataCandidates();
  _missingCache = { at: Date.now(), promise };
  promise.catch(() => { _missingCache = null; });
  return promise;
}

// ── Generic item create (My Work "+ New" for leads and prospects) ──
// Returns the same shape the My Work lists hold, so the new item can be
// dropped straight into its list and opened in the sidebar.
export async function createItem(boardId, name, columnValues) {
  const data = await gql(`
    mutation {
      create_item(
        board_id: ${boardId},
        item_name: ${JSON.stringify(name)},
        column_values: ${JSON.stringify(JSON.stringify(columnValues ?? {}))}
      ) {
        id
        name
        created_at
        updated_at
        column_values { id text value }
      }
    }
  `);
  return data.create_item;
}

// ── Item updates (comments) ───────────────────────────────────────
// mentions_list — what makes an @mention send a real monday notification —
// only exists from API version 2025-07, so update calls use a newer version
// than the rest of the app.
const UPDATES_API_VERSION = '2026-01';

const UPDATE_FIELDS = `
  id body text_body created_at
  creator { id name photo_thumb }
  replies { id body text_body created_at creator { id name photo_thumb } }
`;

export async function fetchUpdates(itemId) {
  const data = await gql(`query { items(ids: [${itemId}]) { updates(limit: 30) { ${UPDATE_FIELDS} } } }`,
    { apiVersion: UPDATES_API_VERSION });
  return data.items?.[0]?.updates ?? [];
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Builds monday's update HTML from plain text, turning each "@Name" the user
// picked from the mention list into a proper user mention.
export function buildUpdateBody(text, mentions, accountSlug) {
  let html = escapeHtml(text);
  // Longest names first so "@Sam Fessey" wins over "@Sam"
  [...mentions].sort((a, b) => b.name.length - a.name.length).forEach(m => {
    const token = escapeHtml(`@${m.name}`);
    const link = `<a class="user_mention_editor router" href="https://${accountSlug}.monday.com/users/${m.id}" `
      + `data-mention-type="User" data-mention-id="${m.id}" target="_blank" rel="noopener noreferrer">${token}</a>`;
    html = html.split(token).join(link);
  });
  return html.split(/\n/).map(line => `<p>${line || '<br>'}</p>`).join('');
}

// Posts an update as the person using the app (via monday's own connection),
// so it shows under their name, then notifies everyone tagged.
//
// Tags are written inline in the body as monday mention links (as monday's
// own editor does). mentions_list is deliberately NOT used: monday appends a
// second copy of every tag to the end of the update when it's set, even if
// the person is already tagged in the text. Instead each tagged person gets a
// notification linking straight to the update.
//
// If the app isn't allowed to write as the user, falls back to the shared API
// token and states the real author at the top of the update.
async function asUserThenToken(query) {
  try {
    return { data: await gql(query, { forceBridge: true, apiVersion: UPDATES_API_VERSION }), viaFallback: false };
  } catch (e) {
    if (!DIRECT_TOKEN) throw e;
    return { data: await gql(query, { apiVersion: UPDATES_API_VERSION }), viaFallback: true };
  }
}

export async function createUpdate(itemId, { text, mentions = [], accountSlug, authorName, authorId, itemName, parentId }) {
  const uniq = [...new Map(mentions.map(m => [String(m.id), m])).values()];
  const target = parentId ? `parent_id: ${parentId}` : `item_id: ${itemId}`;
  const body = buildUpdateBody(text, uniq, accountSlug);
  const mutation = b => `mutation { create_update(${target}, body: ${JSON.stringify(b)}) { ${UPDATE_FIELDS} } }`;

  let result;
  try {
    const data = await gql(mutation(body), { forceBridge: true, apiVersion: UPDATES_API_VERSION });
    result = { update: data.create_update, viaFallback: false };
  } catch (e) {
    if (!DIRECT_TOKEN) throw e;
    const attributed = `<p><em>Posted by ${escapeHtml(authorName || 'a teammate')} from SDR OS</em></p>${body}`;
    const data = await gql(mutation(attributed), { apiVersion: UPDATES_API_VERSION });
    result = { update: data.create_update, viaFallback: true };
  }

  // monday returns the new update before its plain-text body is computed
  if (result.update && !result.update.text_body) result.update = { ...result.update, text_body: text };

  // Notify each tagged person (not the author), linking to the update itself
  const snippet = text.length > 120 ? `${text.slice(0, 117)}…` : text;
  const notifyText = `${authorName || 'Someone'} mentioned you${itemName ? ` on ${itemName}` : ''}: "${snippet}"`;
  const failed = [];
  for (const m of uniq) {
    if (authorId && String(m.id) === String(authorId)) continue;
    try {
      await asUserThenToken(`mutation { create_notification(user_id: ${Number(m.id)}, target_id: ${result.update.id}, target_type: Post, text: ${JSON.stringify(notifyText)}) { text } }`);
    } catch { failed.push(m.name); }
  }
  return { ...result, notifyFailed: failed };
}

// ── File upload (multipart) ───────────────────────────────────────
// add_file_to_column is the only way to attach a real file, and it needs a
// multipart POST to /v2/file. That only works with the direct personal token;
// through the SDK bridge it returns false so the caller can fall back to a link.
export async function uploadFileToColumn(itemId, columnId, blob, filename) {
  if (!DIRECT_TOKEN) return false;
  const form = new FormData();
  form.append('query', `mutation ($file: File!) { add_file_to_column(item_id: ${itemId}, column_id: "${columnId}", file: $file) { id } }`);
  form.append('variables[file]', blob, filename);
  const res = await fetch('https://api.monday.com/v2/file', {
    method: 'POST',
    headers: { Authorization: DIRECT_TOKEN, 'API-Version': DEFAULT_API_VERSION },
    body: form,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.errors?.length) throw new Error(JSON.stringify(json.errors ?? res.status).slice(0, 200));
  return true;
}
