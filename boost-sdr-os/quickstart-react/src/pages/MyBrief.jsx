import React, { useEffect, useMemo, useState } from 'react';
import ProgressBar from '../components/shared/ProgressBar';
import {
  fetchMyBriefItemsCached,
  markBriefOpened,
  BriefsAccessError,
} from '../api/briefs';
import { groupBriefs, parseBriefText, briefCopyText } from '../utils/briefs';
import { ukToday } from '../utils/ukDate';

const EMPTY_TEXT = 'No brief yet. It arrives after your Daily sales brief runs.';
const NO_ACCESS_TEXT = 'Ask Sam for access to Sally Briefs';

// '2026-12-14' → 'Mon 14 Dec'
function dayLabel(iso, today) {
  if (iso === today) return 'Today';
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
function longDate(iso) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

// Text with line breaks kept, *bold* and clickable links. Built from React
// text nodes only, so nothing in the brief is ever treated as HTML.
function BriefText({ text, className = '' }) {
  const lines = parseBriefText(text);
  return (
    <div className={`text-[13px] leading-relaxed text-ink ${className}`}>
      {lines.map((segs, i) => (
        <p key={i} className={segs.length ? '' : 'h-3'}>
          {segs.map((s, j) => {
            if (s.type === 'bold') return <strong key={j} className="font-semibold">{s.text}</strong>;
            if (s.type === 'link') {
              return (
                <a key={j} href={s.href} target="_blank" rel="noopener noreferrer" className="text-navy underline underline-offset-2 break-all hover:text-navy-700">
                  {s.text}
                </a>
              );
            }
            return <React.Fragment key={j}>{s.text}</React.Fragment>;
          })}
        </p>
      ))}
    </div>
  );
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The monday iframe can block the clipboard API: fall back to a hidden textarea
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }
}

function CopyButton({ item }) {
  const [state, setState] = useState('');
  async function onCopy() {
    const ok = await copyText(briefCopyText(item));
    setState(ok ? 'Copied' : 'Copy failed');
    setTimeout(() => setState(''), 2000);
  }
  return (
    <button
      onClick={onCopy}
      className="flex-shrink-0 px-3 py-1 rounded-full border border-line bg-white text-[11.5px] font-semibold text-navy hover:bg-canvas transition-colors"
    >
      {state || 'Copy'}
    </button>
  );
}

function ActionCard({ item, n }) {
  return (
    <div className="bg-white border border-line rounded-2xl px-5 py-4 shadow-sm">
      <div className="flex items-start gap-3">
        <span className="flex-shrink-0 w-6 h-6 rounded-full bg-pale text-emerald grid place-items-center text-[12px] font-bold tabular-nums mt-0.5">{n}</span>
        <h3 className="flex-1 min-w-0 font-heading font-semibold text-[15px] text-ink leading-snug break-words">{item.title}</h3>
        <CopyButton item={item} />
      </div>
      {item.detail && <BriefText text={item.detail} className="mt-2 pl-9" />}
    </div>
  );
}

export default function MyBrief({ user }) {
  const [days, setDays]       = useState(null);
  const [error, setError]     = useState(null); // 'access' | message
  const [selected, setSelected] = useState(null);
  const today = ukToday();

  useEffect(() => {
    if (!user?.id) return undefined;
    let live = true;
    fetchMyBriefItemsCached(user.id, { maxAgeMs: 0 })
      .then(items => {
        if (!live) return;
        const grouped = groupBriefs(items, user.id);
        setDays(grouped);
        setSelected(grouped[0]?.date ?? null);
      })
      .catch(e => { if (live) setError(e instanceof BriefsAccessError ? 'access' : e.message); });
    return () => { live = false; };
  }, [user?.id]);

  const day = useMemo(() => days?.find(d => d.date === selected) ?? null, [days, selected]);

  // Looking at today's brief clears the nav badge
  useEffect(() => {
    if (user?.id && day?.date === today) markBriefOpened(user.id, today);
  }, [user?.id, day?.date, today]);

  const loading = !days && !error;

  return (
    <>
      <ProgressBar loading={loading} />
      <div className="max-w-[860px] mx-auto px-6 pt-5 pb-10">
        <p className="text-[12px] font-semibold tracking-[.08em] uppercase text-emerald mb-0.5">Daily sales brief</p>
        <h1 className="font-display text-[28px] leading-[1.15] font-semibold tracking-tight">My Brief</h1>
        <p className="text-muted text-[13px] mt-1">
          {loading ? 'Loading your brief…'
            : day ? `${longDate(day.date)} · ${day.actions.length} action${day.actions.length !== 1 ? 's' : ''}`
            : ' '}
        </p>

        {days?.length > 1 && (
          <div className="flex flex-wrap gap-1.5 mt-4">
            {days.map(d => (
              <button
                key={d.date}
                onClick={() => setSelected(d.date)}
                className={`px-3 py-1.5 rounded-full text-[12px] font-semibold border transition-colors ${
                  d.date === selected ? 'bg-navy text-white border-navy' : 'bg-white text-navy border-line hover:bg-canvas'
                }`}
              >
                {dayLabel(d.date, today)}
              </button>
            ))}
          </div>
        )}

        <div className="mt-5 space-y-3">
          {error === 'access' && (
            <div className="bg-amber-soft text-amber-ink text-[13.5px] font-semibold px-5 py-4 rounded-2xl">{NO_ACCESS_TEXT}</div>
          )}
          {error && error !== 'access' && (
            <div className="text-red text-[13px] bg-red-soft px-4 py-3 rounded-xl">Failed to load: {error}</div>
          )}
          {loading && [1, 2, 3].map(i => <div key={i} className="h-[92px] bg-white border border-line rounded-2xl animate-pulse" />)}
          {days && days.length === 0 && (
            <div className="bg-white border border-line rounded-2xl px-6 py-10 text-center">
              <p className="text-[14px] text-muted">{EMPTY_TEXT}</p>
            </div>
          )}
          {day?.summary && (
            <div className="rounded-2xl px-5 py-4 border border-navy/15" style={{ background: 'linear-gradient(to bottom, #1a385e10, #1a385e05)' }}>
              <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <p className="text-[10.5px] font-bold uppercase tracking-wider text-navy/70">Summary</p>
                  <h2 className="font-heading font-bold text-[16px] text-navy mt-0.5 break-words">{day.summary.title}</h2>
                </div>
                <CopyButton item={day.summary} />
              </div>
              {day.summary.detail && <BriefText text={day.summary.detail} className="mt-2" />}
            </div>
          )}
          {day?.actions.map((item, i) => <ActionCard key={item.id} item={item} n={i + 1} />)}
        </div>
      </div>
    </>
  );
}
