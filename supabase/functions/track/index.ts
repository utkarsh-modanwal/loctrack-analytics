import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': Deno.env.get('TRACKING_ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
}
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const actions = new Set(['session_start', 'page_view', 'heartbeat', 'session_end', 'event', 'consent'])

function response(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders })
}

function boundedText(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength ? value.trim() : null
}

function validPageUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol)) return null
    url.search = ''
    url.hash = ''
    return url.toString()
  } catch {
    return null
  }
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return response(405, { error: 'Method not allowed' })

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  if (!supabaseUrl || !serviceKey || !anonKey) return response(500, { error: 'Tracking service is not configured' })

  const service = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } })
  let payload: Record<string, unknown>
  let body: string
  try {
    const declaredLength = Number(request.headers.get('content-length') ?? 0)
    if (declaredLength > 16_384) return response(413, { error: 'Request is too large' })
    const reader = request.body?.getReader()
    if (!reader) return response(400, { error: 'Request body is required' })
    const chunks: Uint8Array[] = []
    let totalLength = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalLength += value.length
      if (totalLength > 16_384) {
        await reader.cancel()
        return response(413, { error: 'Request is too large' })
      }
      chunks.push(value)
    }
    const bodyBytes = new Uint8Array(totalLength)
    let offset = 0
    for (const chunk of chunks) { bodyBytes.set(chunk, offset); offset += chunk.length }
    body = new TextDecoder().decode(bodyBytes)
  } catch {
    return response(400, { error: 'Could not read request body' })
  }
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch { return response(400, { error: 'Invalid JSON body' }) }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return response(400, { error: 'Request body must be an object' })
  payload = parsed as Record<string, unknown>
  const action = payload.action
  const visitorId = payload.visitor_id
  const sessionId = payload.session_id
  if (typeof action !== 'string' || !actions.has(action)) return response(400, { error: 'Unsupported tracking action' })
  if (typeof visitorId !== 'string' || !uuidPattern.test(visitorId)) return response(400, { error: 'A valid visitor ID is required' })
  if (action !== 'consent' && (typeof sessionId !== 'string' || !uuidPattern.test(sessionId))) return response(400, { error: 'A valid session ID is required' })

  const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  const rateIdentity = forwardedFor || visitorId
  const keyHash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rateIdentity))
  const rateKey = Array.from(new Uint8Array(keyHash), byte => byte.toString(16).padStart(2, '0')).join('')
  const { data: permitted, error: rateError } = await service.rpc('consume_tracking_rate_limit', { p_key_hash: rateKey })
  if (rateError) return response(503, { error: 'Rate limiting is temporarily unavailable' })
  if (!permitted) return response(429, { error: 'Too many tracking requests' })

  let authenticatedUserId: string | null = null
  const authorization = request.headers.get('Authorization')
  if (authorization?.startsWith('Bearer ')) {
    const token = authorization.slice(7)
    const authClient = createClient(supabaseUrl, anonKey, { auth: { persistSession: false } })
    const { data, error } = await authClient.auth.getUser(token)
    if (!error) authenticatedUserId = data.user?.id ?? null
  }

  const commonVisitor = {
    visitor_id: visitorId,
    last_seen_at: new Date().toISOString(),
    ...(authenticatedUserId ? { user_id: authenticatedUserId } : {}),
  }

  if (action === 'consent') {
    const status = payload.consent_status
    if (status !== 'granted' && status !== 'denied' && status !== 'withdrawn') return response(400, { error: 'Invalid consent status' })
    const { error: visitorError } = await service.from('visitors').upsert(commonVisitor, { onConflict: 'visitor_id' })
    if (visitorError) return response(500, { error: 'Could not save consent preference' })
    const { error } = await service.from('consent_records').upsert({ visitor_id: visitorId, consent_status: status, policy_version: '1', updated_at: new Date().toISOString() }, { onConflict: 'visitor_id' })
    if (error) return response(500, { error: 'Could not save consent preference' })
    return response(200, { ok: true })
  }

  const { data: consentRecord, error: consentError } = await service.from('consent_records')
    .select('consent_status').eq('visitor_id', visitorId).maybeSingle()
  if (consentError) return response(500, { error: 'Could not verify consent preference' })
  if (consentRecord?.consent_status !== 'granted') return response(403, { error: 'Analytics consent is required' })

  const pageUrl = action === 'page_view' ? validPageUrl(payload.url) : null
  if (action === 'page_view' && !pageUrl) return response(400, { error: 'A valid page URL is required' })

  const device = ['Desktop', 'Mobile', 'Tablet'].includes(String(payload.device_category)) ? payload.device_category : null
  const visitorMetadata = {
    ...commonVisitor,
    ...(device ? { device_category: device } : {}),
    ...(boundedText(payload.browser, 40) ? { browser: boundedText(payload.browser, 40) } : {}),
    ...(boundedText(payload.operating_system, 40) ? { operating_system: boundedText(payload.operating_system, 40) } : {}),
    ...(boundedText(payload.screen_resolution, 20) ? { screen_resolution: boundedText(payload.screen_resolution, 20) } : {}),
    ...(boundedText(payload.language, 32) ? { language: boundedText(payload.language, 32) } : {}),
    ...(boundedText(payload.timezone, 64) ? { timezone: boundedText(payload.timezone, 64) } : {}),
  }
  const { error: visitorError } = await service.from('visitors').upsert(visitorMetadata, { onConflict: 'visitor_id' })
  if (visitorError) return response(500, { error: 'Could not update visitor record' })

  const now = new Date().toISOString()
  const { error: sessionError } = await service.from('sessions').upsert({
    id: sessionId,
    visitor_id: visitorId,
    ...(authenticatedUserId ? { user_id: authenticatedUserId } : {}),
    ...(action === 'session_start' ? { started_at: now } : {}),
    last_activity_at: now,
    ...(pageUrl ? { current_page_url: pageUrl } : {}),
    ...(action === 'session_start' ? { ended_at: null } : {}),
  }, { onConflict: 'id' })
  if (sessionError) return response(500, { error: 'Could not update session' })

  if (action === 'page_view') {
    if (!pageUrl) return response(400, { error: 'A valid page URL is required' })
    const referrerUrl = payload.referrer === null ? null : validPageUrl(payload.referrer)
    const referrer = referrerUrl ? new URL(referrerUrl).origin : null
    const { error } = await service.from('page_views').insert({
      visitor_id: visitorId, session_id: sessionId, url: pageUrl,
      title: boundedText(payload.title, 300),
      referrer,
    })
    if (error) return response(500, { error: 'Could not record page view' })
  } else if (action === 'event') {
    const eventName = boundedText(payload.event_name, 80)
    if (!eventName || !/^[a-zA-Z0-9_.:-]+$/.test(eventName)) return response(400, { error: 'Invalid event name' })
    const { error } = await service.from('analytics_events').insert({
      visitor_id: visitorId, session_id: sessionId, event_name: eventName,
      event_data: {},
    })
    if (error) return response(500, { error: 'Could not record analytics event' })
  } else if (action === 'session_end') {
    const { error } = await service.from('sessions').update({ ended_at: now, last_activity_at: now }).eq('id', sessionId).eq('visitor_id', visitorId)
    if (error) return response(500, { error: 'Could not end session' })
  }

  return response(200, { ok: true })
})
