
import { supabase } from './supabase'

const VISITOR_KEY = 'loctrack_visitor_id'
const SESSION_KEY = 'loctrack_session_id'
const CONSENT_KEY = 'loctrack_consent'
const LAST_ACTIVITY_KEY = 'loctrack_last_activity'

const SESSION_TIMEOUT_MS = 30 * 60 * 1000
const HEARTBEAT_INTERVAL_MS = 60 * 1000

type TrackAction =
  | 'session_start'
  | 'page_view'
  | 'heartbeat'
  | 'session_end'
  | 'event'
  | 'consent'

function uuid(): string {
  return crypto.randomUUID()
}

function getOrCreate(key: string): string {
  const existing = localStorage.getItem(key)
  if (existing) return existing

  const created = uuid()
  localStorage.setItem(key, created)
  return created
}

function deviceCategory(): string {
  const ua = navigator.userAgent

  if (/ipad|tablet|playbook|silk/i.test(ua)) return 'Tablet'
  if (/mobi|android|iphone|ipod/i.test(ua)) return 'Mobile'

  return 'Desktop'
}

function browserName(): string {
  const ua = navigator.userAgent

  if (/edg\//i.test(ua)) return 'Edge'
  if (/opr\//i.test(ua)) return 'Opera'
  if (/firefox\//i.test(ua)) return 'Firefox'
  if (/chrome\//i.test(ua)) return 'Chrome'
  if (/safari\//i.test(ua)) return 'Safari'

  return 'Other'
}

function osName(): string {
  const ua = navigator.userAgent

  if (/windows/i.test(ua)) return 'Windows'
  if (/android/i.test(ua)) return 'Android'
  if (/iphone|ipad|ipod/i.test(ua)) return 'iOS'
  if (/mac os/i.test(ua)) return 'macOS'
  if (/linux/i.test(ua)) return 'Linux'

  return 'Other'
}

async function send(
  action: TrackAction,
  details: Record<string, unknown> = {},
) {
  if (!supabase) return

  const visitorId = getOrCreate(VISITOR_KEY)
  const sessionId = getOrCreate(SESSION_KEY)

  const {
    data: { session },
  } = await supabase.auth.getSession()

  const payload = {
    action,
    visitor_id: visitorId,
    session_id: sessionId,
    user_id: session?.user.id ?? null,
    ...details,
  }

  const { error } = await supabase.functions.invoke('track', {
    body: payload,
  })

  if (error) {
    console.warn('Analytics request failed:', error.message)
  }
}

function pageDetails() {
  return {
    url: `${window.location.origin}${window.location.pathname}`,
    title: document.title.slice(0, 300),
    referrer: document.referrer
      ? new URL(document.referrer).origin
      : null,
    device_category: deviceCategory(),
    browser: browserName(),
    operating_system: osName(),
    screen_resolution: `${window.screen.width}x${window.screen.height}`,
    language: navigator.language.slice(0, 32),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone.slice(0, 64),
  }
}

export function trackPageView() {
  if (localStorage.getItem(CONSENT_KEY) !== 'granted') return

  void send('page_view', pageDetails())
}

export function initializeAnalytics() {
  if (
    !supabase ||
    localStorage.getItem(CONSENT_KEY) !== 'granted'
  ) {
    return () => undefined
  }

  const lastActivity = Number(
    sessionStorage.getItem(LAST_ACTIVITY_KEY) ?? 0,
  )

  const sessionExpired =
    !lastActivity || Date.now() - lastActivity > SESSION_TIMEOUT_MS

  if (sessionExpired) {
    localStorage.removeItem(SESSION_KEY)
    getOrCreate(SESSION_KEY)
    void send('session_start', pageDetails())
  }

  sessionStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()))
  trackPageView()

  const activity = () => {
    sessionStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()))
  }

  const heartbeatTimer = window.setInterval(() => {
    const last = Number(
      sessionStorage.getItem(LAST_ACTIVITY_KEY) ?? 0,
    )

    if (Date.now() - last <= SESSION_TIMEOUT_MS) {
      void send('heartbeat')
    }
  }, HEARTBEAT_INTERVAL_MS)

  const click = (event: MouseEvent) => {
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-analytics-event]')
        : null

    const name = target?.dataset.analyticsEvent?.trim()

    if (name) {
      void send('event', {
        event_name: name.slice(0, 80),
        event_data: {},
      })
    }
  }

  const onNavigation = () => {
    trackPageView()
  }

  document.addEventListener('click', click)
  window.addEventListener('popstate', onNavigation)
  window.addEventListener('hashchange', onNavigation)
  window.addEventListener('pointerdown', activity, { passive: true })
  window.addEventListener('keydown', activity)

  return () => {
    document.removeEventListener('click', click)
    window.removeEventListener('popstate', onNavigation)
    window.removeEventListener('hashchange', onNavigation)
    window.removeEventListener('pointerdown', activity)
    window.removeEventListener('keydown', activity)
    window.clearInterval(heartbeatTimer)
  }
}

export async function saveConsent(accepted: boolean) {
  const previous = localStorage.getItem(CONSENT_KEY)

  localStorage.setItem(
    CONSENT_KEY,
    accepted ? 'granted' : 'denied',
  )

  await send('consent', {
    consent_status: accepted
      ? 'granted'
      : previous === 'granted'
        ? 'withdrawn'
        : 'denied',
  })
}
