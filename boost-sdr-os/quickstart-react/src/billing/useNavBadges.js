import { useEffect, useMemo, useRef, useState } from 'react';
import { useBilling } from './BillingContext';
import { fetchMissingDataCounted } from '../api/monday';
import { buildMissingList } from '../utils/missingData';
import { fetchMyBriefItemsCached, briefOpenedDate } from '../api/briefs';
import { groupBriefs, unopenedActions } from '../utils/briefs';
import { ukToday } from '../utils/ukDate';

// The numbers shown on the nav tabs: things this person should look at.
//   billing   PS deals to bill + invoices overdue + lines ready to release (red when something is overdue)
//   pipeline  my open deals untouched for 14+ days
//   brief     actions in today's brief, until I open it
//   missing   records I own with gaps to fill (passed dates only once they count, see missingData.js)
// Returns { tabId: { n, title, tone } } for the tabs that have something to show.
export function useNavBadges(user, tab) {
  const { attention, staleDeals } = useBilling();
  const [missing, setMissing] = useState(0);
  const [briefActions, setBriefActions] = useState(0);
  const prevTab = useRef(tab);

  // Missing data is the heaviest count, so it waits a moment after start-up, then refreshes when the
  // person moves between tabs (leaving the Missing Data tab forces a fresh read, since they may have fixed things).
  useEffect(() => {
    if (!user?.id) return undefined;
    let live = true;
    const leftMissing = prevTab.current === 'missing' && tab !== 'missing';
    prevTab.current = tab;
    const run = () => fetchMissingDataCounted({ maxAgeMs: leftMissing ? 0 : tab === 'missing' ? Infinity : 3 * 60 * 1000 })
      .then(data => {
        if (!live) return;
        setMissing(buildMissingList(data).filter(e => e.count > 0 && e.owners.includes(String(user.id))).length);
      })
      .catch(() => {});
    const t = setTimeout(run, 2500);
    return () => { live = false; clearTimeout(t); };
  }, [user?.id, tab]);

  // Today's brief: re-checked on every tab change, so opening the My Brief tab clears it.
  // A board the person cannot read simply shows no badge.
  useEffect(() => {
    if (!user?.id) return undefined;
    let live = true;
    fetchMyBriefItemsCached(user.id)
      .then(items => {
        if (!live) return;
        const today = ukToday();
        setBriefActions(tab === 'brief' ? 0 : unopenedActions(groupBriefs(items, user.id), today, briefOpenedDate(user.id)));
      })
      .catch(() => { if (live) setBriefActions(0); });
    return () => { live = false; };
  }, [user?.id, tab]);

  return useMemo(() => {
    const out = {};
    if (briefActions > 0) {
      out.brief = { n: briefActions, title: `Today's brief: ${briefActions} action${briefActions === 1 ? '' : 's'}`, tone: 'amber' };
    }
    if (attention.total > 0) {
      const parts = [];
      if (attention.deals) parts.push(`${attention.deals} won PS deal${attention.deals === 1 ? '' : 's'} to bill`);
      if (attention.overdue) parts.push(`${attention.overdue} overdue invoice${attention.overdue === 1 ? '' : 's'}`);
      if (attention.release) parts.push(`${attention.release} line${attention.release === 1 ? '' : 's'} ready to release`);
      out.billing = { n: attention.total, title: parts.join(', '), tone: attention.overdue ? 'red' : 'amber' };
    }
    if (staleDeals > 0) {
      out.opportunities = { n: staleDeals, title: `${staleDeals} of your open deals not updated for 14+ days`, tone: 'amber' };
    }
    if (missing > 0) {
      out.missing = { n: missing, title: `${missing} record${missing === 1 ? '' : 's'} of yours with missing data`, tone: 'amber' };
    }
    return out;
  }, [attention, staleDeals, missing, briefActions]);
}
