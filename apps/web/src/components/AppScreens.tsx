import { useId, type ReactNode } from 'react';
import { cellsInRect, mulberry32 } from '@/lib/hex';
import { metals, palette, territory } from '@/theme/brand';
import { Icon } from './Icon';

/*
 * The five app tabs in the tour, drawn in HTML in the app's dark scheme with invented runners, groups and places,
 * until real screenshots replace them (public/screens). Designed on a 280 × 600 screen.
 */

export type ScreenId = 'home' | 'map' | 'record' | 'summary' | 'progress' | 'inbox';

function StatusBar() {
  return (
    <div className="flex h-9 items-center justify-between px-5 pt-1 text-[11px] font-bold text-ink">
      <span className="tabular">7:12</span>
      <span className="flex items-center gap-1.5" aria-hidden>
        <span className="flex items-end gap-[2px]">
          {[4, 6, 8, 10].map((h) => (
            <span key={h} className="w-[3px] rounded-sm bg-ink" style={{ height: h }} />
          ))}
        </span>
        <span className="relative h-[10px] w-[20px] rounded-[3px] ring-1 ring-ink/70">
          <span className="absolute inset-[2px] right-[5px] rounded-[1px] bg-ink" />
        </span>
      </span>
    </div>
  );
}

/** The app's five tabs; Go is the raised round button in the middle that opens the recorder. */
const tabs = [
  { id: 'home', icon: 'home', label: 'Home' },
  { id: 'progress', icon: 'progress', label: 'Progress' },
  { id: 'record', icon: 'record', label: 'Go' },
  { id: 'map', icon: 'map', label: 'Map' },
  { id: 'inbox', icon: 'chat', label: 'Messages' }
] as const;

function TabBar({ active }: { active: (typeof tabs)[number]['id'] }) {
  return (
    <div className="absolute inset-x-0 bottom-0 flex h-[62px] items-start justify-around border-t border-white/[0.06] bg-bg/95 px-2 pt-2 backdrop-blur">
      {tabs.map((t) =>
        t.id === 'record' ? (
          <span key={t.id} className={`flex flex-col items-center gap-0.5 text-[9.5px] font-bold ${t.id === active ? 'text-ink' : 'text-muted'}`}>
            <span className="-mt-[22px] grid size-[46px] place-items-center rounded-full border-[3px] border-bg bg-primary-fill text-white shadow-[0_6px_16px_rgba(0,0,0,0.45)]">
              <Icon name={t.icon} size={22} />
            </span>
            {t.label}
          </span>
        ) : (
          <span key={t.id} className={`flex flex-col items-center gap-0.5 text-[9.5px] font-bold ${t.id === active ? 'text-primary' : 'text-subtle'}`}>
            <Icon name={t.icon} size={20} />
            {t.label}
          </span>
        )
      )}
    </div>
  );
}

/** Home: stories, discovery and the community feed (all names and activity are illustrative). */
function HomeScreen() {
  const stories = ['You', 'Mara', 'Dev', 'Kai', 'Nia'];
  return (
    <>
      <StatusBar />
      <div className="flex items-center justify-between px-4 pt-1">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-primary">Loopfield</p>
          <p className="mt-1 text-[19px] font-extrabold text-ink">Your running circle</p>
        </div>
        <span className="grid size-9 place-items-center rounded-full bg-surface text-ink">
          <Icon name="compass" size={18} />
        </span>
      </div>
      <div className="mt-4 flex gap-3 overflow-hidden px-4">
        {stories.map((name, i) => (
          <div key={name} className="flex w-10 shrink-0 flex-col items-center gap-1.5">
            <span className={`grid size-10 place-items-center rounded-full p-[2px] ${i === 0 ? 'bg-surface-alt' : 'bg-gradient-to-br from-orange to-primary'}`}>
              <span className="grid size-full place-items-center rounded-full bg-surface text-[11px] font-extrabold text-ink">{name[0]}</span>
            </span>
            <span className="text-[9px] font-semibold text-muted">{name}</span>
          </div>
        ))}
      </div>
      <div className="mx-4 mt-4 rounded-[18px] bg-surface p-3.5">
        <div className="flex items-center justify-between">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-green-text">Out running</p>
          <span className="text-[10px] font-bold text-muted">City · active runners</span>
        </div>
        <p className="mt-1 text-[14px] font-extrabold text-ink">Your city is moving.</p>
        <p className="mt-1 text-[10.5px] leading-4 text-muted">A city-level count, never a list of live positions.</p>
      </div>
      <div className="mx-4 mt-3 rounded-[18px] bg-surface p-3.5">
        <div className="flex items-center gap-2">
          <span className="grid size-8 place-items-center rounded-full bg-blue-soft text-[11px] font-black text-blue-text">M</span>
          <div>
            <p className="text-[11px] font-extrabold text-ink">Mara</p>
            <p className="text-[9px] font-semibold text-subtle">Shared a run · 2h ago</p>
          </div>
        </div>
        <div className="mt-3 rounded-[14px] bg-surface-alt p-3">
          <p className="text-[10px] font-bold text-primary">5.2 km · Riverside loop</p>
          <p className="mt-1 text-[11px] leading-4 text-ink">A new personal best on the evening route.</p>
        </div>
        <div className="mt-2 flex gap-4 text-[10px] font-bold text-muted">
          <span>♡ 18</span><span>Comment</span><span>Share</span>
        </div>
      </div>
      <TabBar active="home" />
    </>
  );
}


/** A patch of the shared map: your violet land, two rivals and a green route, on the app's hexagon grid. */
const mapCells = (() => {
  const rand = mulberry32(5);
  const blobs = [
    { x: 120, y: 250, r: 62, fill: territory.mineFill, op: 0.8 },
    { x: 210, y: 150, r: 46, fill: territory.rivalHues[0], op: territory.rivalOpacity },
    { x: 60, y: 400, r: 44, fill: territory.rivalHues[1], op: territory.rivalOpacity },
    { x: 220, y: 380, r: 36, fill: territory.rivalHues[2], op: territory.rivalOpacity }
  ];
  return cellsInRect(280, 600, 10.5, 12).flatMap(({ x, y }) => {
    const seed = rand();
    const b = blobs.find((bl) => Math.hypot(x - bl.x, y - bl.y) <= bl.r * (0.85 + seed * 0.3));
    return b ? [{ x, y, fill: b.fill, op: b.op, mine: b.fill === territory.mineFill }] : [];
  });
})();

const hexPoints = (cx: number, cy: number, s: number) =>
  Array.from({ length: 6 }, (_, i) => {
    const a = ((60 * i - 30) * Math.PI) / 180;
    return `${(cx + s * Math.cos(a)).toFixed(1)},${(cy + s * Math.sin(a)).toFixed(1)}`;
  }).join(' ');

function MapField({ className }: { className?: string }) {
  const id = useId();
  return (
    <svg aria-hidden viewBox="0 0 280 600" preserveAspectRatio="xMidYMid slice" className={className}>
      <defs>
        <pattern id={id} width="18.19" height="31.5" patternUnits="userSpaceOnUse" x="-3" y="-6">
          <path d="M9.09 0 18.19 5.25v10.5L9.09 21 0 15.75V5.25zM9.09 21v10.5" fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="0.8" />
        </pattern>
      </defs>
      <rect width="280" height="600" fill={palette.surface} />
      <rect width="280" height="600" fill={`url(#${id})`} />
      {mapCells.map((c) => (
        <polygon
          key={`${c.x}-${c.y}`}
          points={hexPoints(c.x, c.y, 9.2)}
          fill={c.fill}
          fillOpacity={c.op}
          stroke={c.mine ? territory.mineLine : c.fill}
          strokeOpacity={c.mine ? 0.9 : 0.55}
          strokeWidth="0.8"
        />
      ))}
      <path d="M-10 520 C 60 470, 90 470, 140 430 S 230 330, 300 300" fill="none" stroke={territory.routeCasing} strokeWidth="7" strokeLinecap="round" />
      <path d="M-10 520 C 60 470, 90 470, 140 430 S 230 330, 300 300" fill="none" stroke={territory.route} strokeWidth="3.4" strokeLinecap="round" />
    </svg>
  );
}

function Pill({ children, tone = 'ghost' }: { children: ReactNode; tone?: 'ghost' | 'active' | 'violet' }) {
  const cls = tone === 'active' ? 'bg-ink text-block-ink' : tone === 'violet' ? 'bg-primary-soft text-on-primary-soft' : 'bg-bg/80 text-muted ring-1 ring-inset ring-white/10';
  return <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold ${cls}`}>{children}</span>;
}

function MapScreen() {
  return (
    <>
      <MapField className="absolute inset-0 h-full w-full" />
      <div className="absolute inset-x-0 top-0 bg-gradient-to-b from-bg/90 to-transparent pb-6">
        <StatusBar />
        <div className="flex gap-1.5 px-4 pt-1">
          <Pill tone="active">Everyone</Pill>
          <Pill>City</Pill>
          <Pill>Friends</Pill>
          <Pill>Group</Pill>
        </div>
      </div>
      <span className="absolute left-[128px] top-[246px] grid size-4 place-items-center rounded-full bg-orange shadow-[0_0_0_6px_rgba(255,122,26,0.25)]" />
      <div className="absolute inset-x-2 bottom-[70px] rounded-[20px] bg-surface/95 p-3.5 shadow-[var(--lf-shadow-floating)] ring-1 ring-white/10">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[13px] font-extrabold text-ink">Riverside</p>
            <p className="text-[10.5px] font-semibold text-muted">You hold 184 cells here</p>
          </div>
          <Pill tone="violet">
            <Icon name="hexagon" size={11} /> Yours
          </Pill>
        </div>
        <div className="mt-3 flex h-9 items-center justify-center rounded-full bg-primary-fill text-[12px] font-bold text-white">Start territory run</div>
      </div>
      <TabBar active="map" />
    </>
  );
}

function RecordScreen() {
  return (
    <>
      <StatusBar />
      <div className="flex items-center justify-between px-4 pt-1">
        <Pill tone="violet">
          <Icon name="hexagon" size={11} /> Territory run
        </Pill>
        <span className="flex items-center gap-1 text-[10px] font-bold text-green-text">
          <span className="size-1.5 rounded-full bg-green" /> GPS good
        </span>
      </div>
      <div className="px-5 pt-6">
        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-subtle">Distance</p>
        <p className="font-display text-[76px] font-black italic leading-[0.9] tracking-[-0.04em] text-ink tabular">
          5.21<span className="ml-1 text-[18px] not-italic text-muted">km</span>
        </p>
        <div className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4">
          {[
            ['Time', '27:48'],
            ['Pace', '5:20 /km'],
            ['Cells', '+66'],
            ['Heart', 'on phone']
          ].map(([k, v]) => (
            <div key={k}>
              <p className="text-[9.5px] font-bold uppercase tracking-[0.14em] text-subtle">{k}</p>
              <p className={`mt-0.5 text-[20px] font-extrabold tracking-[-0.02em] tabular ${k === 'Cells' ? 'text-primary' : 'text-ink'}`}>{v}</p>
            </div>
          ))}
        </div>
      </div>
      <div className="relative mx-4 mt-6 h-[150px] overflow-hidden rounded-[18px] ring-1 ring-white/10">
        <MapField className="absolute inset-0 h-full w-full scale-150" />
        <svg aria-hidden viewBox="0 0 248 150" className="absolute inset-0 h-full w-full">
          <path d="M70 110 C 40 80, 60 30, 120 28 S 210 50, 196 96 S 120 132, 92 122" fill="none" stroke={territory.routeCasing} strokeWidth="8" strokeLinecap="round" />
          <path d="M70 110 C 40 80, 60 30, 120 28 S 210 50, 196 96 S 120 132, 92 122" fill="none" stroke={territory.path} strokeWidth="4" strokeLinecap="round" />
          <path d="M92 122 L70 110" stroke={territory.closing} strokeWidth="4" strokeDasharray="2 6" strokeLinecap="round" />
          <circle cx="70" cy="110" r="5" fill={palette.surfaceSunken} stroke={territory.start} strokeWidth="2.5" />
          <circle cx="92" cy="122" r="5" fill={palette.orange} />
        </svg>
      </div>
      <div className="mt-6 flex items-center justify-center gap-5">
        <span className="grid size-12 place-items-center rounded-full bg-surface-alt text-ink">
          <span className="size-3.5 rounded-[3px] bg-ink" />
        </span>
        <span className="grid size-[68px] place-items-center rounded-full bg-orange text-block-ink shadow-[0_0_0_8px_rgba(255,122,26,0.18)]">
          <span className="flex gap-1.5">
            <span className="h-5 w-[5px] rounded-sm bg-block-ink" />
            <span className="h-5 w-[5px] rounded-sm bg-block-ink" />
          </span>
        </span>
        <span className="grid size-12 place-items-center rounded-full bg-surface-alt text-ink">
          <Icon name="map" size={18} />
        </span>
      </div>
    </>
  );
}

function SummaryScreen() {
  const splits = [5.45, 5.28, 5.12, 5.3, 5.18];
  return (
    <>
      <StatusBar />
      <div className="px-4 pt-2">
        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-subtle">Thu · 18:40</p>
        <p className="mt-1 text-[18px] font-extrabold tracking-[-0.02em] text-ink">Evening canal loop</p>
      </div>
      <div className="relative mx-4 mt-3 h-[190px] overflow-hidden rounded-[20px] ring-1 ring-white/10">
        <MapField className="absolute inset-0 h-full w-full scale-[1.7] [transform-origin:43%_42%]" />
        <div className="absolute inset-x-3 bottom-3 flex items-end justify-between">
          <p className="font-display text-[44px] font-black italic leading-none tracking-[-0.03em] text-primary [text-shadow:0_2px_14px_rgba(11,12,14,0.9)]">
            +66
            <span className="ml-1.5 align-middle text-[10px] font-bold not-italic uppercase tracking-[0.14em] text-on-primary-soft">cells</span>
          </p>
          <Pill tone="active">
            <Icon name="check" size={11} /> Closed
          </Pill>
        </div>
      </div>
      <div className="mx-4 mt-3 grid grid-cols-3 gap-2">
        {[
          ['Distance', '5.21 km'],
          ['Time', '27:48'],
          ['Pace', '5:20']
        ].map(([k, v]) => (
          <div key={k} className="rounded-2xl bg-surface px-2.5 py-2">
            <p className="text-[9px] font-bold uppercase tracking-[0.12em] text-subtle">{k}</p>
            <p className="mt-0.5 text-[14px] font-extrabold text-ink tabular">{v}</p>
          </div>
        ))}
      </div>
      <div className="mx-4 mt-3 rounded-2xl bg-surface p-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-subtle">Splits</p>
        <ul className="mt-2 grid gap-1.5">
          {splits.map((s, i) => (
            <li key={i} className="flex items-center gap-2 text-[10.5px] font-bold text-muted tabular">
              <span className="w-3">{i + 1}</span>
              <span className="h-2 rounded-full bg-blue" style={{ width: `${(5.6 - s) * 260 + 40}px` }} />
              <span className="ml-auto text-ink">{`${Math.floor(s)}:${String(Math.round((s % 1) * 60)).padStart(2, '0')}`}</span>
            </li>
          ))}
        </ul>
      </div>
      <TabBar active="record" />
    </>
  );
}

function ProgressScreen() {
  const pct = 23.4 / 30;
  const r = 44;
  const c = 2 * Math.PI * r;
  return (
    <>
      <StatusBar />
      <p className="px-4 pt-2 text-[18px] font-extrabold tracking-[-0.02em] text-ink">Progress</p>
      <div className="mx-4 mt-3 flex items-center gap-4 rounded-[20px] bg-surface p-4">
        <svg aria-hidden width="104" height="104" viewBox="0 0 104 104" className="shrink-0 -rotate-90">
          <circle cx="52" cy="52" r={r} fill="none" stroke={palette.greenSoft} strokeWidth="10" />
          <circle cx="52" cy="52" r={r} fill="none" stroke={palette.green} strokeWidth="10" strokeLinecap="round" strokeDasharray={`${c * pct} ${c}`} />
        </svg>
        <div>
          <p className="text-[9.5px] font-bold uppercase tracking-[0.14em] text-green-text">Weekly goal</p>
          <p className="mt-1 font-display text-[30px] font-black italic leading-none text-ink tabular">23.4</p>
          <p className="text-[11px] font-semibold text-muted">of 30 km</p>
        </div>
      </div>
      <div className="mx-4 mt-3 rounded-[20px] bg-surface p-3.5">
        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-subtle">Personal bests</p>
        <ul className="mt-2 divide-y divide-white/[0.06]">
          {[
            ['5K', '24:10'],
            ['10K', '51:37'],
            ['Longest run', '14.2 km']
          ].map(([k, v]) => (
            <li key={k} className="flex items-center justify-between py-2 text-[12px] font-bold">
              <span className="text-muted">{k}</span>
              <span className="text-ink tabular">{v}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="mx-4 mt-3 rounded-[20px] bg-surface p-3.5">
        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-magenta">Badges</p>
        <div className="mt-2.5 flex justify-between">
          {(['bronze', 'silver', 'gold', 'platinum'] as const).map((m) => (
            <svg key={m} aria-hidden width="44" height="44" viewBox="0 0 100 100">
              <defs>
                <linearGradient id={`mini-${m}`} x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor={metals[m][0]} />
                  <stop offset="0.55" stopColor={metals[m][1]} />
                  <stop offset="1" stopColor={metals[m][2]} />
                </linearGradient>
              </defs>
              <path d="M50 3 90.7 26.5v47L50 97 9.3 73.5v-47z" fill={`url(#mini-${m})`} />
              <path d="M50 18 77.7 34v32L50 82 22.3 66V34z" fill="none" stroke={metals[m][0]} strokeOpacity="0.8" strokeWidth="3" />
            </svg>
          ))}
        </div>
      </div>
      <TabBar active="progress" />
    </>
  );
}


/** Messages: private conversations and group chats; all names and message content are illustrative. */
function MessagesScreen() {
  const conversations = [
    { initials: 'M', name: 'Mara', preview: 'Canal loop tomorrow?', time: '2m', unread: true },
    { initials: 'NO', name: 'Night Owls RC', preview: 'Dev: I will bring the new runners', time: '18m', unread: true },
    { initials: 'K', name: 'Kai', preview: 'That route title is yours to take.', time: '1h', unread: false },
    { initials: 'HC', name: 'Harbour Crew', preview: 'Race details are pinned in the group.', time: '3h', unread: false }
  ];
  return (
    <>
      <StatusBar />
      <div className="flex items-center justify-between px-4 pt-2">
        <p className="text-[19px] font-extrabold text-ink">Messages</p>
        <span className="grid size-8 place-items-center rounded-full bg-primary-soft text-primary">
          <Icon name="plus" size={17} />
        </span>
      </div>
      <div className="mx-4 mt-4 flex gap-2">
        <Pill tone="active">Chats</Pill>
        <Pill>Requests</Pill>
        <Pill>Archived</Pill>
      </div>
      <ul className="mt-3 divide-y divide-white/[0.06] px-4">
        {conversations.map((item, i) => (
          <li key={item.name} className="flex items-center gap-3 py-3">
            <span className={`grid size-10 shrink-0 place-items-center rounded-full text-[11px] font-black ${i % 2 ? 'bg-blue-soft text-blue-text' : 'bg-primary-soft text-on-primary-soft'}`}>
              {item.initials}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center justify-between gap-2">
                <span className="truncate text-[11.5px] font-extrabold text-ink">{item.name}</span>
                <span className="text-[9px] font-semibold text-subtle">{item.time}</span>
              </span>
              <span className="mt-1 block truncate text-[10px] font-medium text-muted">{item.preview}</span>
            </span>
            {item.unread ? <span className="size-2 rounded-full bg-primary" /> : null}
          </li>
        ))}
      </ul>
      <div className="mx-4 mt-3 rounded-[16px] bg-surface p-3">
        <p className="text-[9.5px] font-bold uppercase tracking-[0.14em] text-subtle">Keep it yours</p>
        <p className="mt-1 text-[10px] leading-4 text-muted">Message requests, privacy controls and group conversations in one place.</p>
      </div>
      <TabBar active="inbox" />
    </>
  );
}

export function AppScreen({ id }: { id: ScreenId }) {
  switch (id) {
    case 'home':
      return <HomeScreen />;
    case 'map':
      return <MapScreen />;
    case 'record':
      return <RecordScreen />;
    case 'summary':
      return <SummaryScreen />;
    case 'progress':
      return <ProgressScreen />;
    case 'inbox':
      return <MessagesScreen />;
  }
}
