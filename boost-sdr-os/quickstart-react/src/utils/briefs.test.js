import { describe, it, expect } from 'vitest';
import { groupBriefs, unopenedActions, parseBriefText, briefCopyText, PREVIOUS_DAYS } from './briefs';

const ME = '101';
const OTHER = '202';
let nextId = 1;
const item = (date, order, repIds = [ME], title = `Item ${nextId}`) =>
  ({ id: String(nextId++), title, repIds, date, order, detail: '' });

describe('groupBriefs', () => {
  it('keeps only my items, even when the board returns everyone (board owner)', () => {
    const items = [
      item('2026-12-14', 0, [ME], 'My summary'),
      item('2026-12-14', 1, [ME], 'My action'),
      item('2026-12-14', 0, [OTHER], 'Their summary'),
      item('2026-12-14', 1, [OTHER], 'Their action'),
      item('2026-12-13', 1, [OTHER], 'Only theirs'),
    ];
    const days = groupBriefs(items, ME);
    expect(days.map(d => d.date)).toEqual(['2026-12-14']);
    expect(days[0].summary.title).toBe('My summary');
    expect(days[0].actions.map(a => a.title)).toEqual(['My action']);
  });

  it('works when the board only returns my items (member)', () => {
    const days = groupBriefs([item('2026-12-14', 2, [ME], 'B'), item('2026-12-14', 1, [ME], 'A')], ME);
    expect(days[0].summary).toBeNull();
    expect(days[0].actions.map(a => a.title)).toEqual(['A', 'B']);
  });

  it('accepts a numeric user id and items shared with another rep', () => {
    const days = groupBriefs([item('2026-12-14', 1, [OTHER, ME], 'Shared')], 101);
    expect(days[0].actions.map(a => a.title)).toEqual(['Shared']);
  });

  it('sorts by Order, items without Order last, newest day first', () => {
    const days = groupBriefs([
      item('2026-12-12', 1, [ME], 'old'),
      item('2026-12-14', null, [ME], 'no order'),
      item('2026-12-14', 3, [ME], 'third'),
      item('2026-12-14', 0, [ME], 'summary'),
      item('2026-12-14', 1, [ME], 'first'),
    ], ME);
    expect(days.map(d => d.date)).toEqual(['2026-12-14', '2026-12-12']);
    expect(days[0].summary.title).toBe('summary');
    expect(days[0].actions.map(a => a.title)).toEqual(['first', 'third', 'no order']);
  });

  it('offers the newest day and the previous 7', () => {
    const items = Array.from({ length: 12 }, (_, i) => item(`2026-12-${String(i + 1).padStart(2, '0')}`, 1));
    const days = groupBriefs(items, ME);
    expect(days).toHaveLength(PREVIOUS_DAYS + 1);
    expect(days[0].date).toBe('2026-12-12');
    expect(days.at(-1).date).toBe('2026-12-05');
  });

  it('is empty when nothing is mine', () => {
    expect(groupBriefs([item('2026-12-14', 1, [OTHER])], ME)).toEqual([]);
  });
});

describe('unopenedActions', () => {
  const days = groupBriefs([item('2026-12-14', 0), item('2026-12-14', 1), item('2026-12-14', 2)], ME);
  it('counts the actions in an unopened brief for today, not the summary', () => {
    expect(unopenedActions(days, '2026-12-14', '')).toBe(2);
    expect(unopenedActions(days, '2026-12-14', '2026-12-13')).toBe(2);
  });
  it('is 0 once opened today, or when the newest brief is not today', () => {
    expect(unopenedActions(days, '2026-12-14', '2026-12-14')).toBe(0);
    expect(unopenedActions(days, '2026-12-15', '')).toBe(0);
    expect(unopenedActions([], '2026-12-14', '')).toBe(0);
  });
});

describe('parseBriefText', () => {
  it('keeps line breaks, including blank lines', () => {
    expect(parseBriefText('one\r\ntwo\n\nfour')).toEqual([
      [{ type: 'text', text: 'one' }],
      [{ type: 'text', text: 'two' }],
      [],
      [{ type: 'text', text: 'four' }],
    ]);
  });

  it('turns *text* into bold and URLs into links, leaving trailing punctuation out', () => {
    expect(parseBriefText('Call *Jo* today, see https://x.monday.com/boards/1/pulses/2.')).toEqual([[
      { type: 'text', text: 'Call ' },
      { type: 'bold', text: 'Jo' },
      { type: 'text', text: ' today, see ' },
      { type: 'link', text: 'https://x.monday.com/boards/1/pulses/2', href: 'https://x.monday.com/boards/1/pulses/2' },
      { type: 'text', text: '.' },
    ]]);
  });

  it('treats HTML as plain text and never links javascript: URLs', () => {
    const [segs] = parseBriefText('<img src=x onerror=alert(1)> javascript:alert(1)');
    expect(segs).toEqual([{ type: 'text', text: '<img src=x onerror=alert(1)> javascript:alert(1)' }]);
  });

  it('leaves a lone asterisk alone', () => {
    expect(parseBriefText('5 * 3')).toEqual([[{ type: 'text', text: '5 * 3' }]]);
  });
});

describe('briefCopyText', () => {
  it('gives the title and plain detail', () => {
    expect(briefCopyText({ title: 'Chase Acme', detail: 'Ask *Jo* for the PO.\nThen book.' }))
      .toBe('Chase Acme\n\nAsk Jo for the PO.\nThen book.');
    expect(briefCopyText({ title: 'Just a title', detail: '' })).toBe('Just a title');
  });
});
