# LocTrack Analytics

Privacy-conscious first-party visitor analytics dashboard built with React, TypeScript, Vite, Tailwind CSS, Recharts, Supabase and Netlify. It records real visits only after consent; the dashboard never generates sample analytics.

## What is included

- Admin sign-in through Supabase Auth; administrator access is checked in the UI and enforced again with PostgreSQL RLS.
- Consent-gated session, page-view and explicitly configured click-event tracking through the `track` Supabase Edge Function.
- Visitor, session, page-view, event and consent tables with indexes and RLS.
- Dashboard sections for overview, live visitors, visitors, sessions, page analytics, events, geography, devices/browsers and privacy settings.
- Supabase Realtime updates and a 30-minute inactivity definition for active sessions.
- Netlify SPA routing and a production Vite build.

Country, region and city are intentionally not inferred. No IP address is stored or returned. Add a privacy-reviewed, server-side geolocation service only if your privacy requirements and notices permit it. Microsoft Clarity is not installed by this project, so no duplicate Clarity script is added.

## Requirements

- Node.js 20 or newer and npm
- A Supabase project
- Netlify account for hosted deployment

## Install and run locally

```powershell
npm install
Copy-Item .env.example .env.local
```

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env.local` using the Supabase project URL and publishable anon key. These are public browser values; never use the service-role key here.

```powershell
npm run dev
npm run build
npm run preview
```

## Supabase setup

1. Apply `supabase/migrations/202612050001_init.sql` from the Supabase SQL Editor or with the Supabase CLI:

   ```powershell
   supabase link --project-ref YOUR_PROJECT_REF
   supabase db push
   ```

2. In **Authentication → Providers / Settings**, enable email/password and disable public sign-ups. Create the first account in the Supabase Auth dashboard.
3. Apply `supabase/migrations/202612050002_admin_provisioning.sql`. It backfills missing profile rows as non-admin users, creates a default non-admin profile for future Auth users, and restricts client-side profile writes.
4. In **Authentication → Users**, copy the account's UUID. In the Supabase SQL Editor (running as the database owner), grant the role only to that ID:

   ```sql
   select public.grant_admin_role('AUTH_USER_UUID'::uuid);
   ```

   The function verifies the ID belongs to an Auth user. It is not executable by `anon` or `authenticated`, so users cannot promote themselves through the frontend. Do not add a public admin-registration flow.
5. Deploy the Edge Function and set its server-side secrets:

   ```powershell
   supabase functions deploy track
   supabase secrets set SUPABASE_ANON_KEY=YOUR_ANON_KEY
   ```

   Supabase provides `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions. Do not copy the service-role key into the app. Optionally set `TRACKING_ALLOWED_ORIGIN=https://your-site.example` to restrict the browser origin (the default CORS origin is `*`; configure your production origin before launch).
6. In **Database → Replication**, ensure `public.sessions` is enabled for Realtime if your project does not create the publication from the migration.

Anonymous writes are only available through the validated Edge Function; clients have no direct table write policies. Edge Function rate limits are stored as short-lived SHA-256 hashes of the forwarding address (the raw address is not saved); the record is removed after two hours. If deployed behind a proxy, verify it controls `x-forwarded-for`.

## Tracking and privacy behavior

The tracker in `src/lib/tracker.ts` is the integration for the tracked Vite site. It stores a random visitor UUID in local storage and a random session UUID; it does not fingerprint a device or read form values. Device class, parsed browser/OS category, screen resolution, language and timezone are collected after consent. Referrers are reduced to origin. User IDs are associated only when a valid Supabase Auth bearer token accompanies a tracking request.

Click tracking is opt-in per element:

```tsx
<button data-analytics-event="pricing_cta">View pricing</button>
```

Do not put personal or sensitive information in event names or event metadata. Keep the consent banner and policy aligned with the laws and policies applicable to your deployment. Denial prevents analytics events and page views; the minimal consent preference is still recorded.

If you are tracking a separate website rather than this dashboard, import `initializeAnalytics` into that site's root component and `saveConsent` into its consent controls after configuring the same project URL and anon key. For client-side route changes, call `trackPageView()` from that router's location-change hook. Avoid installing multiple tracker instances.

## Deploy to Netlify

1. Push the project to your Git provider and import it into Netlify.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in **Site configuration → Environment variables**.
3. Build command: `npm run build`; publish directory: `dist`. `netlify.toml` includes the SPA fallback.
4. Deploy and verify the site URL in `TRACKING_ALLOWED_ORIGIN`, Supabase Auth redirect URLs and any consent notice.
5. Confirm the Edge Function is deployed and the admin account has `profiles.role = 'admin'`.

## Environment variables

| Variable | Location | Purpose |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | Vite/Netlify build | Supabase project endpoint |
| `VITE_SUPABASE_ANON_KEY` | Vite/Netlify build | Public client key; database access remains restricted by RLS |
| `SUPABASE_ANON_KEY` | Edge Function secret | Verify optional authenticated visitor tokens |
| `SUPABASE_SERVICE_ROLE_KEY` | Edge Function secret only | Server-side inserts and rate-limit RPC |
| `TRACKING_ALLOWED_ORIGIN` | Edge Function secret, optional | CORS origin for browser tracking requests |

The dashboard fails closed when the public Supabase configuration is missing, displays an explicit setup screen, and uses empty states until actual records are collected.
