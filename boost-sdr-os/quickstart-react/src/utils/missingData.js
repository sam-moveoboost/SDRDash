// ── Missing-data rules ────────────────────────────────────────────
// The single definition of "what must be filled in", used by the My Missing
// Data tab. The Friday reminder prompt mirrors these rules, so change both
// together. Scope is UK only.
//
// Prospects: UK prospects someone is working (Status not "New Prospect" or
//   "Not Relevant" — untouched imports would drown everything else).
//   Owner = SDR.
// Leads: UK leads that are still being worked, plus qualified leads created in
//   the last 90 days (their Company / Source feed Scoreboard credit).
//   Owner = SDR, or the Bizdev when no SDR is set.
// Opportunities: every open UK deal (Stage not Won/Lost). Owner = Bizdev.
//   Value: PS deals need PS Value and Transaction Currency; every other type
//   needs ARR in USD. While Type of Deal is empty the value is flagged as not
//   yet captured (a flag, not an extra missing field).
//   Won requirements: monday will not let a deal move to Won without SF
//   Registration, Industry, Use-Case, Departments, Products and ARR Source
//   Type (WON_REQUIRED). All but SF Registration are asked for on every open
//   deal so they are ready in advance; SF Registration is only asked for at
//   the moment the deal is moved to Won (wonGaps). ARR Source Type "Not Set"
//   counts as empty.
//   Passed dates: Expected Close Date or Next Step Date before today (UK time)
//   are flagged, except when Stage is Won, Lost or On hold. Until
//   PASSED_DATES_COUNT_FROM this is a warning only; from that date each passed
//   date counts as a field to fix (in the tab and the nav badge).
// Deliberately not checked (agreed as nice-to-have or automated): Industry on
// leads, Job Title, Unqualified reason, Qualified Date, Reason for lost, Actual Close
// Date, SDR on leads or opportunities.

import { LEAD_COLS } from '../api/monday';
import { ukToday } from './ukDate';

export const MISSING_BOARDS = { PROSPECT: 'prospect', LEAD: 'lead', OPP: 'opportunity' };

const PROSPECT_UNWORKED_STATUSES = new Set(['New Prospect', 'Not Relevant', '']);

const LEAD_CLOSED_STATUSES = new Set(['Duplicate', 'Lead Unqualified', 'Not Interested']);
const LEAD_QUALIFIED_STATUSES = new Set(['Qualified Opportunity', 'Qualifed Lead No Opp', 'Qualified']);
const QUALIFIED_LOOKBACK_DAYS = 90;

// The first UK day on which a passed date counts towards the missing totals
// and the nav badge. Before it, passed dates show as a warning only.
export const PASSED_DATES_COUNT_FROM = '2027-01-08';

const OPP_STAGE = 'color_mkz28c27';
// Stages where a date in the past is expected, so it is not flagged
const PASSED_DATE_EXEMPT_STAGES = new Set(['won', 'lost', 'on hold']);

// Field editors: type drives both the input and how the value is saved.
const F = {
  // Prospects
  prospectCompany: { id: 'text_mkw7ezh6',     label: 'Company',             type: 'text' },
  prospectEmail:   { id: 'email_mm14rb30',    label: 'Email (or a phone number)', type: 'email' },
  // Leads
  leadCompany:    { id: LEAD_COLS.COMPANY,    label: 'Company Name',        type: 'text' },
  leadEmail:      { id: LEAD_COLS.EMAIL,      label: 'Business Email',      type: 'email' },
  leadSource:     { id: LEAD_COLS.SOURCE,     label: 'Source',              type: 'status' },
  leadConversion: { id: LEAD_COLS.CONVERSION, label: 'Conversion Activity', type: 'status' },
  leadMbDate:     { id: 'date_mm45gm2e',      label: 'MB Date',             type: 'date' },
  // Opportunities
  closeDate:   { id: 'deal_expected_close_date', label: 'Expected Close Date', type: 'date' },
  forecast:    { id: 'color_mm5phjr9',  label: 'Forecast Category', type: 'status' },
  winProb:     { id: 'numeric_mm5pgbax', label: 'Win Probability %', type: 'numbers', hint: '0–100' },
  dealType:    { id: 'color_mkz2atw5',  label: 'Type of Deal',      type: 'status' },
  arrValue:    { id: 'numeric_mm1j3hkq', label: 'Client payment (ARR on SO) (USD)', type: 'numbers' },
  psValue:     { id: 'numeric_mkz3h4rp', label: 'PS Value (deal currency)', type: 'numbers' },
  currency:    { id: 'color_mm4xexb2',  label: 'Transaction Currency', type: 'status' },
  nextStep:    { id: 'text_mkz2m8qz',   label: 'Next Step',         type: 'text' },
  nextStepDate:{ id: 'date_mkz2b26d',   label: 'Next Step Date',    type: 'date' },
  contact:     { id: 'email',           label: "Main contact's email", type: 'email' },
  oppSource:   { id: 'color_mkzaet62',  label: 'Source',            type: 'status' },
  oppConversion:{ id: 'color_mkza93q9', label: 'Conversion Activity', type: 'status' },
  // Needed by monday to move a deal to Won
  sfRegistration: { id: 'color_mm01sykt',   label: 'SF Registration', type: 'status' },
  industry:       { id: 'dropdown_mkz4ve72', label: 'Industry',        type: 'dropdown' },
  useCase:        { id: 'dropdown_mm1ad53y', label: 'Use-Case',        type: 'dropdown' },
  departments:    { id: 'dropdown_mm1akj8y', label: 'Departments',     type: 'dropdown' },
  products:       { id: 'dropdown_mm4xjwjm', label: 'Products',        type: 'dropdown' },
  arrSource:      { id: 'color_mkz2wqw4',    label: 'ARR Source Type', type: 'status', emptyLabels: ['Not Set'] },
};

export const WON_STAGE = 'Won';
// What monday requires before a deal can move to Won, SF Registration first
export const WON_REQUIRED = [F.sfRegistration, F.industry, F.useCase, F.departments, F.products, F.arrSource];

// The opportunity fields the sidebar treats specially
export const OPP_FIELDS = {
  dealType: F.dealType, closeDate: F.closeDate, nextStepDate: F.nextStepDate,
  sfRegistration: F.sfRegistration, arrSource: F.arrSource,
};

function cv(item, id) {
  return item.column_values?.find(c => c.id === id);
}
function text(item, id) {
  const c = cv(item, id);
  return (c?.text || c?.display_value || '').trim();
}
function hasPeople(item, id) {
  try { return (JSON.parse(cv(item, id)?.value ?? '{}').personsAndTeams ?? []).length > 0; }
  catch { return false; }
}
export function peopleIds(item, id) {
  try { return (JSON.parse(cv(item, id)?.value ?? '{}').personsAndTeams ?? []).map(p => String(p.id)); }
  catch { return []; }
}
function filled(item, field) {
  if (field.type === 'multiple-person') return hasPeople(item, field.id);
  const t = text(item, field.id);
  return t !== '' && !(field.emptyLabels ?? []).includes(t);
}

// Whether a value typed or chosen in a panel (not saved yet) fills a field:
// a non-blank string or a non-empty list, and not a label that counts as empty.
function pendingFills(field, v) {
  if (Array.isArray(v)) return v.length > 0;
  if (v === undefined || v === null || String(v).trim() === '') return false;
  return !(field.emptyLabels ?? []).includes(String(v));
}

// The Won requirements still empty, taking unsaved panel values into account
// (pending: { columnId: value }). Used to block a move to Won until they are
// filled, as monday does.
export function wonGaps(item, pending = {}) {
  return WON_REQUIRED.filter(f => (f.id in pending ? !pendingFills(f, pending[f.id]) : !filled(item, f)));
}

export { ukToday };

export function passedDatesCount(today) {
  return today >= PASSED_DATES_COUNT_FROM;
}

function dateOf(item, id) {
  try {
    const d = JSON.parse(cv(item, id)?.value ?? 'null')?.date;
    if (d) return String(d).slice(0, 10);
  } catch { /* fall back to the text */ }
  const t = text(item, id).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : '';
}

// ── Opportunities ─────────────────────────────────────────────────
// The value fields a deal type needs
export function valueFieldsForType(type) {
  if (!type) return [];
  return type === 'PS' ? [F.psValue, F.currency] : [F.arrValue];
}

// The value fields a type needs that the item does not have yet. The
// sidebar uses this to reveal them as soon as a type is chosen.
export function emptyValueFields(item, type) {
  return valueFieldsForType(type).filter(f => !filled(item, f));
}

// Type of Deal is empty and no value has been captured yet
function valuePending(item) {
  if (text(item, F.dealType.id)) return false;
  return !filled(item, F.arrValue) && !filled(item, F.psValue);
}

// [{ field, date }] for each date that is before today, UK time
function oppPassedDates(item, today) {
  const stage = text(item, OPP_STAGE).toLowerCase();
  if (PASSED_DATE_EXEMPT_STAGES.has(stage)) return [];
  return [F.closeDate, F.nextStepDate]
    .map(field => ({ field, date: dateOf(item, field.id) }))
    .filter(p => p.date && p.date < today);
}

function oppMissing(item) {
  const missing = [];
  const need = f => { if (!filled(item, f)) missing.push(f); };
  need(F.closeDate);
  need(F.forecast);
  need(F.winProb);
  need(F.dealType);
  // Value depends on the deal type: PS deals carry PS Value in their own
  // currency (so currency is needed to convert it); everything else is ARR.
  valueFieldsForType(text(item, F.dealType.id)).forEach(need);
  need(F.nextStep);
  need(F.nextStepDate);
  // A linked Contact item also counts as having a main contact
  const linkedContact = (cv(item, 'deal_contact')?.linked_item_ids ?? []).length > 0;
  if (!linkedContact) need(F.contact);
  need(F.oppSource);
  need(F.oppConversion);
  // Needed to move to Won, asked for in advance (SF Registration only at Won)
  WON_REQUIRED.filter(f => f !== F.sfRegistration).forEach(need);
  return missing;
}

// ── Prospects ─────────────────────────────────────────────────────
function prospectInScope(item) {
  return !PROSPECT_UNWORKED_STATUSES.has(text(item, 'status'));
}

function prospectMissing(item) {
  const missing = [];
  if (!filled(item, F.prospectCompany)) missing.push(F.prospectCompany);
  // Any one way to reach them: email, the Phones column or Mobile Phone
  const reachable = ['email_mm14rb30', 'phone_mm1t253', 'text_mm4hkx37'].some(id => text(item, id) !== '');
  if (!reachable) missing.push(F.prospectEmail);
  return missing;
}

// ── Leads ─────────────────────────────────────────────────────────
function leadInScope(item, now) {
  const status = text(item, LEAD_COLS.STATUS);
  if (LEAD_CLOSED_STATUSES.has(status)) return false;
  if (LEAD_QUALIFIED_STATUSES.has(status)) {
    const created = Date.parse(item.created_at ?? '');
    return Number.isFinite(created) && now - created <= QUALIFIED_LOOKBACK_DAYS * 86400000;
  }
  return true;
}

function leadMissing(item) {
  const missing = [];
  const need = f => { if (!filled(item, f)) missing.push(f); };
  need(F.leadCompany);
  need(F.leadEmail);
  need(F.leadSource);
  need(F.leadConversion);
  if (text(item, LEAD_COLS.STATUS) === 'Meeting Booked') need(F.leadMbDate);
  return missing;
}

// ── Public API ────────────────────────────────────────────────────
// The status column shown (and editable) at the top of the sidebar
export const STATUS_COLUMN = {
  [MISSING_BOARDS.PROSPECT]: { id: 'status',         label: 'Status' },
  [MISSING_BOARDS.LEAD]:     { id: 'lead_status',    label: 'Status' },
  [MISSING_BOARDS.OPP]:      { id: 'color_mkz28c27', label: 'Stage' },
};

// Whether a record still belongs in the list at all — a status change (a deal
// marked Won/Lost, a lead marked Unqualified) can take it out of scope.
export function inScope(item, board, now = Date.now()) {
  if (board === MISSING_BOARDS.PROSPECT) return prospectInScope(item);
  if (board === MISSING_BOARDS.LEAD) return leadInScope(item, now);
  return !['Won', 'Lost'].includes(text(item, OPP_STAGE));
}

export function missingFields(item, board) {
  if (board === MISSING_BOARDS.PROSPECT) return prospectMissing(item);
  return board === MISSING_BOARDS.OPP ? oppMissing(item) : leadMissing(item);
}

export function ownerIds(item, board) {
  if (board === MISSING_BOARDS.PROSPECT) return peopleIds(item, 'person');
  if (board === MISSING_BOARDS.OPP) return peopleIds(item, 'deal_owner');
  const sdr = peopleIds(item, LEAD_COLS.SDR);
  return sdr.length ? sdr : peopleIds(item, LEAD_COLS.BIZDEV);
}

// The list entry for one record, or null when it is out of scope or has
// nothing to flag. Shape:
//   missing       empty fields
//   passed        [{ field, date }] dates before today (opportunities only)
//   valuePending  Type of Deal empty, so the value cannot be captured yet
//   count         what this record adds to the totals: missing fields, plus
//                 passed dates once PASSED_DATES_COUNT_FROM is reached
export function missingEntry(item, board, now = Date.now()) {
  if (!inScope(item, board, now)) return null;
  const isOpp = board === MISSING_BOARDS.OPP;
  const today = ukToday(now);
  const missing = missingFields(item, board);
  const passed = isOpp ? oppPassedDates(item, today) : [];
  const count = missing.length + (passedDatesCount(today) ? passed.length : 0);
  if (!missing.length && !passed.length) return null;
  return {
    item, board, missing, passed, count,
    valuePending: isOpp && valuePending(item),
    owners: ownerIds(item, board),
  };
}

// Returns one entry (see missingEntry) for every record with something to fix.
export function buildMissingList({ prospects = [], leads, opportunities }, now = Date.now()) {
  return [
    ...prospects.map(item => missingEntry(item, MISSING_BOARDS.PROSPECT, now)),
    ...opportunities.map(item => missingEntry(item, MISSING_BOARDS.OPP, now)),
    ...leads.map(item => missingEntry(item, MISSING_BOARDS.LEAD, now)),
  ].filter(Boolean);
}

// The fields the sidebar edits and saves for an entry, in display order:
// the missing fields, with the value fields for a Type of Deal chosen but not
// yet saved placed straight after it, then the passed dates. Values typed into
// a field that is no longer in this list (say PS Value, after switching the
// choice from PS to another type) are never written.
//
// movingToWon adds the Won requirements that are still empty (SF Registration
// first), so the panel can ask for them before the Stage change is saved.
export function editableFields(entry, chosenType = '', { movingToWon = false } = {}) {
  const out = [];
  entry.missing.forEach(f => {
    out.push(f);
    if (f.id === F.dealType.id && chosenType) {
      emptyValueFields(entry.item, chosenType).forEach(v => { if (!out.includes(v)) out.push(v); });
    }
  });
  (entry.passed ?? []).forEach(p => { if (!out.includes(p.field)) out.push(p.field); });
  if (movingToWon) {
    WON_REQUIRED.filter(f => !filled(entry.item, f)).forEach(f => { if (!out.includes(f)) out.push(f); });
  }
  return out;
}

// { columnId: value } for the given fields that have something typed in
export function valuesToSave(fields, values) {
  const out = {};
  fields.forEach(f => {
    const v = values[f.id];
    if (Array.isArray(v) ? v.length > 0 : v !== undefined && String(v).trim() !== '') out[f.id] = v;
  });
  return out;
}

// Status options with their indexes, deactivated labels removed. Saving by
// index avoids ambiguity where a board has two labels with the same name
// (Transaction Currency has an active and a deactivated "USD").
export function statusOptions(column) {
  if (!column?.settings_str) return [];
  try {
    const s = JSON.parse(column.settings_str);
    const off = new Set((s.deactivated_labels ?? []).map(String));
    const seen = new Set();
    return Object.entries(s.labels ?? {})
      .filter(([idx, l]) => !off.has(idx) && l && l.trim())
      .filter(([, l]) => !seen.has(l) && seen.add(l))
      .map(([idx, l]) => ({ index: Number(idx), label: l }));
  } catch { return []; }
}

// Keeps connect-board values (the Contact link) after a save — mutation
// responses carry no linked_item_ids.
export function mergeSavedColumns(prev, saved) {
  const rel = (prev ?? []).filter(c => c.linked_item_ids);
  const relIds = new Set(rel.map(c => c.id));
  return [...(saved ?? []).filter(c => !relIds.has(c.id)), ...rel];
}

