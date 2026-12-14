import React, { useState, useEffect } from 'react';
import mondaySdk from 'monday-sdk-js';
import { fetchCurrentUser } from './api/monday';
import Scoreboard from './pages/Scoreboard';
import Workflow from './pages/Workflow';
import Events from './pages/Events';
import MissingData from './pages/MissingData';
import MyBrief from './pages/MyBrief';
import OpportunityScoreboard from './pages/OpportunityScoreboard';
import Revenue from './pages/Revenue';
import Billing from './pages/Billing';
import Coaching from './pages/Coaching';
import WonPrompt from './components/billing/WonPrompt';
import { BillingProvider } from './billing/BillingContext';
import { useNavBadges } from './billing/useNavBadges';
import boostLockup from './assets/brand/boost-lockup-white.png';
import './App.css';
import { sortAlpha } from './utils/sortOptions';

const monday = mondaySdk();

const REGIONS = ['All', 'UK', 'US', 'IL', 'UAE'];

function getMonthOptions() {
  const options = [];
  const now = new Date();
  for (let i = 0; i < 6; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    options.push({
      value: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      label: d.toLocaleString('en-GB', { month: 'long', year: 'numeric' }),
    });
  }
  return options;
}

export default function App() {
  const [tab, setTab] = useState('scoreboard');
  const [user, setUser] = useState(null);

  useEffect(() => {
    monday.execute('valueCreatedForUser');
    fetchCurrentUser().then(setUser).catch(() => {});
  }, []);

  return (
    <BillingProvider user={user} onNavigate={setTab}>
      <AppShell tab={tab} setTab={setTab} user={user} />
      <WonPrompt />
    </BillingProvider>
  );
}

function AppShell({ tab, setTab, user }) {
  const badges = useNavBadges(user, tab);
  const [region, setRegion] = useState('UK');
  const [month, setMonth] = useState(getMonthOptions()[0].value);
  const monthOptions = getMonthOptions();

  return (
    <div className="min-h-screen bg-canvas font-body text-ink">
      {/* Top bar */}
      <header className="sticky top-0 z-50 bg-navy text-white flex items-center gap-8 px-8 h-16 shadow-md">
        <div className="flex items-center gap-3 whitespace-nowrap">
          <img src={boostLockup} alt="boost" className="h-[26px] w-auto block" />
          <span className="h-5 w-px bg-white/20" />
          <span className="font-heading text-on-dark/70 text-[13px] font-medium tracking-wide">SDR OS</span>
        </div>

        <nav className="flex gap-1 ml-2 min-w-0 overflow-x-auto [scrollbar-width:none]">
          {[
            { id: 'brief',         label: 'My Brief' },
            { id: 'scoreboard',    label: 'Scoreboard' },
            { id: 'opportunities', label: 'Pipeline' },
            { id: 'revenue',       label: 'Revenue' },
            { id: 'events',        label: 'Events' },
            { id: 'workflow',      label: 'My Work' },
            { id: 'coaching',      label: 'Coaching' },
            { id: 'billing',       label: 'Billing' },
            { id: 'missing',       label: 'My Missing Data' },
          ].map(t => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex-shrink-0 whitespace-nowrap px-3 2xl:px-4 py-2 rounded-full text-sm font-medium transition-colors duration-150 cursor-pointer border-0 outline-none ${
                tab === t.id
                  ? 'bg-pale text-navy'
                  : 'bg-transparent text-on-dark/70 hover:text-white hover:bg-white/10'
              }`}
            >
              {t.label}
              {badges[t.id] && (
                <span
                  title={badges[t.id].title}
                  className={`ml-1.5 inline-grid place-items-center min-w-[18px] h-[18px] px-1 rounded-full text-white text-[10.5px] font-bold align-middle ${badges[t.id].tone === 'red' ? 'bg-red' : 'bg-amber'}`}
                >{badges[t.id].n > 99 ? '99+' : badges[t.id].n}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="ml-auto flex flex-shrink-0 items-center gap-2.5">
          {/* Region filter */}
          <div className="flex items-center gap-1.5 bg-white/10 border border-white/15 text-white text-sm font-medium pl-3.5 pr-2.5 py-1.5 rounded-full">
            <span className="w-1.5 h-1.5 rounded-full bg-pale" />
            <select
              value={region}
              onChange={e => setRegion(e.target.value)}
              className="bg-transparent border-0 text-white text-sm font-medium cursor-pointer outline-none"
            >
              {sortAlpha(REGIONS).map(r => <option key={r} value={r} className="text-ink">{r}</option>)}
            </select>
          </div>

          {/* Month filter (scoreboard only) */}
          {tab === 'scoreboard' && (
            <div className="flex items-center gap-1.5 bg-white/10 border border-white/15 text-white text-sm font-medium pl-3.5 pr-2.5 py-1.5 rounded-full">
              <select
                value={month}
                onChange={e => setMonth(e.target.value)}
                className="bg-transparent border-0 text-white text-sm font-medium cursor-pointer outline-none"
              >
                {monthOptions.map(o => (
                  <option key={o.value} value={o.value} className="text-ink">{o.label}</option>
                ))}
              </select>
            </div>
          )}

          {/* User avatar */}
          {user && (
            <div
              title={user.name}
              className="w-8 h-8 rounded-full bg-pale text-navy grid place-items-center font-heading font-semibold text-sm overflow-hidden ring-2 ring-white/20"
            >
              {user.photo_thumb
                ? <img src={user.photo_thumb} alt={user.name} className="w-full h-full object-cover" />
                : user.name.split(' ').map(n => n[0]).slice(0, 2).join('')}
            </div>
          )}
        </div>
      </header>

      {/* Page content */}
      <main>
        {tab === 'brief'         && <MyBrief user={user} />}
        {tab === 'scoreboard'    && <Scoreboard region={region} month={month} />}
        {tab === 'workflow'      && <Workflow   region={region} user={user} />}
        {tab === 'opportunities' && (
          <OpportunityScoreboard region={region} user={user} />
        )}
        {tab === 'revenue'       && <Revenue region={region} />}
        {tab === 'events'        && <Events user={user} />}
        {tab === 'missing'       && <MissingData user={user} />}
        {tab === 'billing'       && <Billing user={user} />}
        {tab === 'coaching'      && <Coaching user={user} />}
      </main>
    </div>
  );
}
