import { describe, it, expect } from 'vitest';
import { dropdownOptions, dropdownSelected, sameSelection } from './dropdown';

const column = { settings_str: JSON.stringify({ labels: [{ id: 1, name: 'Sales' }, { id: 2, name: 'R&D, Labs' }, { id: 3, name: 'Old' }], deactivated_labels: [3] }) };

describe('dropdown helpers', () => {
  it('lists active labels', () => {
    expect(dropdownOptions(column)).toEqual(['Sales', 'R&D, Labs']);
  });
  it('reads selected names from ids, so commas in names survive', () => {
    const item = { column_values: [{ id: 'd', text: 'Sales, R&D, Labs', value: JSON.stringify({ ids: [1, 2] }) }] };
    expect(dropdownSelected(item, 'd', column)).toEqual(['Sales', 'R&D, Labs']);
    expect(dropdownSelected(item, 'd')).toEqual(['Sales', 'R&D', 'Labs']);
    expect(dropdownSelected({ column_values: [] }, 'd', column)).toEqual([]);
  });
  it('compares selections ignoring order', () => {
    expect(sameSelection(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(sameSelection(['a'], ['a', 'b'])).toBe(false);
  });
});
