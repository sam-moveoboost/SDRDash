import { describe, it, expect } from 'vitest';
import {
  MISSING_BOARDS,
  PASSED_DATES_COUNT_FROM,
  buildMissingList,
  missingEntry,
  editableFields,
  valuesToSave,
  ukToday,
  wonGaps,
} from './missingData';

const OPP = MISSING_BOARDS.OPP;
const ids = fields => fields.map(f => f.id);

// Noon UK time on a given day
const at = day => Date.parse(`${day}T12:00:00Z`);
const NOW = at('2026-12-14');

function col(id, text, value) {
  return { id, text, value: value === undefined ? null : JSON.stringify(value) };
}
const dateCol = (id, d) => col(id, d, d ? { date: d } : undefined);

// An opportunity with every field filled in. Override columns by id.
function opp(overrides = {}) {
  const base = {
    color_mkz28c27: col('color_mkz28c27', 'Proposal', { index: 1 }),
    deal_expected_close_date: dateCol('deal_expected_close_date', '2027-03-31'),
    color_mm5phjr9: col('color_mm5phjr9', 'Pipeline'),
    numeric_mm5pgbax: col('numeric_mm5pgbax', '40'),
    color_mkz2atw5: col('color_mkz2atw5', 'New Business'),
    numeric_mm1j3hkq: col('numeric_mm1j3hkq', '12000'),
    text_mkz2m8qz: col('text_mkz2m8qz', 'Send proposal'),
    date_mkz2b26d: dateCol('date_mkz2b26d', '2027-01-20'),
    email: col('email', 'a@b.com'),
    color_mkzaet62: col('color_mkzaet62', 'Inbound'),
    color_mkza93q9: col('color_mkza93q9', 'Demo'),
    deal_owner: col('deal_owner', 'Sam', { personsAndTeams: [{ id: 7, kind: 'person' }] }),
    color_mkz2wqw4: col('color_mkz2wqw4', 'Inbound'),
    dropdown_mkz4ve72: col('dropdown_mkz4ve72', 'Healthcare', { ids: [21] }),
    dropdown_mm1ad53y: col('dropdown_mm1ad53y', 'Expansion', { ids: [4] }),
    dropdown_mm1akj8y: col('dropdown_mm1akj8y', 'Administration', { ids: [14] }),
    dropdown_mm4xjwjm: col('dropdown_mm4xjwjm', 'PS Code (Daily)', { ids: [7] }),
  };
  Object.entries(overrides).forEach(([id, c]) => { if (c === null) delete base[id]; else base[id] = c; });
  return { id: '1', name: 'Acme', column_values: Object.values(base) };
}
const close = d => ({ deal_expected_close_date: dateCol('deal_expected_close_date', d) });
const stage = s => ({ color_mkz28c27: col('color_mkz28c27', s, { index: 9 }) });
const noType = { color_mkz2atw5: col('color_mkz2atw5', ''), numeric_mm1j3hkq: col('numeric_mm1j3hkq', '') };

describe('ukToday', () => {
  it('uses UK time, not UTC', () => {
    // 23:30 UTC on 30 June is 00:30 BST on 1 July
    expect(ukToday(Date.parse('2026-06-30T23:30:00Z'))).toBe('2026-07-01');
    expect(ukToday(Date.parse('2026-12-14T23:30:00Z'))).toBe('2026-12-14');
  });
});

describe('passed dates', () => {
  it('a complete deal is not listed', () => {
    expect(missingEntry(opp(), OPP, NOW)).toBeNull();
  });

  it('flags a close date of yesterday', () => {
    const e = missingEntry(opp(close('2026-12-13')), OPP, NOW);
    expect(e).not.toBeNull();
    expect(e.missing).toEqual([]);
    expect(e.passed).toEqual([{ field: expect.objectContaining({ id: 'deal_expected_close_date' }), date: '2026-12-13' }]);
  });

  it('does not flag today or tomorrow', () => {
    expect(missingEntry(opp(close('2026-12-14')), OPP, NOW)).toBeNull();
    expect(missingEntry(opp(close('2026-12-15')), OPP, NOW)).toBeNull();
  });

  it('flags the Next Step Date too', () => {
    const e = missingEntry(opp({ date_mkz2b26d: dateCol('date_mkz2b26d', '2026-11-01') }), OPP, NOW);
    expect(e.passed.map(p => p.field.id)).toEqual(['date_mkz2b26d']);
  });

  it('does not flag passed dates when Stage is On hold, Won or Lost', () => {
    expect(missingEntry(opp({ ...close('2026-12-01'), ...stage('On hold') }), OPP, NOW)).toBeNull();
    // Won and Lost are out of scope altogether
    expect(missingEntry(opp({ ...close('2026-12-01'), ...stage('Won') }), OPP, NOW)).toBeNull();
    expect(missingEntry(opp({ ...close('2026-12-01'), ...stage('Lost') }), OPP, NOW)).toBeNull();
  });

  it('On hold still lists empty fields, without the passed date', () => {
    const e = missingEntry(opp({ ...close('2026-12-01'), ...stage('On hold'), text_mkz2m8qz: col('text_mkz2m8qz', '') }), OPP, NOW);
    expect(ids(e.missing)).toEqual(['text_mkz2m8qz']);
    expect(e.passed).toEqual([]);
  });

  it('is a warning only on 7 January 2027 and counts from 8 January 2027', () => {
    expect(PASSED_DATES_COUNT_FROM).toBe('2027-01-08');
    const item = opp(close('2027-01-02'));
    const data = { prospects: [], leads: [], opportunities: [item] };

    const on7th = missingEntry(item, OPP, at('2027-01-07'));
    expect(on7th.passed).toHaveLength(1);
    expect(on7th.count).toBe(0);
    // the nav badge counts records with count > 0
    expect(buildMissingList(data, at('2027-01-07')).filter(e => e.count > 0)).toHaveLength(0);

    const on8th = missingEntry(item, OPP, at('2027-01-08'));
    expect(on8th.count).toBe(1);
    expect(buildMissingList(data, at('2027-01-08')).filter(e => e.count > 0)).toHaveLength(1);
  });

  it('switches over at midnight UK time on 8 January', () => {
    const item = opp(close('2027-01-02'));
    expect(missingEntry(item, OPP, Date.parse('2027-01-07T23:59:00Z')).count).toBe(0);
    expect(missingEntry(item, OPP, Date.parse('2027-01-08T00:00:00Z')).count).toBe(1);
  });

  it('adds passed-date fields to what the sidebar saves', () => {
    const e = missingEntry(opp(close('2026-12-01')), OPP, NOW);
    expect(ids(editableFields(e))).toEqual(['deal_expected_close_date']);
  });
});

describe('value when Type of Deal is empty', () => {
  it('flags the value as not captured, without a second missing item', () => {
    const e = missingEntry(opp(noType), OPP, NOW);
    expect(e.valuePending).toBe(true);
    expect(ids(e.missing)).toEqual(['color_mkz2atw5']);
    expect(e.count).toBe(1);
  });

  it('does not flag the value when one is already filled', () => {
    const e = missingEntry(opp({ color_mkz2atw5: col('color_mkz2atw5', '') }), OPP, NOW);
    expect(e.valuePending).toBe(false);
  });

  it('reveals the value fields for the chosen type, straight after Type of Deal', () => {
    const e = missingEntry(opp({ ...noType, text_mkz2m8qz: col('text_mkz2m8qz', '') }), OPP, NOW);
    expect(ids(editableFields(e))).toEqual(['color_mkz2atw5', 'text_mkz2m8qz']);
    expect(ids(editableFields(e, 'PS'))).toEqual(['color_mkz2atw5', 'numeric_mkz3h4rp', 'color_mm4xexb2', 'text_mkz2m8qz']);
    expect(ids(editableFields(e, 'New Business'))).toEqual(['color_mkz2atw5', 'numeric_mm1j3hkq', 'text_mkz2m8qz']);
  });

  it('does not ask again for a value field already filled', () => {
    const e = missingEntry(opp({ ...noType, numeric_mkz3h4rp: col('numeric_mkz3h4rp', '5000') }), OPP, NOW);
    expect(ids(editableFields(e, 'PS'))).toEqual(['color_mkz2atw5', 'color_mm4xexb2']);
  });

  it('switching PS to ARR before saving does not write the PS values', () => {
    const e = missingEntry(opp(noType), OPP, NOW);
    const typed = {
      color_mkz2atw5: '3',          // now the ARR type
      numeric_mkz3h4rp: '5000',     // typed while PS was chosen
      color_mm4xexb2: '1',          // typed while PS was chosen
      numeric_mm1j3hkq: '24000',
    };
    expect(valuesToSave(editableFields(e, 'New Business'), typed)).toEqual({
      color_mkz2atw5: '3',
      numeric_mm1j3hkq: '24000',
    });
    // and the other way round
    expect(valuesToSave(editableFields(e, 'PS'), typed)).toEqual({
      color_mkz2atw5: '3',
      numeric_mkz3h4rp: '5000',
      color_mm4xexb2: '1',
    });
  });

  it('asks for the value once the type is saved', () => {
    const e = missingEntry(opp({ color_mkz2atw5: col('color_mkz2atw5', 'PS'), numeric_mm1j3hkq: col('numeric_mm1j3hkq', '') }), OPP, NOW);
    expect(ids(e.missing)).toEqual(['numeric_mkz3h4rp', 'color_mm4xexb2']);
    expect(e.valuePending).toBe(false);
  });
});

describe('fields monday needs to move a deal to Won', () => {
  const empty = id => ({ [id]: col(id, '') });

  it('asks for Industry, Use-Case, Departments, Products and ARR Source Type on open deals', () => {
    const e = missingEntry(opp({
      ...empty('dropdown_mkz4ve72'), ...empty('dropdown_mm1ad53y'), ...empty('dropdown_mm1akj8y'),
      ...empty('dropdown_mm4xjwjm'), ...empty('color_mkz2wqw4'),
    }), OPP, NOW);
    expect(ids(e.missing)).toEqual(['dropdown_mkz4ve72', 'dropdown_mm1ad53y', 'dropdown_mm1akj8y', 'dropdown_mm4xjwjm', 'color_mkz2wqw4']);
  });

  it('counts ARR Source Type "Not Set" as empty', () => {
    const e = missingEntry(opp({ color_mkz2wqw4: col('color_mkz2wqw4', 'Not Set') }), OPP, NOW);
    expect(ids(e.missing)).toEqual(['color_mkz2wqw4']);
  });

  it('does not list SF Registration in advance', () => {
    expect(missingEntry(opp(), OPP, NOW)).toBeNull();
  });

  it('asks for SF Registration first when moving to Won', () => {
    const item = opp({ ...empty('dropdown_mm4xjwjm') });
    expect(ids(wonGaps(item))).toEqual(['color_mm01sykt', 'dropdown_mm4xjwjm']);
    const e = missingEntry(item, OPP, NOW);
    expect(ids(editableFields(e, '', { movingToWon: true }))).toEqual(['dropdown_mm4xjwjm', 'color_mm01sykt']);
    expect(ids(editableFields(e))).toEqual(['dropdown_mm4xjwjm']);
  });

  it('counts values chosen but not yet saved', () => {
    const item = opp({ ...empty('dropdown_mm4xjwjm') });
    expect(wonGaps(item, { color_mm01sykt: 'Logged', dropdown_mm4xjwjm: ['Claude'] })).toEqual([]);
    expect(ids(wonGaps(item, { color_mm01sykt: 'Logged', dropdown_mm4xjwjm: [] }))).toEqual(['dropdown_mm4xjwjm']);
    expect(ids(wonGaps(opp({ color_mm01sykt: col('color_mm01sykt', 'Logged') }), { color_mkz2wqw4: 'Not Set' }))).toEqual(['color_mkz2wqw4']);
  });

  it('saves lists of dropdown labels', () => {
    const e = missingEntry(opp({ ...empty('dropdown_mm4xjwjm') }), OPP, NOW);
    expect(valuesToSave(editableFields(e), { dropdown_mm4xjwjm: [] })).toEqual({});
    expect(valuesToSave(editableFields(e), { dropdown_mm4xjwjm: ['Claude', 'Retainer'] })).toEqual({ dropdown_mm4xjwjm: ['Claude', 'Retainer'] });
  });
});

describe('leads and prospects are unchanged', () => {
  it('lists a lead with an empty field and never a passed date', () => {
    const lead = { id: 'L1', name: 'Lead', created_at: '2026-12-01T00:00:00Z', column_values: [
      col('lead_status', 'Contacted'), col('lead_company', 'Acme'), col('lead_email', ''),
      col('color_mkwrdphn', 'Inbound'), col('color_mkxeqbfx', 'Demo'),
    ] };
    const e = missingEntry(lead, MISSING_BOARDS.LEAD, NOW);
    expect(ids(e.missing)).toEqual(['lead_email']);
    expect(e.passed).toEqual([]);
    expect(e.count).toBe(1);
  });

  it('skips unworked prospects', () => {
    const p = { id: 'P1', name: 'P', column_values: [col('status', 'New Prospect')] };
    expect(missingEntry(p, MISSING_BOARDS.PROSPECT, NOW)).toBeNull();
  });
});
