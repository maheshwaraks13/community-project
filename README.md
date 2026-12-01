# Rainwater Harvesting Planner (Production Web App)

A production-ready rooftop rainwater harvesting feasibility, yield, 20-year water-balance, summer water-stress, and 7-day forecast application built with **plain HTML, CSS, and JavaScript** on the frontend and **Supabase** (Auth, PostgreSQL with RLS, and Deno Edge Functions) on the backend.

---

## Project Structure & Feature-to-File Mapping

| Feature | File(s) |
| :--- | :--- |
| Hydrological calculations, 20-yr simulation, charts, validation tab & planner UI | [index.html](file:///index.html) |
| Auth (login, signup, email verification, password reset), 3-step onboarding, saved assessments, error logging, Plausible analytics, legal views, in-app 404 | [shell.js](file:///shell.js) |
| Responsive layout (down to 360 px), light/dark mode, focus-visible & reduced-motion styles | [shell.css](file:///shell.css) |
| Public Supabase URL, anon key, optional Plausible domain & contact email (no secrets) | [config.js](file:///config.js) |
| Standalone 404 page for static hosts | [404.html](file:///404.html) |
| Postgres tables (`profiles`, `assessments`, `error_logs`, `rate_limits`), RLS policies (`(select auth.uid())`), 30/hr trigger, `check_rate_limit()` RPC | [supabase/schema.sql](file:///supabase/schema.sql) |
| Server-side Open-Meteo proxy with JWT auth, India coordinate bounds & 20 req/min rate limit | [supabase/functions/weather-proxy/index.ts](file:///supabase/functions/weather-proxy/index.ts) |
| Service-role account deletion (`ON DELETE CASCADE`) | [supabase/functions/delete-account/index.ts](file:///supabase/functions/delete-account/index.ts) |
| Nightly `pg_dump` GitHub Actions backup (30-day retention) | [.github/workflows/backup.yml](file:///github/workflows/backup.yml) |

---

## Setup Steps

### 1. Create a Supabase Project
1. Create a new project in the [Supabase Dashboard](https://supabase.com/dashboard).
2. Open **SQL Editor** and run the contents of [supabase/schema.sql](file:///supabase/schema.sql).
3. Under **Authentication → Providers → Email**, ensure **Confirm email** is enabled.
4. Under **Authentication → URL Configuration**, add your site URL (e.g., `https://your-domain.com/` or `http://localhost:8080/`) and redirect URLs (`https://your-domain.com/#/reset-password`).
5. Under **Authentication → Rate Limits**, review and keep Supabase Auth's built-in rate limits enabled.
6. Under **Database → Backups**, enable **Supabase Daily Backups** or **Point-in-Time Recovery (PITR)** in addition to the GitHub Actions `pg_dump` workflow.

### 2. Deploy Edge Functions
Install the Supabase CLI, link your project, and deploy both functions:
```bash
supabase login
supabase link --project-ref YOUR_PROJECT_ID
supabase functions deploy weather-proxy
supabase functions deploy delete-account
```
Optional commercial Open-Meteo API key (kept strictly server-side):
```bash
supabase secrets set OPEN_METEO_API_KEY=your_secret_key
```
(`SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically by Supabase Edge Functions.)

### 3. Configure Frontend (`config.js`)
Edit [config.js](file:///config.js):
- Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` (public anon key only).
- Optionally set `PLAUSIBLE_DOMAIN` (leave `''` to disable Plausible).
- Set `CONTACT_EMAIL` for the Privacy Policy and Terms pages.

### 4. Configure Nightly Backups (GitHub Actions)
In your GitHub repository **Settings → Secrets and variables → Actions**, add:
- `SUPABASE_DB_URL`: your Supabase Postgres connection string (from **Project Settings → Database → Connection string**).

The workflow [.github/workflows/backup.yml](file:///.github/workflows/backup.yml) runs nightly at `02:00 UTC` and retains compressed `.sql.gz` artifacts for 30 days.

### 5. Run Locally
Serve the folder over HTTP (do not open via `file://` if testing Auth redirects):
```bash
npx serve .
```

---

## Test Checklist

- [ ] **Sign up:** Create an account at `#/signup` with invalid/valid inputs; confirm inline `role="alert"` errors, terms checkbox requirement, and transition to **Check your email** with working **Resend** button.
- [ ] **Verify:** Click the confirmation link in your email; confirm unverified sign-in attempts are blocked with a plain-English message and resend option.
- [ ] **Sign in:** Sign in with wrong password (verify plain-English error) and then correct credentials; verify top bar displays your email and **Log out** button.
- [ ] **Reset password:** Click **Forgot password?**, submit email (verify generic message regardless of whether account exists), open email link, set a new password on **Choose a new password**, and sign in.
- [ ] **Onboard:** On first verified login, complete the 3-step onboarding wizard; verify planner inputs are pre-filled and wizard does not reappear on subsequent logins.
- [ ] **Save & reopen:** Run **Calculate**, name the assessment, click **Save Assessment**, verify it appears in **Saved Assessments**, click **Reopen** to restore inputs, and test **Delete** (and empty state `"Nothing saved yet"` when none remain).
- [ ] **Live forecast:** In Tab 7 (`🔮 7-Day`), click **Load live 7-day forecast**; verify `weather-proxy` populates the 7-day rainfall inputs (and returns `400` outside India or `429` above 20 req/min).
- [ ] **Bad URL:** Visit `#/unknown-route` (in-app 404) and `/nonexistent.html` on a static host (`404.html`).
- [ ] **Delete account:** Open **Account** (`#/account`), type `DELETE`, click **Delete My Account**, and confirm user + cascaded rows (`profiles`, `assessments`) are removed and session is signed out.
