import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  Activity, ArrowDown, ArrowUp, BarChart3, CalendarDays, ChevronDown, ChevronLeft,
  ChevronRight, CircleHelp, Clock3, Globe2, LayoutDashboard, LogOut, Menu, Monitor,
  Moon, MousePointer2, Search, Settings, ShieldCheck, Users, X,
} from 'lucide-react'
import {
  Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer,
  Tooltip, XAxis, YAxis,
} from 'recharts'
import type { User } from '@supabase/supabase-js'
import { initializeAnalytics, saveConsent } from './lib/tracker'
import { isSupabaseConfigured, supabase } from './lib/supabase'

type Section = 'Overview' | 'Live Visitors' | 'All Visitors' | 'Sessions' | 'Page Analytics' | 'Events' | 'Geographic Analytics' | 'Devices & Browsers' | 'Settings'
type Visitor = {
  visitor_id: string; user_id: string | null; device_category: string | null; browser: string | null
  operating_system: string | null; country: string | null; city: string | null; first_seen_at: string
  last_seen_at: string; screen_resolution: string | null; language: string | null; timezone: string | null
  sessions?: { count: number }[]; page_views?: { count: number }[]
}
type Summary = { visitors: number; unique: number; views: number; newVisitors: number; returning: number; today: number; week: number; month: number; avgDuration: string }
type Profile = { role: string }
type Granularity = 'day' | 'week' | 'month'
type BreakdownRow = { name: string; value: number | string }
type TimeseriesRow = { bucket_start: string; visitors: number | string; page_views: number | string }
type PageSummaryRow = { url: string; views: number | string }

const navigation: { name: Section; icon: typeof LayoutDashboard }[] = [
  { name: 'Overview', icon: LayoutDashboard }, { name: 'Live Visitors', icon: Activity },
  { name: 'All Visitors', icon: Users }, { name: 'Sessions', icon: Clock3 },
  { name: 'Page Analytics', icon: BarChart3 }, { name: 'Events', icon: MousePointer2 },
  { name: 'Geographic Analytics', icon: Globe2 }, { name: 'Devices & Browsers', icon: Monitor },
  { name: 'Settings', icon: Settings },
]
const dateChoices = ['Today', 'Last 7 days', 'Last 30 days', 'Last 90 days', 'Custom range']
const colors = ['#635bff', '#25b8a6', '#f4a642', '#f16b83', '#7892b8']

function dateStart(choice: string) {
  const date = new Date()
  date.setHours(0, 0, 0, 0)
  if (choice === 'Today') return date.toISOString()
  const days = choice === 'Last 7 days' ? 6 : choice === 'Last 90 days' ? 89 : 29
  date.setDate(date.getDate() - days)
  return date.toISOString()
}

function dateEnd(choice: string, customEnd: string) {
  if (choice === 'Custom range' && customEnd) {
    const end = new Date(`${customEnd}T00:00:00`)
    end.setDate(end.getDate() + 1)
    return end.toISOString()
  }
  return new Date().toISOString()
}

function shortDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function display(value: string | null | undefined) {
  return value || '—'
}

export default function App() {
  const [user, setUser] = useState<User | null>(null)
  const [admin, setAdmin] = useState<boolean | null>(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [section, setSection] = useState<Section>('Overview')
  const [range, setRange] = useState('Last 7 days')
  const [granularity, setGranularity] = useState<Granularity>('day')
  const [customStart, setCustomStart] = useState('')
  const [customEnd, setCustomEnd] = useState('')
  const [darkMode, setDarkMode] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [selectedVisitor, setSelectedVisitor] = useState<Visitor | null>(null)
  const [summary, setSummary] = useState<Summary>({ visitors: 0, unique: 0, views: 0, newVisitors: 0, returning: 0, today: 0, week: 0, month: 0, avgDuration: '—' })
  const [visitors, setVisitors] = useState<Visitor[]>([])
  const [visitorTotal, setVisitorTotal] = useState(0)
  const [trend, setTrend] = useState<{ date: string; visitors: number; views: number }[]>([])
  const [devices, setDevices] = useState<{ name: string; value: number }[]>([])
  const [browsers, setBrowsers] = useState<{ name: string; value: number }[]>([])
  const [operatingSystems, setOperatingSystems] = useState<{ name: string; value: number }[]>([])
  const [locations, setLocations] = useState<{ name: string; value: number }[]>([])
  const [pages, setPages] = useState<{ url: string; views: number }[]>([])
  const [events, setEvents] = useState<Record<string, unknown>[]>([])
  const [sessions, setSessions] = useState<Record<string, unknown>[]>([])
  const [liveSessions, setLiveSessions] = useState<Record<string, unknown>[]>([])
  const [liveCount, setLiveCount] = useState(0)
  const [liveSessionCount, setLiveSessionCount] = useState(0)
  const [consent, setConsent] = useState(localStorage.getItem('loctrack_consent'))

  useEffect(() => {
    if (!supabase) { setAuthLoading(false); return }
    void supabase.auth.getSession().then(({ data }) => setUser(data.session?.user ?? null))
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => setUser(session?.user ?? null))
    return () => subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!user || !supabase) { setAdmin(null); setAuthLoading(false); return }
    let active = true
    void supabase.from('profiles').select('role').eq('id', user.id).single()
      .then(({ data, error: profileError }) => {
        if (!active) return
        setAdmin(!profileError && (data as Profile | null)?.role === 'admin')
        setAuthLoading(false)
      })
    return () => { active = false }
  }, [user])

  useEffect(() => {
    if (consent === 'granted') return initializeAnalytics()
    return undefined
  }, [consent])

  const fetchData = useCallback(async () => {
    if (!supabase || !admin) return
    setLoading(true)
    setError('')
    const start = range === 'Custom range' && customStart ? new Date(`${customStart}T00:00:00`).toISOString() : dateStart(range)
    const end = dateEnd(range, customEnd)
    if (range === 'Custom range' && customStart && customEnd && start > new Date(`${customEnd}T23:59:59.999`).toISOString()) {
      setError('The custom range end date must be on or after the start date.')
      setLoading(false)
      return
    }
    const todayStart = dateStart('Today')
    const weekStart = dateStart('Last 7 days')
    const now = new Date().toISOString()
    const monthStartDate = new Date()
    monthStartDate.setHours(0, 0, 0, 0)
    monthStartDate.setDate(1)
    const monthStart = monthStartDate.toISOString()
    let visitorQuery = supabase.from('visitors').select('*, sessions(count), page_views(count)', { count: 'exact' })
      .gte('last_seen_at', start).lt('last_seen_at', end).order('last_seen_at', { ascending: false }).range(page * 20, page * 20 + 19)
    const rawSearch = search.trim()
    const searchTerm = rawSearch.replace(/[(),.%_*\\]/g, '').trim().slice(0, 100)
    if (rawSearch && searchTerm) {
      const filters = [`city.ilike.%${searchTerm}%`, `country.ilike.%${searchTerm}%`]
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(searchTerm)) {
        filters.push(`visitor_id.eq.${searchTerm}`, `user_id.eq.${searchTerm}`)
      }
      visitorQuery = visitorQuery.or(filters.join(','))
    } else if (rawSearch) {
      visitorQuery = visitorQuery.eq('visitor_id', '00000000-0000-0000-0000-000000000000')
    }
    const results = await Promise.all([
      visitorQuery,
      supabase.from('page_views').select('id', { count: 'exact', head: true }).gte('viewed_at', start).lt('viewed_at', end),
      supabase.rpc('analytics_timeseries', { p_since: start, p_until: end, p_granularity: granularity }),
      supabase.rpc('analytics_breakdown', { p_dimension: 'device', p_since: start, p_until: end }),
      supabase.rpc('analytics_top_pages', { p_since: start, p_until: end }),
      supabase.from('sessions').select('*').gte('started_at', start).lt('started_at', end).order('started_at', { ascending: false }).limit(50),
      supabase.from('analytics_events').select('*').gte('occurred_at', start).lt('occurred_at', end).order('occurred_at', { ascending: false }).limit(50),
      supabase.rpc('analytics_summary', { p_since: start, p_until: end }),
      supabase.from('sessions').select('id', { count: 'exact', head: true }).gte('started_at', todayStart).lt('started_at', now),
      supabase.from('sessions').select('id', { count: 'exact', head: true }).gte('started_at', weekStart).lt('started_at', now),
      supabase.from('sessions').select('id', { count: 'exact', head: true }).gte('started_at', monthStart).lt('started_at', now),
      supabase.rpc('analytics_breakdown', { p_dimension: 'browser', p_since: start, p_until: end }),
      supabase.rpc('analytics_breakdown', { p_dimension: 'operating_system', p_since: start, p_until: end }),
      supabase.rpc('analytics_breakdown', { p_dimension: 'country', p_since: start, p_until: end }),
    ])
    const [visitorResult, viewResult, dailyResult, deviceResult, pageResult, sessionResult, eventResult, statsResult, todayResult, weekResult, monthResult, browserResult, systemResult, countryResult] = results
    const failure = visitorResult.error || viewResult.error || dailyResult.error || deviceResult.error || pageResult.error || sessionResult.error || eventResult.error || statsResult.error || todayResult.error || weekResult.error || monthResult.error || browserResult.error || systemResult.error || countryResult.error
    if (failure) {
      setError(failure.message)
      setLoading(false)
      return
    }
    const visitorRows = (visitorResult.data ?? []) as Visitor[]
    const trendRows = ((dailyResult.data ?? []) as TimeseriesRow[]).map(row => {
      const bucket = new Date(`${row.bucket_start}T00:00:00`)
      const label = granularity === 'month'
        ? bucket.toLocaleDateString(undefined, { month: 'short', year: '2-digit' })
        : granularity === 'week'
          ? `Week of ${bucket.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
          : bucket.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      return { date: label, visitors: Number(row.visitors), views: Number(row.page_views) }
    })
    const toBreakdown = (data: BreakdownRow[] | null) => (data ?? []).map(row => ({ name: row.name, value: Number(row.value) }))
    const stats = statsResult.data?.[0] as Record<string, unknown> | undefined
    const avgSeconds = Number(stats?.avg_session_seconds ?? 0)
    const avgDuration = avgSeconds > 0 ? `${Math.floor(avgSeconds / 60)}m ${Math.round(avgSeconds % 60)}s` : '—'
    setVisitors(visitorRows)
    setVisitorTotal(visitorResult.count ?? visitorRows.length)
    setTrend(trendRows)
    setDevices(toBreakdown(deviceResult.data))
    setBrowsers(toBreakdown(browserResult.data))
    setOperatingSystems(toBreakdown(systemResult.data))
    setLocations(toBreakdown(countryResult.data))
    setPages(((pageResult.data ?? []) as PageSummaryRow[]).map(row => ({ url: row.url, views: Number(row.views) })))
    setSessions((sessionResult.data ?? []) as Record<string, unknown>[])
    setEvents((eventResult.data ?? []) as Record<string, unknown>[])
    setSummary({
      visitors: Number(stats?.total_sessions ?? 0),
      unique: Number(stats?.unique_visitors ?? visitorResult.count ?? visitorRows.length),
      views: Number(stats?.total_page_views ?? viewResult.count ?? 0),
      newVisitors: Number(stats?.new_visitors ?? 0),
      returning: Number(stats?.returning_visitors ?? 0),
      today: todayResult.count ?? 0,
      week: weekResult.count ?? 0,
      month: monthResult.count ?? 0,
      avgDuration,
    })
    setLoading(false)
  }, [admin, range, page, customStart, customEnd, granularity, search])

  useEffect(() => { void fetchData() }, [fetchData])

  useEffect(() => {
    const client = supabase
    if (!client || !admin) return
    const refresh = () => { void fetchData() }
    const updateLive = async () => {
      const cutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString()
      const [sessionsResult, summaryResult] = await Promise.all([
        client.from('sessions').select('*, visitors(device_category,browser,operating_system)')
          .is('ended_at', null).gte('last_activity_at', cutoff)
          .order('last_activity_at', { ascending: false }).limit(100),
        client.rpc('analytics_live_summary'),
      ])
      const liveError = sessionsResult.error || summaryResult.error
      if (liveError) { setError(liveError.message); return }
      const liveRows = (sessionsResult.data ?? []) as Record<string, unknown>[]
      const counts = summaryResult.data?.[0] as { active_visitors: number; active_sessions: number } | undefined
      setLiveSessions(liveRows)
      setLiveCount(Number(counts?.active_visitors ?? 0))
      setLiveSessionCount(Number(counts?.active_sessions ?? 0))
    }
    const channel = client.channel('live-analytics')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sessions' }, () => { refresh(); void updateLive() })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'analytics_events' }, () => { refresh(); void updateLive() })
      .subscribe()
    void updateLive()
    const timer = window.setInterval(updateLive, 30_000)
    return () => { window.clearInterval(timer); void client.removeChannel(channel) }
  }, [admin, fetchData])

  if (!isSupabaseConfigured) return <SetupScreen />
  if (authLoading) return <div className="full-loading"><span className="spinner" />Checking admin access…</div>
  if (!user) return <LoginScreen />
  if (admin !== true) return <AccessDenied onLogout={() => void supabase?.auth.signOut()} />

  const metrics = [
    { title: 'Total visitors', value: summary.visitors.toLocaleString(), icon: Users, note: 'In selected period' },
    { title: 'Unique visitors', value: summary.unique.toLocaleString(), icon: ShieldCheck, note: 'Anonymous IDs' },
    { title: 'Page views', value: summary.views.toLocaleString(), icon: BarChart3, note: 'Across all pages' },
    { title: 'Active now', value: liveCount.toLocaleString(), icon: Activity, note: 'Active in last 30 min' },
    { title: 'New visitors', value: summary.newVisitors.toLocaleString(), icon: ArrowUp, note: 'First seen in period' },
    { title: 'Returning', value: summary.returning.toLocaleString(), icon: ArrowDown, note: 'Had an earlier session' },
    { title: 'Visitors today', value: summary.today.toLocaleString(), icon: CalendarDays, note: 'Sessions started today' },
    { title: 'Visitors this week', value: summary.week.toLocaleString(), icon: CalendarDays, note: 'Sessions in last 7 days' },
    { title: 'Visitors this month', value: summary.month.toLocaleString(), icon: CalendarDays, note: 'Sessions this calendar month' },
    { title: 'Avg. session', value: summary.avgDuration, icon: Clock3, note: 'Based on recorded sessions' },
  ]

  return (
    <div className={darkMode ? 'app dark' : 'app'}>
      {sidebarOpen && <button className="scrim" onClick={() => setSidebarOpen(false)} aria-label="Close navigation" />}
      <aside className={`sidebar ${sidebarOpen ? 'sidebar-open' : ''}`}>
        <div className="brand"><div className="brand-icon"><Activity size={19} /></div><span>LocTrack<span className="brand-light"> / analytics</span></span><button className="icon-btn mobile-close" onClick={() => setSidebarOpen(false)}><X size={18} /></button></div>
        <div className="workspace-label">WORKSPACE</div>
        <button className="workspace-switch"><span className="workspace-dot" />My website<ChevronDown size={15} /></button>
        <div className="nav-label">ANALYTICS</div>
        <nav className="nav-list">
          {navigation.map(item => <button key={item.name} className={`nav-item ${section === item.name ? 'active' : ''}`} onClick={() => { setSection(item.name); setSidebarOpen(false) }}><item.icon size={17} strokeWidth={1.8} /><span>{item.name}</span>{item.name === 'Live Visitors' && liveCount > 0 && <span className="live-badge">{liveCount}</span>}</button>)}
        </nav>
        <div className="sidebar-bottom">
          <div className="help-card"><div className="help-icon"><CircleHelp size={17} /></div><strong>Need a hand?</strong><span>Explore your analytics data</span><button
  data-analytics-event="open_settings_guide"
  onClick={() => setSection('Settings')}
>
  View setup guide <ChevronRight size={14} />
</button></div>
          <button className="profile-menu"><div className="avatar">{(user.email?.[0] ?? 'A').toUpperCase()}</div><span className="profile-copy"><strong>{user.email}</strong><small>Administrator</small></span><button className="icon-btn logout-btn" onClick={event => { event.stopPropagation(); void supabase?.auth.signOut() }} aria-label="Log out"><LogOut size={16} /></button></button>
        </div>
      </aside>
      <main className="main">
        <header className="topbar"><button className="icon-btn menu-btn" onClick={() => setSidebarOpen(true)} aria-label="Open navigation"><Menu size={20} /></button><div className="breadcrumbs">Analytics <ChevronRight size={14} /> <strong>{section}</strong></div><div className="top-actions"><span className="live-indicator"><i /> Live data</span><button className="icon-btn theme-toggle" onClick={() => setDarkMode(!darkMode)} aria-label="Toggle dark mode"><Moon size={18} /></button><button className="account-button"><span className="avatar small">{(user.email?.[0] ?? 'A').toUpperCase()}</span><ChevronDown size={14} /></button></div></header>
        <div className="content">
          <div className="page-heading"><div><div className="eyebrow">WEBSITE OVERVIEW</div><h1>{section}</h1><p>Understand how visitors find and use your website.</p></div><div className="heading-actions"><label className="date-select"><CalendarDays size={16} /><select value={range} onChange={event => { setRange(event.target.value); setPage(0) }}>{dateChoices.map(choice => <option key={choice}>{choice}</option>)}</select><ChevronDown size={14} /></label>{range === 'Custom range' && <><input className="date-input" type="date" value={customStart} onChange={event => { setCustomStart(event.target.value); setPage(0) }} aria-label="Custom date start" /><input className="date-input" type="date" min={customStart || undefined} value={customEnd} onChange={event => { setCustomEnd(event.target.value); setPage(0) }} aria-label="Custom date end" /></>}</div></div>
          {error && <div className="error-banner">{error}<button onClick={() => void fetchData()}>Retry</button></div>}
          {section === 'Overview' && <Overview metrics={metrics} trend={trend} devices={devices} pages={pages} loading={loading} granularity={granularity} setGranularity={setGranularity} />}
          {section === 'All Visitors' && <VisitorsTable visitors={visitors} total={visitorTotal} loading={loading} search={search} setSearch={value => { setSearch(value); setPage(0) }} page={page} setPage={setPage} onSelect={setSelectedVisitor} />}
          {section === 'Live Visitors' && <LivePanel sessions={liveSessions} events={events} count={liveCount} sessionCount={liveSessionCount} loading={loading} />}
          {section === 'Sessions' && <DataTable title="Recent sessions" data={sessions} columns={['id', 'visitor_id', 'started_at', 'last_activity_at', 'ended_at']} loading={loading} />}
          {section === 'Events' && <DataTable title="Recent events" data={events} columns={['event_name', 'visitor_id', 'session_id', 'occurred_at']} loading={loading} />}
          {section === 'Page Analytics' && <PageAnalytics pages={pages} loading={loading} />}
          {section === 'Geographic Analytics' && <GeographicPanel locations={locations} loading={loading} />}
          {section === 'Devices & Browsers' && <DevicePanel devices={devices} browsers={browsers} systems={operatingSystems} loading={loading} />}
          {section === 'Settings' && <SettingsPanel consent={consent} onConsent={async accepted => { await saveConsent(accepted); setConsent(accepted ? 'granted' : 'denied') }} />}
          <footer className="footer"><span>LocTrack Analytics</span><span>Privacy-conscious, first-party analytics</span></footer>
        </div>
      </main>
      {selectedVisitor && <VisitorModal visitor={selectedVisitor} onClose={() => setSelectedVisitor(null)} />}
      {consent === null && <ConsentBanner onChoice={async accepted => { await saveConsent(accepted); setConsent(accepted ? 'granted' : 'denied') }} />}
    </div>
  )
}

function SetupScreen() {
  return <div className="setup-shell"><div className="setup-card"><div className="brand-icon"><Activity size={20} /></div><div className="eyebrow">LOCTrack ANALYTICS</div><h1>Connect your Supabase project</h1><p>The dashboard is ready, but analytics remain disabled until you configure the public project URL and anon key.</p><ol><li>Create a Supabase project and run <code>supabase/migrations/202612050001_init.sql</code>.</li><li>Copy <code>.env.example</code> to <code>.env.local</code> and fill in the project URL and anon key.</li><li>Deploy the <code>track</code> Edge Function, then create an administrator profile as described in README.</li></ol><div className="setup-note"><ShieldCheck size={17} />Never put the service-role key in the browser or a VITE_ variable.</div></div></div>
}

function LoginScreen() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!supabase) return
    setError(''); setLoading(true)
    const { error: loginError } = await supabase.auth.signInWithPassword({ email, password })
    if (loginError) setError(loginError.message)
    setLoading(false)
  }
  return <div className="login-shell"><div className="login-card"><div className="brand"><div className="brand-icon"><Activity size={19} /></div><span>LocTrack<span className="brand-light"> / analytics</span></span></div><div className="eyebrow">ADMIN ACCESS</div><h1>Welcome back</h1><p>Sign in to your analytics workspace.</p><form onSubmit={submit}><label>Email address<input required type="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@company.com" /></label><label>Password<input required type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} placeholder="Enter your password" /></label>{error && <div className="form-error">{error}</div>}<button className="primary-btn" disabled={loading}>{loading ? 'Signing in…' : 'Sign in securely'}<ChevronRight size={17} /></button></form><div className="login-security"><ShieldCheck size={16} /> Protected by Supabase Authentication</div></div></div>
}

function AccessDenied({ onLogout }: { onLogout: () => void }) {
  return <div className="login-shell"><div className="login-card centered"><div className="denied-icon"><ShieldCheck size={24} /></div><h1>Admin access required</h1><p>This account does not have the administrator role required to view analytics.</p><button className="primary-btn" onClick={onLogout}>Sign out</button></div></div>
}

function Overview({ metrics, trend, devices, pages, loading, granularity, setGranularity }: { metrics: { title: string; value: string; icon: typeof Users; note: string }[]; trend: { date: string; visitors: number; views: number }[]; devices: { name: string; value: number }[]; pages: { url: string; views: number }[]; loading: boolean; granularity: Granularity; setGranularity: (value: Granularity) => void }) {
  return <><div className="metric-grid">{metrics.map(metric => <div className="metric-card" key={metric.title}><div className="metric-top"><span>{metric.title}</span><div className="metric-icon"><metric.icon size={17} /></div></div><strong>{loading ? '—' : metric.value}</strong><small>{metric.note}</small></div>)}</div><div className="chart-grid"><div className="panel trend-panel"><div className="panel-heading"><div><h2>Visitor activity</h2><p>Visitors and page views over time</p></div><div className="trend-controls"><select aria-label="Chart granularity" value={granularity} onChange={event => setGranularity(event.target.value as Granularity)}><option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option></select><span className="chart-legend"><i className="legend-purple" /> Visitors <i className="legend-teal" /> Views</span></div></div>{trend.length ? <div className="chart-wrap"><ResponsiveContainer width="100%" height="100%"><AreaChart data={trend} margin={{ left: -18, right: 6, top: 10 }}><defs><linearGradient id="visitorFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#635bff" stopOpacity={0.16} /><stop offset="100%" stopColor="#635bff" stopOpacity={0} /></linearGradient></defs><CartesianGrid strokeDasharray="3 4" vertical={false} stroke="#edf0f4" /><XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fill: '#9299a7', fontSize: 11 }} /><YAxis axisLine={false} tickLine={false} tick={{ fill: '#9299a7', fontSize: 11 }} allowDecimals={false} /><Tooltip /><Area type="monotone" dataKey="views" stroke="#25b8a6" strokeWidth={2} fill="none" /><Area type="monotone" dataKey="visitors" stroke="#635bff" strokeWidth={2.5} fill="url(#visitorFill)" /></AreaChart></ResponsiveContainer></div> : <EmptyState loading={loading} title="No activity in this period" description="Page views will appear here after the tracking script is installed and consent is granted." />}</div><div className="panel device-panel"><div className="panel-heading"><div><h2>Devices</h2><p>Visitor device categories</p></div><button className="more-btn">Selected period<ChevronDown size={14} /></button></div>{devices.length ? <><div className="donut-wrap"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={devices} dataKey="value" nameKey="name" innerRadius={64} outerRadius={88} paddingAngle={4}><>{devices.map((entry, index) => <Cell key={entry.name} fill={colors[index % colors.length]} />)}</></Pie><Tooltip /></PieChart></ResponsiveContainer><div className="donut-center"><strong>{devices.reduce((sum, item) => sum + item.value, 0)}</strong><span>visitors</span></div></div><div className="device-legend">{devices.map((device, index) => <div key={device.name}><i style={{ background: colors[index % colors.length] }} />{device.name}<strong>{device.value}</strong></div>)}</div></> : <EmptyState loading={loading} title="No device data" description="Device breakdown appears with incoming visits." />}</div></div><div className="panel table-panel"><div className="panel-heading"><div><h2>Most visited pages</h2><p>Top pages in the selected period</p></div><button className="text-button">All page analytics <ChevronRight size={14} /></button></div>{pages.length ? <table><thead><tr><th>PAGE</th><th>VIEWS</th><th>SHARE</th></tr></thead><tbody>{pages.map((item, index) => <tr key={item.url}><td><span className="rank">{String(index + 1).padStart(2, '0')}</span><span className="page-url">{item.url}</span></td><td>{item.views.toLocaleString()}</td><td><div className="share-meter"><i style={{ width: `${Math.min(100, item.views / pages[0].views * 100)}%` }} /></div></td></tr>)}</tbody></table> : <EmptyState loading={loading} title="No page views yet" description="Tracked pages will appear here." />}</div></>
}

function VisitorsTable({ visitors, total, loading, search, setSearch, page, setPage, onSelect }: { visitors: Visitor[]; total: number; loading: boolean; search: string; setSearch: (value: string) => void; page: number; setPage: (value: number) => void; onSelect: (visitor: Visitor) => void }) {
  const firstItem = total === 0 ? 0 : page * 20 + 1
  const lastItem = Math.min((page + 1) * 20, total)
  return <div className="panel data-panel"><div className="table-toolbar"><div><h2>All visitors</h2><p>Anonymous visitor records from your website</p></div><label className="search-field"><Search size={16} /><input placeholder="Search location or paste a full visitor/user ID" value={search} onChange={event => setSearch(event.target.value)} /></label></div><div className="table-scroll"><table><thead><tr><th>VISITOR ID</th><th>USER ID</th><th>TYPE</th><th>DEVICE</th><th>BROWSER / OS</th><th>LOCATION</th><th>FIRST VISIT</th><th>LAST VISIT</th><th>SESSIONS</th><th>VIEWS</th></tr></thead><tbody>{visitors.map(visitor => <tr key={visitor.visitor_id} onClick={() => onSelect(visitor)} className="clickable-row"><td><span className="visitor-id">{visitor.visitor_id.slice(0, 8)}…</span></td><td>{visitor.user_id ? <span className="visitor-id">{visitor.user_id.slice(0, 8)}…</span> : '—'}</td><td><span className="type-pill">{(visitor.sessions?.[0]?.count ?? 0) > 1 ? 'Returning' : 'New'}</span></td><td>{display(visitor.device_category)}</td><td>{display(visitor.browser)}<small className="table-sub">{display(visitor.operating_system)}</small></td><td>{visitor.city || visitor.country ? `${visitor.city ? `${visitor.city}, ` : ''}${visitor.country}` : '—'}</td><td>{shortDate(visitor.first_seen_at)}</td><td>{shortDate(visitor.last_seen_at)}</td><td>{visitor.sessions?.[0]?.count ?? 0}</td><td>{visitor.page_views?.[0]?.count ?? 0}</td></tr>)}</tbody></table></div>{!loading && visitors.length === 0 && <EmptyState title="No visitors found" description={search ? 'Try another search term.' : 'Visitors will appear here after the tracker receives consent.'} />}<div className="pagination"><span>Showing {firstItem}–{lastItem} of {total}</span><div><button disabled={page === 0} onClick={() => setPage(Math.max(0, page - 1))}><ChevronLeft size={16} /> Previous</button><button disabled={lastItem >= total} onClick={() => setPage(page + 1)}>Next <ChevronRight size={16} /></button></div></div></div>
}

function LivePanel({ sessions, events, count, sessionCount, loading }: { sessions: Record<string, unknown>[]; events: Record<string, unknown>[]; count: number; sessionCount: number; loading: boolean }) {
  return <div className="live-layout"><div className="live-summary panel"><div className="live-pulse"><i /></div><div><span>ACTIVE VISITORS</span><strong>{count}</strong><small>Seen in the last 30 minutes</small></div><div className="live-mini"><span>Active sessions</span><strong>{sessionCount}</strong></div></div><div className="panel data-panel"><div className="panel-heading"><div><h2>Currently active sessions</h2><p>Showing the 100 most recently active sessions</p></div><span className="live-indicator"><i /> Live</span></div>{sessions.length ? <div className="table-scroll"><table><thead><tr><th>SESSION</th><th>VISITOR</th><th>CURRENT PAGE</th><th>DEVICE</th><th>STARTED</th><th>LAST ACTIVITY</th></tr></thead><tbody>{sessions.map(session => { const visitor = session.visitors as Record<string, unknown> | null; return <tr key={String(session.id)}><td className="visitor-id">{String(session.id).slice(0, 8)}…</td><td>{String(session.visitor_id).slice(0, 8)}…</td><td>{String(session.current_page_url ?? '—')}</td><td>{String(visitor?.device_category ?? '—')}</td><td>{new Date(String(session.started_at)).toLocaleTimeString()}</td><td>{new Date(String(session.last_activity_at)).toLocaleTimeString()}</td></tr> })}</tbody></table></div> : <EmptyState loading={loading} title="Nobody is active right now" description="A session is active for up to 30 minutes after its last heartbeat." />}</div><div className="panel data-panel"><div className="panel-heading"><div><h2>Recent activity</h2><p>Explicitly configured events from real visitors</p></div></div>{events.length ? <div className="table-scroll"><table><thead><tr><th>EVENT</th><th>VISITOR</th><th>SESSION</th><th>TIME</th></tr></thead><tbody>{events.slice(0, 10).map(event => <tr key={String(event.id)}><td>{String(event.event_name)}</td><td>{String(event.visitor_id).slice(0, 8)}…</td><td>{String(event.session_id).slice(0, 8)}…</td><td>{new Date(String(event.occurred_at)).toLocaleTimeString()}</td></tr>)}</tbody></table></div> : <EmptyState loading={loading} title="No recent events" description="Configured event interactions will appear here." />}</div></div>
}

function DataTable({ title, data, columns, loading }: { title: string; data: Record<string, unknown>[]; columns: string[]; loading: boolean }) {
  return <div className="panel data-panel"><div className="panel-heading"><div><h2>{title}</h2><p>Real records in your selected date range</p></div></div>{data.length ? <div className="table-scroll"><table><thead><tr>{columns.map(column => <th key={column}>{column.replace(/_/g, ' ').toUpperCase()}</th>)}</tr></thead><tbody>{data.map((row, index) => <tr key={String(row.id ?? index)}>{columns.map(column => <td key={column}>{String(row[column] ?? '—')}</td>)}</tr>)}</tbody></table></div> : <EmptyState loading={loading} title={`No ${title.toLowerCase()} yet`} description="Records will show up when real tracking data is received." />}</div>
}

function PageAnalytics({ pages, loading }: { pages: { url: string; views: number }[]; loading: boolean }) {
  return <div className="panel data-panel"><div className="panel-heading"><div><h2>Page performance</h2><p>Page views from tracked sessions</p></div></div>{pages.length ? <div className="table-scroll"><table><thead><tr><th>PAGE URL</th><th>VIEWS</th><th>VIEWS BAR</th></tr></thead><tbody>{pages.map(page => <tr key={page.url}><td>{page.url}</td><td>{page.views}</td><td><div className="share-meter"><i style={{ width: `${Math.max(4, page.views / pages[0].views * 100)}%` }} /></div></td></tr>)}</tbody></table></div> : <EmptyState loading={loading} title="No page data" description="Page analytics will populate after consented visits." />}</div>
}

function DevicePanel({ devices, browsers, systems, loading }: { devices: { name: string; value: number }[]; browsers: { name: string; value: number }[]; systems: { name: string; value: number }[]; loading: boolean }) {
  return <div className="distribution-grid"><Distribution title="Device category" entries={devices} loading={loading} /><Distribution title="Browser" entries={browsers} loading={loading} /><Distribution title="Operating system" entries={systems} loading={loading} /></div>
}

function Distribution({ title, entries, loading }: { title: string; entries: { name: string; value: number }[]; loading: boolean }) {
  return <div className="panel distribution-panel"><div className="panel-heading"><h2>{title}</h2></div>{entries.length ? entries.map((entry, index) => <div className="distribution-row" key={entry.name}><div><i style={{ background: colors[index % colors.length] }} />{entry.name}<strong>{entry.value}</strong></div><div className="share-meter"><i style={{ width: `${Math.max(3, entry.value / entries[0].value * 100)}%`, background: colors[index % colors.length] }} /></div></div>) : <EmptyState loading={loading} title="No data yet" description="Analytics will appear after the first visit." />}</div>
}

function SettingsPanel({ consent, onConsent }: { consent: string | null; onConsent: (accepted: boolean) => void }) {
  return <div className="settings-grid"><div className="panel settings-card"><div className="settings-icon"><ShieldCheck size={19} /></div><h2>Privacy & consent</h2><p>First-party analytics are collected only after the visitor grants consent in this browser. You can change your current browser's preference below.</p><div className="consent-status">Current browser: <strong>{consent ?? 'Not set'}</strong></div><div className="settings-buttons"><button className="primary-btn compact" onClick={() => onConsent(true)}>Grant consent</button><button className="secondary-btn" onClick={() => onConsent(false)}>Revoke consent</button></div></div><div className="panel settings-card"><div className="settings-icon"><Globe2 size={19} /></div><h2>Geolocation</h2><p>Country, region and city are intentionally left empty. Add a privacy-reviewed server-side provider before enabling approximate location.</p><span className="status-pill">Not configured</span></div><div className="panel settings-card"><div className="settings-icon"><Activity size={19} /></div><h2>Tracking configuration</h2><p>Add <code>data-analytics-event="name"</code> to specific buttons to record an interaction. Form fields and unconfigured clicks are never collected.</p><span className="status-pill good">Consent required</span></div></div>
}

function VisitorModal({ visitor, onClose }: { visitor: Visitor; onClose: () => void }) {
  const [history, setHistory] = useState<Record<string, unknown>[]>([])
  const [sessionHistory, setSessionHistory] = useState<Record<string, unknown>[]>([])
  const [eventHistory, setEventHistory] = useState<Record<string, unknown>[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    if (!supabase) return
    void Promise.all([
      supabase.from('page_views').select('*').eq('visitor_id', visitor.visitor_id).order('viewed_at', { ascending: false }).limit(100),
      supabase.from('sessions').select('*').eq('visitor_id', visitor.visitor_id).order('started_at', { ascending: false }).limit(100),
      supabase.from('analytics_events').select('*').eq('visitor_id', visitor.visitor_id).order('occurred_at', { ascending: false }).limit(100),
    ]).then(([pagesResult, sessionsResult, eventsResult]) => {
      const failed = pagesResult.error || sessionsResult.error || eventsResult.error
      if (failed) setError(failed.message)
      setHistory((pagesResult.data ?? []) as Record<string, unknown>[])
      setSessionHistory((sessionsResult.data ?? []) as Record<string, unknown>[])
      setEventHistory((eventsResult.data ?? []) as Record<string, unknown>[])
    })
  }, [visitor.visitor_id])
  return <div className="modal-backdrop" onClick={onClose}><section className="visitor-modal" onClick={event => event.stopPropagation()}><div className="modal-heading"><div><span className="eyebrow">VISITOR PROFILE</span><h2>{visitor.visitor_id}</h2></div><button className="icon-btn" onClick={onClose}><X size={19} /></button></div><div className="profile-facts"><span><small>Visitor type</small>{(visitor.sessions?.[0]?.count ?? 0) > 1 ? 'Returning' : 'New'}</span><span><small>Device</small>{display(visitor.device_category)}</span><span><small>Screen resolution</small>{display(visitor.screen_resolution)}</span><span><small>Language / timezone</small>{display(visitor.language)} / {display(visitor.timezone)}</span><span><small>Browser / OS</small>{display(visitor.browser)} / {display(visitor.operating_system)}</span><span><small>Location</small>{visitor.city || visitor.country ? `${visitor.city ?? ''} ${visitor.country ?? ''}` : 'Not available'}</span><span><small>First visit</small>{new Date(visitor.first_seen_at).toLocaleString()}</span><span><small>Last visit</small>{new Date(visitor.last_seen_at).toLocaleString()}</span><span><small>Authenticated account</small>{visitor.user_id ?? 'Anonymous'}</span></div><h3>Page visit history</h3>{error && <div className="form-error">{error}</div>}{history.length ? <div className="history-list">{history.map(record => <div key={String(record.id)}><div className="history-dot" /><span><strong>{String(record.title || record.url)}</strong><small>{new Date(String(record.viewed_at)).toLocaleString()} · Referrer: {String(record.referrer ?? 'Direct')}</small></span><a href={String(record.url)} target="_blank" rel="noreferrer">Open</a></div>)}</div> : <div className="empty-compact">No page history available.</div>}<h3>Session history</h3>{sessionHistory.length ? <div className="history-list">{sessionHistory.map(record => <div key={String(record.id)}><div className="history-dot" /><span><strong>Session {String(record.id).slice(0, 8)}…</strong><small>{new Date(String(record.started_at)).toLocaleString()} · {record.ended_at ? 'Ended' : 'Active or timed out'}</small></span></div>)}</div> : <div className="empty-compact">No session history available.</div>}<h3>Analytics events</h3>{eventHistory.length ? <div className="history-list">{eventHistory.map(record => <div key={String(record.id)}><div className="history-dot" /><span><strong>{String(record.event_name)}</strong><small>{new Date(String(record.occurred_at)).toLocaleString()}</small></span></div>)}</div> : <div className="empty-compact">No events recorded.</div>}</section></div>
}

function ConsentBanner({ onChoice }: { onChoice: (accepted: boolean) => void }) {
  return <div className="consent-banner"><div><strong>Privacy-first analytics</strong><p>We use first-party analytics to understand visits and site usage. No device fingerprinting or precise location. You can decline without affecting the website.</p></div><div><button className="secondary-btn" onClick={() => onChoice(false)}>Decline</button><button className="primary-btn compact" onClick={() => onChoice(true)}>Allow analytics</button></div></div>
}

function EmptyState({ title, description, loading = false }: { title: string; description: string; loading?: boolean }) {
  return <div className="empty-state">{loading ? <span className="spinner" /> : <div className="empty-icon"><BarChart3 size={19} /></div>}<strong>{loading ? 'Loading analytics…' : title}</strong>{!loading && <p>{description}</p>}</div>
}

function EmptyPanel({ title, description }: { title: string; description: string }) {
  return <div className="panel"><EmptyState title={title} description={description} /></div>
}

function GeographicPanel({ locations, loading }: { locations: { name: string; value: number }[]; loading: boolean }) {
  return locations.length
    ? <Distribution title="Visitors by country" entries={locations} loading={loading} />
    : <EmptyPanel title="Geographic analytics not configured" description="Country and city remain blank until a privacy-reviewed server-side geolocation provider is configured." />
}
