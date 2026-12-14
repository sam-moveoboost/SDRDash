import React from 'react';
import { sortAlpha } from '../../utils/sortOptions';

// Pick any number of labels from a dropdown column: chosen labels show as
// chips (× removes one) and a select underneath adds another.
export default function MultiSelect({ value = [], options = [], onChange, dirty, invalid }) {
  const remaining = sortAlpha(options.filter(o => !value.includes(o)));
  const border = invalid ? 'border-red' : dirty ? 'border-navy bg-pale/30' : 'border-line';
  return (
    <div className={`w-full border rounded-xl px-2 py-1.5 bg-white transition-colors ${border}`}>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-1">
          {value.map(v => (
            <span key={v} className="inline-flex items-center gap-1 text-[12px] font-semibold pl-2 pr-1 py-0.5 rounded-md bg-pale text-navy">
              {v}
              <button
                type="button"
                aria-label={`Remove ${v}`}
                onClick={() => onChange(value.filter(x => x !== v))}
                className="w-4 h-4 grid place-items-center rounded hover:bg-navy/10 text-navy/70"
              >×</button>
            </span>
          ))}
        </div>
      )}
      <select
        value=""
        onChange={e => { if (e.target.value) onChange([...value, e.target.value]); }}
        className="w-full text-[13px] bg-transparent focus:outline-none py-0.5 text-muted"
      >
        <option value="">{value.length ? 'Add another…' : 'Choose…'}</option>
        {remaining.map(o => <option key={o} value={o}>{o}</option>)}
      </select>
    </div>
  );
}
