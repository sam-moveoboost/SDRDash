// ── monday dropdown columns ───────────────────────────────────────
// A dropdown column holds any number of labels. Its settings list them as
// [{ id, name }] (plus deactivated_labels), and an item's value is
// {"ids":[…]}. The app works with label names and saves { labels: [...] }.

// Active label names of a dropdown column, in board order
export function dropdownOptions(column) {
  if (!column?.settings_str) return [];
  try {
    const s = JSON.parse(column.settings_str);
    if (!Array.isArray(s.labels)) return [];
    const off = new Set((s.deactivated_labels ?? []).map(String));
    return s.labels
      .filter(l => l?.name && String(l.name).trim() && !off.has(String(l.id)))
      .map(l => l.name);
  } catch { return []; }
}

// The label names an item has in a dropdown column. Reads the ids from the
// value when the column settings are known (names can contain commas), and
// falls back to splitting the text.
export function dropdownSelected(item, columnId, column) {
  const cv = item?.column_values?.find(c => c.id === columnId);
  if (!cv) return [];
  if (column?.settings_str && cv.value) {
    try {
      const ids = (JSON.parse(cv.value)?.ids ?? []).map(String);
      const labels = JSON.parse(column.settings_str).labels ?? [];
      const names = ids.map(id => labels.find(l => String(l.id) === id)?.name).filter(Boolean);
      if (names.length) return names;
    } catch { /* fall back to the text */ }
  }
  return (cv.text ?? '').split(',').map(s => s.trim()).filter(Boolean);
}

export function sameSelection(a = [], b = []) {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every(x => set.has(x));
}
