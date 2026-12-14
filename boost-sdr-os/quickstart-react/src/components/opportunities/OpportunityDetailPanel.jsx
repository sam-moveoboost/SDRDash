import React, { useState, useEffect } from 'react';
import {
  updateItemColumnValue, updateItemColumns, buildColumnValue, createOpportunity,
  fetchItemColumnValues, fetchEventsCached, setOpportunityEvent, relIds, REL, BOARDS,
} from '../../api/monday';
import { EventPicker } from '../events/EventPicker';
import UpdatesButton from '../shared/UpdatesButton';
import { sortAlpha } from '../../utils/sortOptions';
import { useBilling } from '../../billing/BillingContext';
import MultiSelect from '../shared/MultiSelect';
import { dropdownOptions, dropdownSelected, sameSelection } from '../../utils/dropdown';
import { WON_STAGE, wonGaps } from '../../utils/missingData';

// Puts the event link back onto column values returned by a mutation —
// mutation responses carry no linked_item_ids, so without this the deal would
// look unlinked from its event until the next full reload.
function withEventLink(cvs, eventIds) {
  return [...(cvs ?? []).filter(c => c.id !== REL.OPP_EVENT), { id: REL.OPP_EVENT, text: null, value: null, linked_item_ids: eventIds }];
}

// ── Helpers ──────────────────────────────────────────────────────────

// Formula columns (Hourly Rate, PS Value (USD)) never populate `text` —
// monday's API only computes them into `display_value` — so fall back to
// that, else these fields always render blank regardless of the board.
function colText(item, id) {
  const cv = item.column_values?.find(c => c.id === id);
  return cv?.text || cv?.display_value || '';
}
function colValue(item, id) {
  return item.column_values?.find(c => c.id === id)?.value ?? null;
}
function parsePersonIds(value) {
  try { return (JSON.parse(value ?? '{}').personsAndTeams ?? []).map(p => String(p.id)); }
  catch { return []; }
}
function parseSelectableLabels(column) {
  if (!column?.settings_str) return [];
  try {
    const s = JSON.parse(column.settings_str);
    return Object.values(s.labels ?? {})
      .map(l => (typeof l === 'string' ? l : l?.label ?? l?.name))
      .filter(l => l && String(l).trim());
  } catch { return []; }
}

export const STAGE_COLOR = {
  'New (Qualified)': '#2c5180',
  'Demo (Evaluation)': '#916aff',
  'Proposal (Validation)': '#cf9a2b',
  'Contract sent (Buying process)': '#027361',
  'Negotiation & Legal': '#1a385e',
  'On hold': '#757c77',
  'Ghosting': '#c44536',
  'Won': '#027361',
  'Lost': '#c44536',
};

// ── Column ids (verified against the live board) ────────────────────

export const COL = {
  STAGE: 'color_mkz28c27',
  WIN_PROB: 'numeric_mm5pgbax',
  FORECAST: 'color_mm5phjr9',
  EXPECTED_CLOSE: 'deal_expected_close_date',
  ACTUAL_CLOSE: 'deal_close_date',
  NEXT_STEP: 'text_mkz2m8qz',
  NEXT_STEP_DATE: 'date_mkz2b26d',
  DISCOVERY_STATUS: 'color_mm3hgc8e',
  TYPE_OF_DEAL: 'color_mkz2atw5',
  ARR_SOURCE_TYPE: 'color_mkz2wqw4',
  REGION: 'color_mkxerb02',
  SOURCE: 'color_mkzaet62',
  INDUSTRY: 'dropdown_mkz4ve72',
  USE_CASE: 'dropdown_mm1ad53y',
  DEPARTMENTS: 'dropdown_mm1akj8y',
  PRODUCTS: 'dropdown_mm4xjwjm',
  SF_REGISTRATION: 'color_mm01sykt',
  // Dropdown with free-typed labels — new names are added to the column on save.
  MONDAY_REP: 'dropdown_mm7gk2vd',
  CONVERSION_ACTIVITY: 'color_mkza93q9',
  BIZDEV: 'deal_owner',
  SDR: 'multiple_person_mm4xadea',
  IC_CSM: 'multiple_person_mm1cxqfr',
  // ARR-side deal value — the pre-existing "Client payment (ARR on SO)" field, always USD.
  NET_ADDED_ARR: 'numeric_mm1j3hkq',
  ARR_LENGTH: 'color_mkz4dtzp',
  // Manual, account-wide context (not a deal value) — titled "Deal ARR (SF)".
  TOTAL_ACCOUNT_ARR: 'numeric_mm4x1a5e',
  TRANSACTION_CURRENCY: 'color_mm4xexb2',
  // PS-side deal value in the deal's Transaction Currency — titled "PS Value (Transaction Currency)".
  PS_VALUE_TXN: 'numeric_mkz3h4rp',
  HOURS_ACQUIRED: 'numeric_mm4xe0qv',
  HOURLY_RATE: 'formula_mm5pp5kk',
  // Live formula — converts PS_VALUE_TXN to USD via per-currency FX rate columns. Read-only.
  PS_VALUE_USD: 'formula_mm5qaewe',
  // Titled "FX Calculator" — single "Calculate" label, triggers the FX conversion.
  CALCULATE_TRIGGER: 'color_mm59ttnd',
  ACCOUNT: 'connect_boards31',
  COMPANY: 'text8',
  PAYMENT_TERMS: 'color_mm4x2xm1',
};

// ── Small building blocks ────────────────────────────────────────────

export function Chip({ label, color, empty }) {
  if (!label) return empty ? <span className="text-[11px] text-muted italic">{empty}</span> : null;
  return (
    <span
      className="inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] font-semibold leading-none text-white flex-shrink-0"
      style={{ background: color ?? '#757c77' }}
    >
      {label}
    </span>
  );
}

function inputCls(dirty) {
  return `w-full border rounded-xl px-3 py-2 text-[13px] bg-white focus:outline-none focus:ring-1 focus:ring-navy focus:border-navy transition-colors ${
    dirty ? 'border-navy bg-pale/30' : 'border-line'
  }`;
}

function FieldRow({ label, children }) {
  return (
    <div>
      <label className="text-[10.5px] font-bold uppercase tracking-wider text-muted block mb-1">{label}</label>
      {children}
    </div>
  );
}

function StatusField({ label, value, options, dirty, onChange }) {
  return (
    <FieldRow label={label}>
      <select value={value ?? ''} onChange={e => onChange(e.target.value)} className={inputCls(dirty)}>
        <option value="">—</option>
        {sortAlpha(options).map(o => <option key={o} value={o}>{o}</option>)}
      </select>
    </FieldRow>
  );
}

// Pick an existing label or type a new one (the column may have no labels yet).
function ComboField({ label, value, options, dirty, onChange, placeholder }) {
  const listId = `combo-${label.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <FieldRow label={label}>
      <input
        type="text"
        list={listId}
        value={value ?? ''}
        placeholder={placeholder}
        onChange={e => onChange(e.target.value)}
        className={inputCls(dirty)}
      />
      <datalist id={listId}>
        {sortAlpha(options).map(o => <option key={o} value={o} />)}
      </datalist>
    </FieldRow>
  );
}

function MultiField({ label, value, options, dirty, onChange, invalid }) {
  return (
    <FieldRow label={label}>
      <MultiSelect value={value} options={options} dirty={dirty} invalid={invalid} onChange={onChange} />
    </FieldRow>
  );
}

function NumberField({ label, value, dirty, onChange, prefix }) {
  return (
    <FieldRow label={label}>
      <div className="relative">
        {prefix && <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-[13px]">{prefix}</span>}
        <input
          type="number" value={value ?? ''} onChange={e => onChange(e.target.value)}
          className={`${inputCls(dirty)} ${prefix ? 'pl-6' : ''}`}
        />
      </div>
    </FieldRow>
  );
}

function DateField({ label, value, dirty, onChange }) {
  return (
    <FieldRow label={label}>
      <input type="date" value={value ?? ''} onChange={e => onChange(e.target.value)} className={inputCls(dirty)} />
    </FieldRow>
  );
}

function PersonField({ label, value, wsUsers, dirty, onChange }) {
  return (
    <FieldRow label={label}>
      <select value={value ?? ''} onChange={e => onChange(e.target.value)} className={inputCls(dirty)}>
        <option value="">—</option>
        {sortAlpha(wsUsers, u => u.name).map(u => <option key={u.id} value={String(u.id)}>{u.name}</option>)}
      </select>
    </FieldRow>
  );
}

function ReadOnlyField({ label, value }) {
  return (
    <FieldRow label={label}>
      <p className="text-[13px] text-ink px-3 py-2 bg-canvas rounded-lg min-h-[36px]">{value || '—'}</p>
    </FieldRow>
  );
}

function SectionLabel({ children }) {
  return <p className="text-[10.5px] font-bold uppercase tracking-wider text-muted mb-2.5 mt-1">{children}</p>;
}

// ── Detail / edit panel ──────────────────────────────────────────────

const PEOPLE_COL_IDS = new Set([COL.BIZDEV, COL.SDR, COL.IC_CSM]);

// Formula columns (Hourly Rate, PS Value (USD)) only ever carry their
// computed number in display_value — text/value are always empty — so a
// refresh must copy display_value too, and any "did it change" check must
// read through the same fallback colText() uses, not a bare .text lookup.
// Appends fresh columns the item doesn't carry yet — Hourly Rate isn't part
// of the bulk board load, so it only arrives through this refetch.
function mergeFreshColumnValues(baseCvs, fresh) {
  const base = baseCvs ?? [];
  const merged = base.map(cv => {
    const match = fresh.find(f => f.id === cv.id);
    return match ? { ...cv, text: match.text, value: match.value, display_value: match.display_value } : cv;
  });
  const added = fresh.filter(f => !base.some(cv => cv.id === f.id));
  return [...merged, ...added];
}
function freshText(fresh, id) {
  const cv = fresh.find(f => f.id === id);
  return cv?.text || cv?.display_value || '';
}

export default function OpportunityDetailPanel({ item, isNew, boardCols, wsUsers, me, accountSlug, onClose, onUpdate, onCreate }) {
  const [edits, setEdits]       = useState({});
  const [newName, setNewName]   = useState('');
  const [saving, setSaving]     = useState(false);
  const [savedMsg, setSavedMsg] = useState('');
  const { showWonPrompt } = useBilling();

  // UK event link (one event per deal)
  const [events, setEvents]       = useState([]);
  const [eventEdit, setEventEdit] = useState(undefined); // undefined = unchanged
  useEffect(() => { fetchEventsCached().then(setEvents).catch(() => {}); }, []);
  const currentEventId = relIds(item, REL.OPP_EVENT)[0] ?? null;
  const eventChanged   = eventEdit !== undefined && eventEdit !== currentEventId;

  const colOf = id => boardCols?.find(c => c.id === id);
  const labelsOf = id => parseSelectableLabels(colOf(id));

  // Hourly Rate / PS Value (USD) are live formulas that can be recomputed on
  // the board (by the FX Calculator automation, or edits made elsewhere)
  // after this item was last loaded into the app's cached list — refetch
  // them whenever an item is opened so the panel shows the board's current
  // values instead of whatever was in the initial bulk fetch.
  useEffect(() => {
    if (!item.id) return; // nothing to poll yet for a not-yet-created opportunity
    fetchItemColumnValues(item.id, [COL.HOURLY_RATE, COL.PS_VALUE_USD])
      .then(fresh => {
        if (!fresh.length) return;
        onUpdate(item.id, mergeFreshColumnValues(item.column_values, fresh));
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  function set(id, value) {
    setEdits(prev => ({ ...prev, [id]: value }));
  }
  // Multi-select dropdowns (Industry, Use-Case, Departments, Products): a list
  // of label names; going back to what is saved clears the edit.
  function currentMulti(id) { return dropdownSelected(item, id, colOf(id)); }
  function setMulti(id, list) {
    setEdits(prev => {
      const next = { ...prev };
      if (sameSelection(list, currentMulti(id))) delete next[id]; else next[id] = list;
      return next;
    });
  }
  function multiProps(id) {
    return { value: val(id, currentMulti(id)), options: dropdownOptions(colOf(id)), dirty: dirty(id), onChange: l => setMulti(id, l) };
  }
  function currentText(id) { return colText(item, id); }
  function currentDate(id) { return currentText(id)?.split(' ')[0] ?? ''; }
  function currentPerson(id) { return parsePersonIds(colValue(item, id))[0] ?? ''; }
  function val(id, fallback) { return edits[id] !== undefined ? edits[id] : fallback; }
  function dirty(id) { return edits[id] !== undefined; }

  async function handleSave() {
    const changed = Object.keys(edits);
    if (!changed.length && !eventChanged) return;
    if (wonNeeded.length) {
      setSavedMsg(`Error: To mark this deal Won, fill in ${wonNeeded.map(f => f.label).join(', ')}`);
      return;
    }
    if (changed.includes('name') && !String(edits.name).trim()) {
      setSavedMsg('Error: Name cannot be empty');
      return;
    }
    setSaving(true);
    setSavedMsg('');
    try {
      // One change_multiple_column_values call for every edited field (including a
      // renamed item, via the "name" key) — atomic, so a value monday rejects leaves
      // the item fully unsaved instead of the earlier fields from the same Save
      // having already landed while a later one throws. It also returns the item's
      // fresh column_values, formulas included, so Hourly Rate / PS Value (USD)
      // show their recalculated numbers immediately without a separate poll.
      const cv = {};
      for (const colId of changed) {
        if (colId === 'name') continue;
        const col = colOf(colId);
        const type = colId === COL.MONDAY_REP ? 'dropdown' : col?.type
          ?? (colId === COL.BIZDEV || colId === COL.SDR || colId === COL.IC_CSM ? 'person' : 'text');
        cv[colId] = buildColumnValue(type, colId === COL.MONDAY_REP ? String(edits[colId]).trim() : edits[colId]);
      }
      if (changed.includes('name')) cv.name = edits.name.trim();

      const updated = Object.keys(cv).length
        ? await updateItemColumns(BOARDS.OPPORTUNITIES, item.id, cv, { createLabelsIfMissing: COL.MONDAY_REP in cv })
        : { column_values: item.column_values, name: undefined };
      if (eventChanged) await setOpportunityEvent(item.id, eventEdit);
      const eventIds = eventChanged ? (eventEdit ? [eventEdit] : []) : relIds(item, REL.OPP_EVENT);
      const wasWon = currentText(COL.STAGE) === 'Won';
      onUpdate(item.id, withEventLink(updated.column_values, eventIds), updated.name);
      // Marking a PS deal Won is the trigger for billing: offer to draft its invoices straight away.
      const liveType = edits[COL.TYPE_OF_DEAL] ?? currentText(COL.TYPE_OF_DEAL);
      const liveSource = edits[COL.ARR_SOURCE_TYPE] ?? currentText(COL.ARR_SOURCE_TYPE);
      const isPs = liveType === 'PS' || liveSource === 'PS';
      if (edits[COL.STAGE] === 'Won' && !wasWon && isPs) showWonPrompt({ id: item.id, name: updated.name ?? item.name });
      setEdits({});
      setEventEdit(undefined);
      setSavedMsg('Saved ✓');
      setTimeout(() => setSavedMsg(''), 3000);
    } catch (e) {
      setSavedMsg(`Error: ${e.message}`);
    } finally {
      setSaving(false);
    }
  }

  async function handleCreate() {
    if (!newName.trim()) return;
    if (wonNeeded.length) {
      setSavedMsg(`Error: To create it as Won, fill in ${wonNeeded.map(f => f.label).join(', ')}`);
      return;
    }
    setSaving(true);
    setSavedMsg('');
    try {
      const cv = {};
      for (const [colId, rawValue] of Object.entries(edits)) {
        if (rawValue === undefined || rawValue === null || rawValue === '' || (Array.isArray(rawValue) && !rawValue.length)) continue;
        const type = PEOPLE_COL_IDS.has(colId) ? 'person'
          : colId === COL.MONDAY_REP ? 'dropdown'
          : (colOf(colId)?.type ?? 'text');
        cv[colId] = buildColumnValue(type, colId === COL.MONDAY_REP ? String(rawValue).trim() : rawValue);
      }
      const created = await createOpportunity(newName.trim(), cv, {
        createLabelsIfMissing: COL.MONDAY_REP in cv,
      });
      if (eventEdit) await setOpportunityEvent(created.id, eventEdit);
      onCreate({ ...created, column_values: withEventLink(created.column_values, eventEdit ? [eventEdit] : []) });
    } catch (e) {
      setSavedMsg(`Error: ${e.message.slice(0, 100)}`);
    } finally {
      setSaving(false);
    }
  }

  async function handleCalculate() {
    setSaving(true);
    setSavedMsg('Calculating…');
    try {
      await updateItemColumnValue(BOARDS.OPPORTUNITIES, item.id, COL.CALCULATE_TRIGGER, 'Calculate', 'status');

      // The FX conversion is computed by a board automation, not synchronously by
      // this mutation — poll for the Hourly Rate / PS Value (USD) formula columns
      // to actually change before giving up, since our local copy of the item is
      // otherwise stuck at whatever it was when the board was first loaded.
      const before = currentText(COL.PS_VALUE_USD);
      let updated = false;
      for (let attempt = 0; attempt < 6 && !updated; attempt++) {
        await new Promise(r => setTimeout(r, 1500));
        const fresh = await fetchItemColumnValues(item.id, [COL.HOURLY_RATE, COL.PS_VALUE_USD]);
        if (!fresh.length) continue;
        onUpdate(item.id, mergeFreshColumnValues(item.column_values, fresh));
        const freshPsUsd = freshText(fresh, COL.PS_VALUE_USD);
        if (freshPsUsd && freshPsUsd !== before) updated = true;
      }
      setSavedMsg(updated ? 'Calculated ✓' : 'Triggered — still calculating, reopen shortly if it hasn\'t updated');
      setTimeout(() => setSavedMsg(''), 4000);
    } catch (e) {
      setSavedMsg(`Error: ${e.message.slice(0, 100)}`);
    } finally {
      setSaving(false);
    }
  }

  // Live values — reflect unsaved edits immediately, so the header color and the
  // Financials section switch as soon as a dropdown changes, not just after Save.
  const stage      = val(COL.STAGE, currentText(COL.STAGE));
  const company    = currentText(COL.COMPANY);
  const accountLinked = currentText(COL.ACCOUNT);
  const dirtyCount = Object.keys(edits).length + (eventChanged ? 1 : 0);
  const isPS = val(COL.TYPE_OF_DEAL, currentText(COL.TYPE_OF_DEAL)) === 'PS';
  // Moving to Won: monday requires SF Registration and the other Won fields
  // first (rules in utils/missingData.js), so Save waits until they are filled.
  const movingToWon = edits[COL.STAGE] === WON_STAGE && currentText(COL.STAGE) !== WON_STAGE;
  const wonNeeded = movingToWon ? wonGaps(item, edits) : [];
  const wonNeededIds = new Set(wonNeeded.map(f => f.id));
  const blocked = wonNeeded.length > 0;

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div
        className="flex items-start justify-between px-5 pt-5 pb-4 border-b border-line flex-shrink-0"
        style={{ background: `linear-gradient(to bottom, ${STAGE_COLOR[stage] ?? '#757c77'}12, transparent)` }}
      >
        <div className="min-w-0 flex-1 pr-3">
          <span className="inline-flex items-center text-[10px] font-bold uppercase tracking-wider mb-2 px-2 py-0.5 rounded-full bg-pale text-emerald">
            {isNew ? 'New Opportunity' : 'Opportunity'}
          </span>
          {isNew ? (
            <input
              type="text"
              value={newName}
              onChange={e => setNewName(e.target.value)}
              placeholder="Opportunity name…"
              autoFocus
              className="w-full font-heading text-[18px] font-bold tracking-tight bg-transparent border-b border-line focus:outline-none focus:border-navy pb-1"
            />
          ) : (
            <input
              type="text"
              value={val('name', item.name)}
              onChange={e => set('name', e.target.value)}
              className={`w-full font-heading text-[18px] font-bold tracking-tight bg-transparent border-b focus:outline-none focus:border-navy pb-1 ${
                dirty('name') ? 'border-navy' : 'border-line'
              }`}
            />
          )}
          {company && <p className="text-muted text-[13px] mt-0.5">{company}</p>}
          {accountLinked && <p className="text-muted text-[12px] mt-0.5">Account: {accountLinked}</p>}
          <div className="flex items-center gap-2 mt-2 flex-wrap">
            {stage && <Chip label={stage} color={STAGE_COLOR[stage]} />}
          </div>
          {accountSlug && item.id && (
            <a
              href={`https://${accountSlug}.monday.com/boards/${BOARDS.OPPORTUNITIES}/pulses/${item.id}`}
              target="_blank" rel="noreferrer"
              className="inline-flex items-center gap-1.5 mt-2 text-[11.5px] font-semibold text-navy hover:text-navy-700 transition-colors"
            >
              Open in Monday ↗
            </a>
          )}
        </div>
        <div className="flex items-start gap-1.5 flex-shrink-0">
          {!isNew && item.id && <UpdatesButton itemId={item.id} itemName={item.name} users={wsUsers} me={me} accountSlug={accountSlug} />}
          <button onClick={onClose} className="flex-shrink-0 w-8 h-8 flex items-center justify-center rounded-lg hover:bg-line text-muted hover:text-ink transition-colors mt-0.5">
            <svg className="w-4 h-4" viewBox="0 0 16 16" fill="none">
              <path d="M12 4L4 12M4 4L12 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">

        {/* Needed before the Stage can be saved as Won */}
        {movingToWon && (
          <div className={`rounded-xl border px-3.5 py-3 space-y-3 ${blocked ? 'border-amber/50 bg-amber-soft/40' : 'border-emerald/40 bg-pale/40'}`}>
            <div>
              <p className={`text-[10.5px] font-bold uppercase tracking-wider ${blocked ? 'text-amber-ink' : 'text-emerald'}`}>
                {blocked ? `Needed to mark Won · ${wonNeeded.length} to go` : 'Ready to mark Won ✓'}
              </p>
              <p className="text-[12px] text-ink mt-1">monday will not move a deal to Won until SF Registration, Industry, Use-Case, Departments, Products and ARR Source Type are filled in.</p>
            </div>
            <StatusField label="SF Registration" value={val(COL.SF_REGISTRATION, currentText(COL.SF_REGISTRATION))} options={labelsOf(COL.SF_REGISTRATION)} dirty={dirty(COL.SF_REGISTRATION)} onChange={v => set(COL.SF_REGISTRATION, v)} />
            {wonNeededIds.has(COL.INDUSTRY) && <MultiField label="Industry" {...multiProps(COL.INDUSTRY)} />}
            {wonNeededIds.has(COL.USE_CASE) && <MultiField label="Use-Case" {...multiProps(COL.USE_CASE)} />}
            {wonNeededIds.has(COL.DEPARTMENTS) && <MultiField label="Departments" {...multiProps(COL.DEPARTMENTS)} />}
            {wonNeededIds.has(COL.PRODUCTS) && <MultiField label="Products" {...multiProps(COL.PRODUCTS)} />}
            {wonNeededIds.has(COL.ARR_SOURCE_TYPE) && (
              <StatusField label="ARR Source Type" value={val(COL.ARR_SOURCE_TYPE, currentText(COL.ARR_SOURCE_TYPE))} options={labelsOf(COL.ARR_SOURCE_TYPE).filter(l => l !== 'Not Set')} dirty={dirty(COL.ARR_SOURCE_TYPE)} onChange={v => set(COL.ARR_SOURCE_TYPE, v)} />
            )}
          </div>
        )}

        {/* Pipeline & forecast */}
        <div>
          <SectionLabel>Pipeline &amp; Forecast</SectionLabel>
          <div className="grid grid-cols-2 gap-3">
            <StatusField label="Stage" value={stage} options={labelsOf(COL.STAGE)} dirty={dirty(COL.STAGE)} onChange={v => set(COL.STAGE, v)} />
            <NumberField label="Win Probability %" prefix={null} value={val(COL.WIN_PROB, currentText(COL.WIN_PROB))} dirty={dirty(COL.WIN_PROB)} onChange={v => set(COL.WIN_PROB, v)} />
            <StatusField label="Forecast Category" value={val(COL.FORECAST, currentText(COL.FORECAST))} options={labelsOf(COL.FORECAST)} dirty={dirty(COL.FORECAST)} onChange={v => set(COL.FORECAST, v)} />
            <div />
            <DateField label="Expected Close" value={val(COL.EXPECTED_CLOSE, currentDate(COL.EXPECTED_CLOSE))} dirty={dirty(COL.EXPECTED_CLOSE)} onChange={v => set(COL.EXPECTED_CLOSE, v)} />
            <DateField label="Actual Close" value={val(COL.ACTUAL_CLOSE, currentDate(COL.ACTUAL_CLOSE))} dirty={dirty(COL.ACTUAL_CLOSE)} onChange={v => set(COL.ACTUAL_CLOSE, v)} />
          </div>
        </div>

        {/* Next step & qualification (MEDDPICC) */}
        <div>
          <SectionLabel>Next Step &amp; Qualification</SectionLabel>
          <div className="space-y-3">
            <FieldRow label="Next Strategic Step (incl. MEDDPICC notes)">
              <textarea
                value={val(COL.NEXT_STEP, currentText(COL.NEXT_STEP))}
                onChange={e => set(COL.NEXT_STEP, e.target.value)}
                rows={4}
                className={inputCls(dirty(COL.NEXT_STEP))}
              />
            </FieldRow>
            <div className="grid grid-cols-2 gap-3">
              <DateField label="Next Step Date" value={val(COL.NEXT_STEP_DATE, currentDate(COL.NEXT_STEP_DATE))} dirty={dirty(COL.NEXT_STEP_DATE)} onChange={v => set(COL.NEXT_STEP_DATE, v)} />
              <ReadOnlyField label="Discovery Status (auto, Boost AI)" value={currentText(COL.DISCOVERY_STATUS)} />
            </div>
          </div>
        </div>

        {/* Deal classification */}
        <div>
          <SectionLabel>Deal Classification</SectionLabel>
          <div className="grid grid-cols-2 gap-3">
            <StatusField label="Type of Deal (PS / ARR+CS)" value={val(COL.TYPE_OF_DEAL, currentText(COL.TYPE_OF_DEAL))} options={labelsOf(COL.TYPE_OF_DEAL)} dirty={dirty(COL.TYPE_OF_DEAL)} onChange={v => set(COL.TYPE_OF_DEAL, v)} />
            <StatusField label="ARR Source Type" value={val(COL.ARR_SOURCE_TYPE, currentText(COL.ARR_SOURCE_TYPE))} options={labelsOf(COL.ARR_SOURCE_TYPE)} dirty={dirty(COL.ARR_SOURCE_TYPE)} onChange={v => set(COL.ARR_SOURCE_TYPE, v)} />
            <StatusField label="Region" value={val(COL.REGION, currentText(COL.REGION))} options={labelsOf(COL.REGION)} dirty={dirty(COL.REGION)} onChange={v => set(COL.REGION, v)} />
            <StatusField label="Source" value={val(COL.SOURCE, currentText(COL.SOURCE))} options={labelsOf(COL.SOURCE)} dirty={dirty(COL.SOURCE)} onChange={v => set(COL.SOURCE, v)} />
            <StatusField label="SF Registration" value={val(COL.SF_REGISTRATION, currentText(COL.SF_REGISTRATION))} options={labelsOf(COL.SF_REGISTRATION)} dirty={dirty(COL.SF_REGISTRATION)} onChange={v => set(COL.SF_REGISTRATION, v)} />
            <StatusField label="Conversion Activity" value={val(COL.CONVERSION_ACTIVITY, currentText(COL.CONVERSION_ACTIVITY))} options={labelsOf(COL.CONVERSION_ACTIVITY)} dirty={dirty(COL.CONVERSION_ACTIVITY)} onChange={v => set(COL.CONVERSION_ACTIVITY, v)} />
            <StatusField label="ARR Length" value={val(COL.ARR_LENGTH, currentText(COL.ARR_LENGTH))} options={labelsOf(COL.ARR_LENGTH)} dirty={dirty(COL.ARR_LENGTH)} onChange={v => set(COL.ARR_LENGTH, v)} />
          </div>
          <div className="space-y-3 mt-3">
            <MultiField label="Industry" {...multiProps(COL.INDUSTRY)} />
            <MultiField label="Use-Case" {...multiProps(COL.USE_CASE)} />
            <MultiField label="Departments" {...multiProps(COL.DEPARTMENTS)} />
            <MultiField label="Products" {...multiProps(COL.PRODUCTS)} />
          </div>
        </div>

        {/* UK event */}
        <div>
          <SectionLabel>UK Event</SectionLabel>
          <EventPicker
            events={events}
            value={eventChanged || isNew ? (eventEdit ?? null) : currentEventId}
            onChange={setEventEdit}
            dirty={eventChanged}
          />
        </div>

        {/* Team */}
        <div>
          <SectionLabel>Team</SectionLabel>
          <div className="grid grid-cols-2 gap-3">
            <PersonField label="BizDev" value={val(COL.BIZDEV, currentPerson(COL.BIZDEV))} wsUsers={wsUsers} dirty={dirty(COL.BIZDEV)} onChange={v => set(COL.BIZDEV, v)} />
            <PersonField label="SDR" value={val(COL.SDR, currentPerson(COL.SDR))} wsUsers={wsUsers} dirty={dirty(COL.SDR)} onChange={v => set(COL.SDR, v)} />
            <PersonField label="IC/CSM" value={val(COL.IC_CSM, currentPerson(COL.IC_CSM))} wsUsers={wsUsers} dirty={dirty(COL.IC_CSM)} onChange={v => set(COL.IC_CSM, v)} />
            <ComboField label="monday rep" placeholder="Pick or type a name" value={val(COL.MONDAY_REP, currentText(COL.MONDAY_REP))} options={labelsOf(COL.MONDAY_REP)} dirty={dirty(COL.MONDAY_REP)} onChange={v => set(COL.MONDAY_REP, v)} />
          </div>
        </div>

        {/* Financials — which fields matter depends on Type of Deal */}
        <div>
          <SectionLabel>Financials{isPS ? ' — Professional Services' : ' — ARR + CS (USD)'}</SectionLabel>
          {!isPS && (
            <div className="grid grid-cols-2 gap-3">
              <NumberField label="Client payment (ARR on SO)" prefix="$" value={val(COL.NET_ADDED_ARR, currentText(COL.NET_ADDED_ARR))} dirty={dirty(COL.NET_ADDED_ARR)} onChange={v => set(COL.NET_ADDED_ARR, v)} />
              <NumberField label="Deal ARR (SF)" prefix="$" value={val(COL.TOTAL_ACCOUNT_ARR, currentText(COL.TOTAL_ACCOUNT_ARR))} dirty={dirty(COL.TOTAL_ACCOUNT_ARR)} onChange={v => set(COL.TOTAL_ACCOUNT_ARR, v)} />
              <NumberField label="CS Hours Included" value={val(COL.HOURS_ACQUIRED, currentText(COL.HOURS_ACQUIRED))} dirty={dirty(COL.HOURS_ACQUIRED)} onChange={v => set(COL.HOURS_ACQUIRED, v)} />
            </div>
          )}
          {isPS && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <StatusField label="Transaction Currency" value={val(COL.TRANSACTION_CURRENCY, currentText(COL.TRANSACTION_CURRENCY))} options={labelsOf(COL.TRANSACTION_CURRENCY)} dirty={dirty(COL.TRANSACTION_CURRENCY)} onChange={v => set(COL.TRANSACTION_CURRENCY, v)} />
                <NumberField label="PS Value (Transaction Currency)" value={val(COL.PS_VALUE_TXN, currentText(COL.PS_VALUE_TXN))} dirty={dirty(COL.PS_VALUE_TXN)} onChange={v => set(COL.PS_VALUE_TXN, v)} />
                <NumberField label="Hours Acquired" value={val(COL.HOURS_ACQUIRED, currentText(COL.HOURS_ACQUIRED))} dirty={dirty(COL.HOURS_ACQUIRED)} onChange={v => set(COL.HOURS_ACQUIRED, v)} />
                <ReadOnlyField label="Hourly Rate (calculated)" value={currentText(COL.HOURLY_RATE)} />
                <ReadOnlyField label="PS Value (USD) — live formula" value={currentText(COL.PS_VALUE_USD)} />
              </div>
              {!isNew && (
                <button
                  onClick={handleCalculate}
                  disabled={saving}
                  className="mt-3 w-full font-heading font-semibold text-[13px] py-2 rounded-full border border-navy text-navy hover:bg-navy hover:text-white transition-colors disabled:opacity-40"
                >
                  FX Calculator → Convert to USD
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Footer: save / create */}
      <div className="px-5 py-4 border-t border-line flex-shrink-0">
        {savedMsg && (
          <p className={`text-[12px] font-semibold mb-2 ${savedMsg.startsWith('Error') ? 'text-red' : 'text-emerald'}`}>{savedMsg}</p>
        )}
        <button
          disabled={saving || blocked || (isNew ? !newName.trim() : dirtyCount === 0)}
          onClick={isNew ? handleCreate : handleSave}
          className="w-full font-heading font-semibold text-[14px] py-2.5 rounded-full transition-all disabled:opacity-40"
          style={{
            background: !blocked && (isNew ? newName.trim().length > 0 : dirtyCount > 0) ? '#1a385e' : '#e4e6e4',
            color: !blocked && (isNew ? newName.trim().length > 0 : dirtyCount > 0) ? 'white' : '#757c77',
          }}
        >
          {saving
            ? (isNew ? 'Creating…' : 'Saving…')
            : blocked
              ? `Fill in ${wonNeeded.length} more to mark Won`
            : isNew
              ? 'Create Opportunity'
              : dirtyCount > 0 ? `Save ${dirtyCount} change${dirtyCount > 1 ? 's' : ''}` : 'No changes'}
        </button>
      </div>
    </div>
  );
}
