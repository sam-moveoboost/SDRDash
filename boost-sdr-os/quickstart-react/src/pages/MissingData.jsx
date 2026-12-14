import React, { useEffect, useMemo, useState } from 'react';
import { sortAlpha } from '../utils/sortOptions';
import {
  fetchCurrentUser,
  fetchWorkspaceUsers,
  fetchMissingDataCandidates,
  fetchBoardColumns,
  updateItemColumns,
  buildColumnValue,
  BOARDS,
} from '../api/monday';
import ProgressBar from '../components/shared/ProgressBar';
import UpdatesButton from '../components/shared/UpdatesButton';
import MultiSelect from '../components/shared/MultiSelect';
import { dropdownOptions } from '../utils/dropdown';
import {
  MISSING_BOARDS,
  missingEntry,
  inScope,
  OPP_FIELDS,
  editableFields,
  valuesToSave,
  ukToday,
  passedDatesCount,
  PASSED_DATES_COUNT_FROM,
  WON_STAGE,
  WON_REQUIRED,
  wonGaps,
  STATUS_COLUMN,
  buildMissingList,
  statusOptions,
  mergeSavedColumns,
} from '../utils/missingData';

const BOARD_CFG = {
  [MISSING_BOARDS.PROSPECT]: {
    label: 'Prospects',
    boardId: BOARDS.PROSPECTS,
    accentColor: '#1a385e',
    pillClass: 'bg-navy/10 text-navy',
    subtitle: item => [colText(item, 'text_mkw7ezh6'), colText(item, 'status')].filter(Boolean).join(' · '),
  },
  [MISSING_BOARDS.OPP]: {
    label: 'Opportunities',
    boardId: BOARDS.OPPORTUNITIES,
    accentColor: '#027361',
    pillClass: 'bg-pale text-emerald',
    subtitle: item => colText(item, 'color_mkz28c27') || 'No stage',
  },
  [MISSING_BOARDS.LEAD]: {
    label: 'Leads',
    boardId: BOARDS.LEADS,
    accentColor: '#cf9a2b',
    pillClass: 'bg-amber-soft text-amber-ink',
    subtitle: item => [colText(item, 'lead_company'), colText(item, 'lead_status')].filter(Boolean).join(' · '),
  },
};

function colText(item, id) {
  const cv = item.column_values?.find(c => c.id === id);
  return cv?.text || cv?.display_value || '';
}

// '2026-12-03' → '3 Dec 2026'
function niceDate(iso) {
  if (!iso) return '';
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

const PASSED_HELP = 'This date has passed. Set a new date, or move the deal to Won, Lost or On hold.';
const VALUE_HELP = 'Choose a Type of Deal to add the value. PS needs PS Value and Transaction Currency. Every other type needs ARR in US dollars.';
const DATE_FIELD_IDS = new Set([OPP_FIELDS.closeDate.id, OPP_FIELDS.nextStepDate.id]);

function inputCls(dirty) {
  return `w-full border rounded-xl px-3 py-2 text-[13px] bg-white focus:outline-none focus:ring-1 focus:ring-navy focus:border-navy transition-colors ${
    dirty ? 'border-navy bg-pale/30' : 'border-line'
  }`;
}

// ── List card ─────────────────────────────────────────────────────
function MissingCard({ entry, selected, onClick }) {
  const cfg = BOARD_CFG[entry.board];
  const shown = entry.missing.slice(0, 3);
  const more = entry.missing.length - shown.length;
  return (
    <div
      onClick={onClick}
      className={`px-4 py-2.5 rounded-xl cursor-pointer transition-all border ${
        selected ? 'bg-navy/5 border-navy/30 shadow-sm' : 'bg-white border-transparent hover:bg-canvas hover:shadow-sm hover:border-line'
      }`}
      style={{ borderLeft: `3px solid ${selected ? cfg.accentColor : 'transparent'}` }}
    >
      <div className="flex items-center gap-3">
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-[13px] text-ink truncate">{entry.item.name}</p>
          <p className="text-[11px] text-muted truncate">{cfg.subtitle(entry.item)}</p>
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          {entry.passed?.length > 0 && (
            <span
              title={entry.passed.map(p => `${p.field.label}: ${niceDate(p.date)}`).join('\n')}
              className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-soft text-amber-ink"
            >
              Date passed
            </span>
          )}
          {entry.missing.length > 0 && (
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-red-soft text-red tabular-nums">
              {entry.missing.length} missing
            </span>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-1 mt-1.5">
        {shown.map(f => (
          <span key={f.id} className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-canvas text-muted border border-line">{f.label}</span>
        ))}
        {more > 0 && <span className="text-[10.5px] font-semibold px-1.5 py-0.5 text-muted">+{more} more</span>}
        {entry.valuePending && (
          <span className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-amber-soft text-amber-ink">Value not captured</span>
        )}
        {entry.passed?.map(p => (
          <span key={`passed-${p.field.id}`} className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-amber-soft/60 text-amber-ink">
            {p.field.label} {niceDate(p.date)}
          </span>
        ))}
      </div>
    </div>
  );
}

// ── Field editor ──────────────────────────────────────────────────
function FieldInput({ field, value, onChange, options, users, minDate }) {
  const dirty = Array.isArray(value) ? value.length > 0 : value !== undefined && value !== '';
  if (field.type === 'dropdown') {
    return <MultiSelect value={value ?? []} options={options} onChange={onChange} dirty={dirty} />;
  }
  if (field.type === 'status') {
    return (
      <select value={value ?? ''} onChange={e => onChange(e.target.value)} className={inputCls(dirty)}>
        <option value="">Choose…</option>
        {sortAlpha(options, o => o.label).map(o => <option key={o.index} value={String(o.index)}>{o.label}</option>)}
      </select>
    );
  }
  if (field.type === 'multiple-person') {
    return (
      <select value={value ?? ''} onChange={e => onChange(e.target.value)} className={inputCls(dirty)}>
        <option value="">Choose…</option>
        {sortAlpha(users, u => u.name).map(u => <option key={u.id} value={String(u.id)}>{u.name}</option>)}
      </select>
    );
  }
  const type = field.type === 'date' ? 'date' : field.type === 'numbers' ? 'number' : field.type === 'email' ? 'email' : 'text';
  return (
    <input
      type={type}
      value={value ?? ''}
      placeholder={field.hint ?? ''}
      min={field.id === 'numeric_mm5pgbax' ? 0 : field.type === 'date' ? minDate : undefined}
      max={field.id === 'numeric_mm5pgbax' ? 100 : undefined}
      onChange={e => onChange(e.target.value)}
      className={inputCls(dirty)}
    />
  );
}

// ── Sidebar ───────────────────────────────────────────────────────
function FixPanel({ entry, boardCols, users, me, accountSlug, onClose, onSaved }) {
  const cfg = BOARD_CFG[entry.board];
  const [values, setValues] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError]   = useState('');

  const cols = boardCols[cfg.boardId] ?? [];
  const optionsFor = id => statusOptions(cols.find(c => c.id === id));
  // Choices for a field's editor; labels that count as empty (ARR Source Type "Not Set") are left out
  const choicesFor = f => f.type === 'dropdown' ? dropdownOptions(cols.find(c => c.id === f.id))
    : f.type === 'status' ? optionsFor(f.id).filter(o => !(f.emptyLabels ?? []).includes(o.label))
    : [];

  // Status / Stage is always editable, pre-filled with the current value
  const statusCol = STATUS_COLUMN[entry.board];
  const currentStatusIndex = (() => {
    try { return String(JSON.parse(entry.item.column_values?.find(c => c.id === statusCol.id)?.value ?? '{}').index ?? ''); }
    catch { return ''; }
  })();
  const statusValue = values[statusCol.id] ?? currentStatusIndex;
  const statusChanged = values[statusCol.id] !== undefined && values[statusCol.id] !== currentStatusIndex;

  // Type of Deal chosen here but not saved yet: reveal the value fields it needs
  const typeId = OPP_FIELDS.dealType.id;
  const chosenType = values[typeId] ? (optionsFor(typeId).find(o => String(o.index) === values[typeId])?.label ?? '') : '';
  // Moving a deal to Won: monday needs SF Registration and the other Won fields first
  const chosenStage = optionsFor(statusCol.id).find(o => String(o.index) === statusValue)?.label ?? '';
  const movingToWon = entry.board === MISSING_BOARDS.OPP && statusChanged && chosenStage === WON_STAGE;
  const fields = editableFields(entry, chosenType, { movingToWon });
  const passedIds = new Set((entry.passed ?? []).map(p => p.field.id));
  // In monday's order, SF Registration first
  const wonFields = movingToWon ? WON_REQUIRED.filter(f => fields.includes(f)) : [];
  const missingShown = fields.filter(f => !passedIds.has(f.id) && !wonFields.includes(f));
  const revealedIds = new Set(missingShown.filter(f => !entry.missing.includes(f)).map(f => f.id));
  const today = ukToday();
  const toSave = valuesToSave(fields, values);
  const filledCount = Object.keys(toSave).length + (statusChanged ? 1 : 0);
  const wonStillNeeded = movingToWon ? wonGaps(entry.item, toSave) : [];
  const blocked = wonStillNeeded.length > 0;

  async function handleSave() {
    const cv = {};
    fields.forEach(f => {
      if (!(f.id in toSave)) return;
      const v = toSave[f.id];
      // Status columns are saved by index (see statusOptions)
      cv[f.id] = f.type === 'status' ? { index: Number(v) } : buildColumnValue(f.type, v);
    });
    if (statusChanged) cv[statusCol.id] = { index: Number(values[statusCol.id]) };
    if (!Object.keys(cv).length) return;
    if (blocked) { setError(`To mark this deal Won, fill in ${wonStillNeeded.map(f => f.label).join(', ')}`); return; }
    if (toSave.numeric_mm5pgbax !== undefined) {
      const n = Number(toSave.numeric_mm5pgbax);
      if (!(n >= 0 && n <= 100)) { setError('Win Probability must be between 0 and 100'); return; }
    }
    // A new close or next step date must be today or later, or it is flagged again straight away
    const pastDate = fields.find(f => DATE_FIELD_IDS.has(f.id) && toSave[f.id] && toSave[f.id] < today);
    if (pastDate) { setError(`${pastDate.label} must be today or later`); return; }
    setSaving(true);
    setError('');
    try {
      const updated = await updateItemColumns(cfg.boardId, entry.item.id, cv);
      onSaved(entry, mergeSavedColumns(entry.item.column_values, updated.column_values));
      setValues({});
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="h-full flex flex-col">
      <div
        className="flex items-start justify-between px-5 pt-5 pb-4 border-b border-line flex-shrink-0"
        style={{ background: `linear-gradient(to bottom, ${cfg.accentColor}12, transparent)` }}
      >
        <div className="min-w-0 flex-1 pr-3">
          <span className={`inline-flex items-center text-[10px] font-bold uppercase tracking-wider mb-2 px-2 py-0.5 rounded-full ${cfg.pillClass}`}>
            {cfg.label}
          </span>
          <h2 className="font-heading text-[18px] font-bold tracking-tight leading-snug break-words">{entry.item.name}</h2>
          <p className="text-muted text-[13px] mt-0.5">{cfg.subtitle(entry.item)}</p>
          {accountSlug && (
            <a
              href={`https://${accountSlug}.monday.com/boards/${cfg.boardId}/pulses/${entry.item.id}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 mt-2 text-[11.5px] font-semibold text-navy hover:text-navy-700"
            >
              Open in Monday ↗
            </a>
          )}
        </div>
        <div className="flex items-start gap-1.5 flex-shrink-0">
          <UpdatesButton itemId={entry.item.id} itemName={entry.item.name} users={users} me={me} accountSlug={accountSlug} />
          <button onClick={onClose} className="flex-shrink-0 w-8 h-8 flex items-center justify-center rounded-lg hover:bg-line text-muted hover:text-ink mt-0.5">
            <svg className="w-4 h-4" viewBox="0 0 16 16" fill="none"><path d="M12 4L4 12M4 4L12 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
        <div className="pb-2 mb-1 border-b border-line">
          <label className="text-[10.5px] font-bold uppercase tracking-wider text-muted block mb-1">{statusCol.label}</label>
          <select
            value={statusValue}
            onChange={e => setValues(prev => ({ ...prev, [statusCol.id]: e.target.value }))}
            className={`w-full border rounded-xl px-3 py-2 text-[13px] bg-white focus:outline-none focus:ring-1 focus:ring-navy focus:border-navy transition-colors ${
              statusChanged ? 'border-navy bg-pale/30' : 'border-line'
            }`}
          >
            <option value="">—</option>
            {sortAlpha(optionsFor(statusCol.id), o => o.label).map(o => <option key={o.index} value={String(o.index)}>{o.label}</option>)}
          </select>
        </div>
        {movingToWon && wonFields.length > 0 && (
          <div className="rounded-xl border border-emerald/40 bg-pale/40 px-3.5 py-3 space-y-3">
            <div>
              <p className="text-[10.5px] font-bold uppercase tracking-wider text-emerald">Needed to mark Won</p>
              <p className="text-[12px] text-ink mt-1">monday will not move a deal to Won until these are filled in.</p>
            </div>
            {wonFields.map(f => (
              <div key={f.id}>
                <label className="text-[10.5px] font-bold uppercase tracking-wider text-muted block mb-1">{f.label}</label>
                <FieldInput field={f} value={values[f.id]} onChange={v => setValues(prev => ({ ...prev, [f.id]: v }))} options={choicesFor(f)} users={users} />
              </div>
            ))}
          </div>
        )}
        {entry.passed?.length > 0 && (
          <div className="rounded-xl border border-amber/40 bg-amber-soft/40 px-3.5 py-3 space-y-3">
            <div>
              <p className="text-[10.5px] font-bold uppercase tracking-wider text-amber-ink">
                Date passed · {entry.passed.length} date{entry.passed.length !== 1 ? 's' : ''}
              </p>
              <p className="text-[12px] text-ink mt-1">{PASSED_HELP}</p>
              {!passedDatesCount(today) && (
                <p className="text-[11px] text-muted mt-1">
                  A warning for now. From {niceDate(PASSED_DATES_COUNT_FROM)} passed dates count as missing data.
                </p>
              )}
            </div>
            {entry.passed.map(p => (
              <div key={p.field.id}>
                <label className="text-[10.5px] font-bold uppercase tracking-wider text-muted block mb-1">
                  {p.field.label} <span className="normal-case tracking-normal font-semibold text-amber-ink">· was {niceDate(p.date)}</span>
                </label>
                <FieldInput
                  field={p.field}
                  value={values[p.field.id]}
                  onChange={v => setValues(prev => ({ ...prev, [p.field.id]: v }))}
                  minDate={today}
                />
              </div>
            ))}
          </div>
        )}
        {missingShown.length > 0 && (
          <p className="text-[10.5px] font-bold uppercase tracking-wider text-muted">
            Missing · {entry.missing.length} field{entry.missing.length !== 1 ? 's' : ''}
          </p>
        )}
        {missingShown.map(f => (
          <div key={f.id} className={revealedIds.has(f.id) ? 'pl-3 border-l-2 border-emerald/40' : ''}>
            <label className="text-[10.5px] font-bold uppercase tracking-wider text-muted block mb-1">{f.label}</label>
            <FieldInput
              field={f}
              value={values[f.id]}
              onChange={v => setValues(prev => ({ ...prev, [f.id]: v }))}
              options={choicesFor(f)}
              users={users}
              minDate={DATE_FIELD_IDS.has(f.id) ? today : undefined}
            />
            {f.id === typeId && entry.valuePending && !chosenType && (
              <p className="text-[11.5px] text-amber-ink bg-amber-soft/50 rounded-lg px-2.5 py-1.5 mt-1.5">
                <span className="font-semibold">Value not captured yet.</span> {VALUE_HELP}
              </p>
            )}
          </div>
        ))}
        <p className="text-[11.5px] text-muted pt-1">You can save some fields now and come back for the rest. The record leaves this list once everything is filled in{entry.board === MISSING_BOARDS.OPP ? ' and no date has passed' : ''}.</p>
      </div>

      <div className="px-5 py-4 border-t border-line flex-shrink-0">
        {error && <p className="text-[12px] font-semibold mb-2 text-red">Error: {error}</p>}
        <button
          disabled={saving || filledCount === 0 || blocked}
          onClick={handleSave}
          className="w-full font-heading font-semibold text-[14px] py-2.5 rounded-full transition-all disabled:opacity-40"
          style={{ background: filledCount > 0 && !blocked ? cfg.accentColor : '#e4e6e4', color: filledCount > 0 && !blocked ? 'white' : '#757c77' }}
        >
          {saving ? 'Saving…'
            : blocked ? `Fill in ${wonStillNeeded.length} more to mark Won`
            : filledCount > 0 ? `Save ${filledCount} field${filledCount > 1 ? 's' : ''}` : 'Fill in a field to save'}
        </button>
      </div>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────
export default function MissingData({ user: userProp }) {
  const [me, setMe]           = useState(userProp ?? null);
  const [users, setUsers]     = useState([]);
  const [data, setData]       = useState(null);
  const [boardCols, setBoardCols] = useState({});
  const [error, setError]     = useState(null);
  const [personId, setPersonId] = useState(null); // null until "me" is known; 'all' = everyone
  const [selected, setSelected] = useState(null); // { id, board }
  const [toast, setToast]     = useState('');

  useEffect(() => {
    (async () => {
      try {
        const current = userProp ?? await fetchCurrentUser();
        setMe(current);
        setPersonId(prev => prev ?? String(current.id));
      } catch (e) { setError(e.message); }
    })();
    fetchWorkspaceUsers().then(setUsers).catch(() => {});
    fetchMissingDataCandidates().then(setData).catch(e => setError(e.message));
    Promise.all([fetchBoardColumns(BOARDS.LEADS), fetchBoardColumns(BOARDS.OPPORTUNITIES)])
      .then(([l, o]) => setBoardCols({ [BOARDS.LEADS]: l, [BOARDS.OPPORTUNITIES]: o }))
      .catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const all = useMemo(() => (data ? buildMissingList(data) : []), [data]);

  // People who own at least one record with gaps — for the person switcher
  const owners = useMemo(() => {
    const counts = {};
    all.forEach(e => e.owners.forEach(id => { counts[id] = (counts[id] ?? 0) + 1; }));
    return Object.entries(counts)
      .map(([id, n]) => ({ id, n, name: users.find(u => String(u.id) === id)?.name ?? `User ${id}` }))
      .sort((a, b) => b.n - a.n);
  }, [all, users]);

  const visible = useMemo(() => {
    if (!personId || personId === 'all') return all;
    return all.filter(e => e.owners.includes(personId));
  }, [all, personId]);

  const byBoard = board => visible
    .filter(e => e.board === board)
    .sort((a, b) => (b.missing.length + b.passed.length) - (a.missing.length + a.passed.length));
  const prospects = byBoard(MISSING_BOARDS.PROSPECT);
  const opps      = byBoard(MISSING_BOARDS.OPP);
  const leads     = byBoard(MISSING_BOARDS.LEAD);
  // Passed dates are only in the field total once they count (see PASSED_DATES_COUNT_FROM)
  const fieldTotal = visible.reduce((n, e) => n + e.count, 0);
  const passedTotal = visible.reduce((n, e) => n + e.passed.length, 0);

  const selectedEntry = selected
    ? visible.find(e => e.item.id === selected.id && e.board === selected.board) ?? null
    : null;

  function handleSaved(entry, columnValues) {
    const key = { [MISSING_BOARDS.PROSPECT]: 'prospects', [MISSING_BOARDS.OPP]: 'opportunities', [MISSING_BOARDS.LEAD]: 'leads' }[entry.board];
    const updatedItem = { ...entry.item, column_values: columnValues };
    setData(prev => ({ ...prev, [key]: prev[key].map(i => (i.id === entry.item.id ? updatedItem : i)) }));
    // Same rules as the list: it stays while a field is empty or a date has passed
    const after = missingEntry(updatedItem, entry.board);
    const outOfScope = !inScope(updatedItem, entry.board);
    if (!after) {
      // Complete: move on to the next record in the same list
      const list = { [MISSING_BOARDS.PROSPECT]: prospects, [MISSING_BOARDS.OPP]: opps, [MISSING_BOARDS.LEAD]: leads }[entry.board];
      const idx = list.findIndex(e => e.item.id === entry.item.id);
      const next = list[idx + 1] ?? list[idx - 1] ?? null;
      setSelected(next ? { id: next.item.id, board: next.board } : null);
      setToast(outOfScope
        ? `${entry.item.name} saved and removed from the list (${STATUS_COLUMN[entry.board].label.toLowerCase()} changed) ✓`
        : `${entry.item.name} is complete ✓`);
    } else {
      const parts = [];
      if (after.missing.length) parts.push(`${after.missing.length} still to fill in`);
      if (after.passed.length) parts.push(`${after.passed.length} date${after.passed.length !== 1 ? 's' : ''} passed`);
      setToast(`Saved · ${parts.join(' · ')}`);
    }
    setTimeout(() => setToast(''), 3000);
  }

  const loading = !data && !error;
  const accountSlug = me?.account?.slug ?? '';
  const isMe = personId && me && personId === String(me.id);

  function Section({ board, entries }) {
    const cfg = BOARD_CFG[board];
    return (
      <div>
        <div className="flex items-center gap-3 px-4 py-2.5 bg-canvas rounded-xl border border-line mb-2">
          <span className="w-2 h-2 rounded-full" style={{ background: cfg.accentColor }} />
          <span className="font-heading font-bold text-[14px] flex-1" style={{ color: cfg.accentColor }}>{cfg.label}</span>
          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full text-white tabular-nums" style={{ background: cfg.accentColor }}>{entries.length}</span>
        </div>
        {loading ? (
          <div className="space-y-1">{[1, 2, 3].map(i => <div key={i} className="h-[62px] bg-canvas rounded-xl animate-pulse" />)}</div>
        ) : entries.length === 0 ? (
          <div className="flex items-center justify-center py-6 bg-canvas rounded-xl">
            <p className="text-[13px] text-muted">Nothing missing on {cfg.label.toLowerCase()} ✓</p>
          </div>
        ) : (
          <div className="space-y-1">
            {entries.map(e => (
              <MissingCard
                key={`${e.board}-${e.item.id}`}
                entry={e}
                selected={selected?.id === e.item.id && selected?.board === e.board}
                onClick={() => setSelected({ id: e.item.id, board: e.board })}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <ProgressBar loading={loading} />
      <div className="flex overflow-hidden" style={{ height: 'calc(100vh - 60px)' }}>

        {/* List pane */}
        <div className={`flex flex-col flex-1 min-w-0 ${selectedEntry ? 'hidden sm:flex' : 'flex'}`}>
          <div className="px-6 pt-5 pb-4 flex-shrink-0 border-b border-line">
            <p className="text-[12px] font-semibold tracking-[.08em] uppercase text-emerald mb-0.5">Data Health · UK</p>
            <div className="flex items-end justify-between gap-4">
              <div>
                <h1 className="font-display text-[28px] leading-[1.15] font-semibold tracking-tight">My Missing Data</h1>
                <p className="text-muted text-[13px] mt-1">
                  {loading ? 'Checking your records…'
                    : visible.length === 0 ? 'Everything is filled in. Nice work.'
                    : [
                        `${visible.length} record${visible.length !== 1 ? 's' : ''}`,
                        `${fieldTotal} field${fieldTotal !== 1 ? 's' : ''} to fill in`,
                        passedTotal > 0 ? `${passedTotal} date${passedTotal !== 1 ? 's' : ''} passed` : null,
                      ].filter(Boolean).join(' · ')}
                </p>
              </div>
              <select
                value={personId ?? ''}
                onChange={e => { setPersonId(e.target.value); setSelected(null); }}
                className="px-2.5 py-1.5 bg-canvas border border-line rounded-lg text-[12px] font-medium focus:outline-none focus:border-navy"
              >
                {me && <option value={String(me.id)}>Me ({me.name?.split(' ')[0]})</option>}
                <option value="all">Everyone ({all.length})</option>
                {sortAlpha(owners.filter(o => !me || o.id !== String(me.id)), o => o.name).map(o => (
                  <option key={o.id} value={o.id}>{o.name} ({o.n})</option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
            {error && <div className="text-red text-[13px] bg-red-soft px-4 py-3 rounded-xl">Failed to load: {error}</div>}
            {toast && <div className="text-emerald text-[13px] font-semibold bg-pale px-4 py-2.5 rounded-xl">{toast}</div>}
            <Section board={MISSING_BOARDS.PROSPECT} entries={prospects} />
            <Section board={MISSING_BOARDS.LEAD} entries={leads} />
            <Section board={MISSING_BOARDS.OPP} entries={opps} />
            {!isMe && personId && (
              <p className="text-[11.5px] text-muted text-center">Showing {personId === 'all' ? 'everyone’s' : `${owners.find(o => o.id === personId)?.name ?? 'this person'}’s`} records.</p>
            )}
          </div>
        </div>

        {/* Mobile back button */}
        {selectedEntry && (
          <div className="sm:hidden fixed top-[68px] left-3 z-10">
            <button onClick={() => setSelected(null)} className="px-3 py-1.5 bg-white border border-line rounded-full shadow text-[12px] font-semibold text-navy">← Back</button>
          </div>
        )}

        {/* Sidebar */}
        <div className={`flex-col flex-shrink-0 border-l border-line bg-white overflow-hidden ${
          selectedEntry ? 'flex w-full sm:w-[400px] lg:w-[440px]' : 'hidden sm:flex sm:w-[380px] lg:w-[420px]'
        }`}>
          {selectedEntry ? (
            <FixPanel
              key={`${selectedEntry.board}-${selectedEntry.item.id}`}
              entry={selectedEntry}
              boardCols={boardCols}
              users={users}
              me={me}
              accountSlug={accountSlug}
              onClose={() => setSelected(null)}
              onSaved={handleSaved}
            />
          ) : (
            <div className="flex items-center justify-center h-full text-center px-8">
              <div>
                <p className="font-semibold text-[14px] text-ink">Select a record</p>
                <p className="text-muted text-[13px] mt-1 max-w-[220px] mx-auto">Click any prospect, lead or opportunity to fill in what's missing. It disappears from the list once it's complete.</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
