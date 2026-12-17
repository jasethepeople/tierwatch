# TierWatch — Verification Report

**Date:** 2026-12-15 (America/Denver) · **Tree:** `~/workspace/code3-inspect/` (extracted from the user's zip, sources unmodified)
**Method:** the package's own pnpm scripts; live boot + curl probes; a probe harness (`/tmp/tw-probe/probe.ts`, kept in /tmp) importing the app's own `signals.ts`/`scan.ts` via the app's `tsx`; code-level reading where a live run was impossible (each such item is labeled **code-level**).
**Environment:** Node v24.22.1. pnpm was not installed on this VM and corepack is absent, so pnpm **10.18.0** (the exact version pinned in `packageManager`) was installed via npm into `/tmp/pnpm-tool` and invoked from there. No app source files were changed; the only additions to the tree are `node_modules/` and `dist/` build artifacts.

---

## 1. Install + typecheck + build — ALL PASS

| Step | Command | Result |
|---|---|---|
| Install | `pnpm install` | ✅ Done in 54.6s, no errors (frozen lockfile respected) |
| Typecheck | `pnpm check` (`tsc --noEmit`) | ✅ Exit 0, zero errors |
| Build | `pnpm build` (vite + esbuild) | ✅ Exit 0 — 1,706 client modules transformed; `dist/public/` (JS 437.25 kB / gzip 133.71 kB, CSS 116.23 kB); server bundled to `dist/index.js` (86.1 kB) |

One benign build warning: `<script src="/api/platform/config.js">` in `index.html` "can't be bundled without type=module" — expected; that script is served by an Express route at runtime (verified live in §3).

## 2. Tests — 119/119 PASS, with the split the brief asked for

`pnpm test` (vitest run): **7 test files, 119 tests, all passing**, duration ~7.1s.

| File | Tests | Kind |
|---|---|---|
| `server/tierwatch/signals.test.ts` | 5 ✅ | **TierWatch-specific** |
| `server/auth.teamRole.test.ts` | 54 ✅ | Manus template |
| `server/imageGeneration.test.ts` | 40 ✅ | Manus template |
| `server/db.teamRole.test.ts` | 11 ✅ | Manus template |
| `server/platform.test.ts` | 7 ✅ | Manus template |
| `server/auth.logout.test.ts` | 1 ✅ | Manus template |
| `server/imageGeneration.types.test.ts` | 1 ✅ | Manus template |

**TierWatch-specific: 5/5. Template: 114/114.** No test failed for environment reasons — the template suites are self-mocked (they run against a fake OAuth base URL, `https://identity.example`, and in-memory fakes), so nothing had to be excused or hidden. The honest caveat is coverage shape, not failures: only the scoring module has TierWatch tests; the 26 KB `scan.ts` orchestration has **no** test file (its pure helpers are probe-verified in §4–§5 below).

## 3. Boot — server runs; auth gate holds; database is the hard blocker

Booted the production build: `PORT=3210 pnpm start` → `node dist/index.js`, **no `DATABASE_URL`, no Manus env vars set**.

Boot log (real output):
```
[OAuth] Initialized with baseURL:
[OAuth] ERROR: MANUS_OAUTH_API_URL is not configured! Set MANUS_OAUTH_API_URL environment variable.
Server listening on port 3210
```
The OAuth error is **non-fatal** — the server listens and serves. Probe results (real curl output):

| Probe | Result |
|---|---|
| `GET /` | **200**, 729 bytes — the built client shell (TierWatch meta description, `/tierwatch-icon.png`) |
| `GET /api/health` | **200** `{"status":"ok"}` — health route exists |
| `GET /api/trpc/auth.me` | **200** `{"result":{"data":{"json":null}}}` — public procedure, user = null |
| `GET /api/trpc/tierwatch.overview` (unauth) | **403** `FORBIDDEN`, "You do not have required permission (10002)" — no data leaked |
| `GET /api/trpc/tierwatch.providers` (unauth) | **403** FORBIDDEN, same as above |
| `POST /api/scheduled/monitor` (no identity) | **500** `{"error":"TierWatch scheduled scan failed"}` — see defect D1 |
| `GET /api/platform/config.js` | **200**, `window.__MANUS_CONFIG__={"projectId":"","oauthPortalUrl":"","apiUrl":"","apiBrowserKey":""}` — all empty off-platform, so the client has no login portal to send the user to |

Notes on the gate: every `tierwatch.*` procedure is an `adminProcedure` (`server/_core/trpc.ts`), which by template design throws **FORBIDDEN** (not UNAUTHORIZED) when there is no admin session — the gate works exactly as the requirements' "dashboard and API behind owner access" demands; only the error code flavor is the template's.

**Database — precisely where it blocks.** The code supports **MySQL only**: `drizzle.config.ts` declares `dialect: "mysql"`, `server/db.ts` builds a `mysql2` pool from `DATABASE_URL`, and there is no SQLite/other driver anywhere in `package.json`. This VM has no MySQL/MariaDB server and no Docker, so no live DB-backed run was possible here, and no stand-in exists that the code supports. Behavior without a DB is by design: `getDb()` lazily returns `null`, and every TierWatch procedure throws `"TierWatch database is unavailable"` behind the auth gate (`dbOrThrow` in `routers.ts`, `requireDb` in `scan.ts`). The checked-in migrations are complete — `0000` creates `users`, `0001` creates all six `tw_*` tables — so `pnpm db:migrate` against a real MySQL is the only missing piece. The server was stopped after probing (port 3210 confirmed closed).

## 4. Scoring probes — 36/36 PASS (live, against the app's own modules)

Probe harness imported `detectPivotSignals`, `pivotRiskScore`, `classifyTier`, `summaryFromText` from `server/tierwatch/signals.ts` and `mountainDateParts`, `normalizeCandidateUrl` from `server/tierwatch/scan.ts`. Headline cases:

- **Weights exact:** `free_tier_removed` = +35, `quota_reduced` = +25, `metering_or_paid_cloud` = +25, `acquisition_or_cost_warning` = +15 (matches `requirements.md` and the `SIGNAL_POINTS` table).
- **All four signals from realistic before/after text → score exactly 100** (35+25+25+15), classification `ZO_PIVOT_ALERT`.
- **Cap proven independently of the detector:** synthetic signals summing to 135 → `pivotRiskScore` returns **100**; an exact-100 sum stays 100.
- **`quota_reduced` alone → 25, NOT an alert:** "1,000 credits per month" → "500 credits per month" yields only the `quota_reduced` signal; classification at score 25 is not `ZO_PIVOT_ALERT`.
- **`free_tier_removed` alone → 35, alert:** explicit removal text scores exactly 35 and classifies `ZO_PIVOT_ALERT`; the same text at score 34 does **not** alert — the ≥35 threshold is exact.
- **UNCERTAIN preserved:** text with no free/trial language → `UNCERTAIN`; empty text → `UNCERTAIN`; `summaryFromText` on evidence-free text → `UNCERTAIN`. Trial-only language → `PAID_ONLY / TRIAL_ONLY`. (In `scan.ts`, an UNCERTAIN detection with score <35 also does not overwrite a provider's previously known status.)

## 5. Scan semantics

**Mountain time / DST — LIVE-PROBED, all sane.** `mountainDateParts` uses `Intl.DateTimeFormat` with `timeZone: "America/Denver"`, so DST is handled by the platform tz database:
- Spring forward 2026-03-08: `08:59Z → 01:59 MST`, `09:00Z → 03:00 MDT` (2 AM correctly skipped), same local date throughout.
- Fall back 2026-11-01: `07:00Z → 01:00 MDT` and `08:00Z → 01:00 MST` — the repeated hour yields the **same local date**, so the `daily:<date>` run key cannot double-fire.
- The architecture's dual-hour UTC cron design checks out: 8:00 AM Denver is `15:00Z` in MST and `14:00Z` in MDT, and the handler skips any invocation whose local hour ≠ 8.

**`normalizeCandidateUrl` — LIVE-PROBED.** Dedupes: trailing slash (`/foo/` → `/foo`), scheme/host case, URL fragments, tracking params (`utm_*`, `ref`, `source`, `campaign` are stripped; real params kept), default ports. Rejects non-HTTP(S) and unparseable input (returns `null`).
**Gaps found:** it does **not** fold `www.` (`https://www.example.com/a` ≠ `https://example.com/a`) and does **not** normalize query-param order (`?b=2&a=1` ≠ `?a=1&b=2`). Either variant of the same candidate page can therefore be stored twice. (Partial mitigation in `discoverCandidates`: the dedupe hash lowercases the whole URL, so path-case variants do collapse at insert.)

**Failed fetch never advances the baseline — CODE-LEVEL, confirmed in `scan.ts`.** `fetchSource` returns a warning (codes: `blocked_or_rate_limited`, `http_<status>`, `unsupported_content_type`, `empty_or_changed_layout`, `timeout`, `response_too_large`, `fetch_error`) with `contentHash: null` and empty text on every failure path. In `runTierWatchScan`: warned results are recorded via `recordWarning`; the `usable` set excludes any result with a warning; if no source is usable, the provider row is touched **only** for `lastCheckedAt` — status, score, and evidence are left intact. The comparison baseline is selected with `isNotNull(contentHash)` **and** `isNull(fetchWarning)`, so a failed snapshot can never become the "before" text. (Failed fetches do still insert a snapshot row carrying the warning — an audit trail, correctly excluded from baselining.) A too-small page (<40 chars of text) is treated as a failure with the detail "the prior baseline was retained", exactly per requirements.

**Seed cohort — CODE-LEVEL, confirmed empty at runtime.** `server/tierwatch/seed.ts`: `export const seedProviders: SeedProvider[] = []`, and `seedTierWatchProviders()` returns immediately on the empty array. So a first boot shows an **empty watchlist** (overview `providerCount: 0`): no providers exist until discovery candidates are approved — there is no create-provider procedure in `routers.ts`, only `approveCandidate` (from discovery) and `updateProviderSources`. The requirements' "Initial provider cohort" was never populated; this matches the parent agent's static grade.

**Idempotency — CODE-LEVEL.** Uniqueness is enforced in the schema: `tw_runs.runKey` unique, `tw_snapshots` unique on `(runId, providerId, sourceKey)`, `tw_changes` unique on `(runId, providerId, signalCode)`, `tw_candidates.urlHash` unique; inserts use `onDuplicateKeyUpdate`. A retried scheduled callback for a **completed** run returns the stored result with `reused: true` without re-fetching. Nuance: a run that finished with warnings is stored as status `partial`, and only `completed` runs short-circuit — a retry of a partial run re-executes the scan under the same run row (records still cannot duplicate, thanks to the upserts, but pages are re-fetched).

**Report shape — CODE-LEVEL.** `buildReport` emits exactly the four required sections — new candidates, newly flagged Zo Pivot changes, upcoming resets/expirations, fetch warnings — plus an "Other verified provider changes" section, and closes with an explicit scope line stating that social/X search is **not** treated as checked. Discovery queries only Hacker News Algolia and GitHub public search, as the architecture specifies. No code path in `server/tierwatch/` sends email, posts publicly, or touches provider accounts.

## 6. Acceptance checks (requirements.md) — status

| # | Check | Status |
|---|---|---|
| 1 | Scan creates idempotent run record, snapshots, summaries, changes, warnings | **Code-verified** (schema constraints + upserts, §5); not live-run — no MySQL available here |
| 2 | Retries/repeated content don't duplicate changes or reports | **Code-verified** for completed runs; partial-run nuance in §5 |
| 3 | Risk scores match weights, cap 100 | ✅ **Live-verified** (§4) + unit tests |
| 4 | Report separates candidates / alerts / resets / warnings | **Code-verified** (`buildReport`, §5) |
| 5 | Failed fetch leaves last status intact, records warning | **Code-verified** (§5) |
| 6 | UI browses providers, before/after evidence, run health, exports | **Code-verified** — `client/src/pages/Home.tsx` calls `trpc.tierwatch.*` in 12 places; all procedures exist; `/` serves the client live. Not click-tested (no browser/auth available here) |
| 7 | Recurring monitor registered only after handler ready; schedule/readiness reported truthfully | **Not verifiable from the tree** — nothing in the code registers a schedule (`heartbeat.ts` is imported by nothing); registration is a Manus-platform action. The callback handler itself exists and its 8 AM Denver gate is live-probe-verified (§5) |

## 7. Portability verdict — what ties it to Manus, and what Contabo would take

**Manus-tied `_core` modules, and whether TierWatch actually calls them:**

| Module | Manus tie | Used by TierWatch at runtime? |
|---|---|---|
| `sdk.ts` | Verifies sessions and cron identity against the Manus OAuth server (`MANUS_OAUTH_API_URL`) and Manus API (`MANUS_API_URL` + `MANUS_API_KEY`); session JWTs signed with `MANUS_JWT_SECRET` | **Yes** — every tRPC request (`context.ts`) and the `/api/scheduled/monitor` identity check |
| `oauth.ts` | `/api/oauth/callback` exchanges the auth code via `sdk` against the Manus OAuth server | **Yes** — it is the only login path |
| `env.ts` | All config is `MANUS_*` names; `OWNER_OPEN_ID` decides who gets `role='admin'` on user upsert (`db.ts`) | **Yes** |
| `publicConfig.ts` | Serves `window.__MANUS_CONFIG__` incl. the OAuth portal URL the client uses to start login (empty off-platform, §3) | **Yes** (served; harmless but login-critical) |
| `systemRouter.ts` → `notification.ts` | `system.notifyOwner` mutation calls the Manus notification API | Mounted in `appRouter`, but **no TierWatch feature depends on it** |
| `heartbeat.ts` | Client library for the Manus WebDev Heartbeat scheduler service | **No** — imported by nothing in the tree |
| `llm.ts`, `imageGeneration.ts`, `voiceTranscription.ts`, `map.ts`, `storageProxy.ts`, `server/storage.ts` (S3 via Manus storage gateway) | Manus Forge/storage/maps services | **No** — imported only by template tests or by nothing at all |

Everything in `server/tierwatch/`, the business logic in `server/routers.ts`, the `db.ts` pool handling, the Drizzle schema + migrations, and the whole client are platform-neutral (Express/tRPC/Drizzle/MySQL, plain HTTPS fetches with SSRF guards, keyless HN Algolia + GitHub search for discovery). The shipped `Dockerfile` (node:22 + corepack pnpm) is likewise platform-independent as a build recipe.

**Running it on the user's own Linux box (Contabo) would require:**
1. **A MySQL database** (MySQL 8 or MariaDB 10.x): set `DATABASE_URL`, run `pnpm db:migrate` (applies `0000` users + `0001` all `tw_*` tables). This is the only hard infrastructure dependency.
2. **Runtime env:** `DATABASE_URL`, `PORT`, `NODE_ENV=production` — plus, as shipped, the Manus auth env (`MANUS_OAUTH_API_URL`, `MANUS_PROJECT_ID`, `MANUS_JWT_SECRET`, `MANUS_API_URL`, `MANUS_API_KEY`, `OWNER_OPEN_ID`), because:
3. **An auth replacement** (the real work): login as shipped requires the live Manus OAuth service — off-platform there is no way to sign in at all (§3). Self-hosting means replacing `sdk.authenticateRequest`/`oauth.ts` with a local mechanism (e.g., single-owner password login issuing a compatible session cookie) and ensuring the owner row carries `role='admin'` (the `OWNER_OPEN_ID` shortcut in `db.ts` keys admin promotion to a Manus openId).
4. **A scheduler replacement:** `/api/scheduled/monitor` demands a Manus cron identity (cron-prefixed openId + `taskUid`, verified through the Manus API). On Contabo, swap that check for a shared-secret header and drive it with an ordinary cron at 14:00 and 15:00 UTC — the handler's own 8 AM Denver gate (DST-verified in §5) picks the right one — or invoke `runTierWatchScan` from a local script.
5. Nothing else: no other external service, API key, or Manus endpoint is needed for the core monitoring features.

## 8. Defects & observations

- **D1 (minor, real):** `POST /api/scheduled/monitor` with **no** session returns **500**, not the intended 401. `sdk.authenticateRequest` *throws* `ForbiddenError("Invalid session cookie")` when no valid session exists, and the handler's catch-all converts any throw into `500 {"error":"TierWatch scheduled scan failed"}`. The intended 401 path is only reached when a valid non-cron session is presented. Fail-closed (no scan runs), but the status code misreports an auth failure as a server failure.
- **O1:** `normalizeCandidateUrl` doesn't fold `www.` or query-param order (§5) — duplicate candidates can slip in through those two variants.
- **O2:** A 50% quota cut (1,000 → 500 credits/month) leaves the status label at `FREE_GENEROUS`: the ≤100-amount "small recurring quota" heuristic in `classifyTier` doesn't trip at 500, and no restricted-terms language is present. The 25-point score *is* stored on the provider row, so the signal isn't lost — but the status word understates it. Within the requirements as written (only ≥35 must alert); flagged as a labeling nuance, not a scoring bug.
- **O3:** Partial runs re-execute on retry (§5) — records stay idempotent, execution is at-least-once for runs that had warnings.
- **O4:** The seed cohort is empty and there is no manual provider-creation path (§5) — the product boots empty and can only be populated via discovery → approve. The requirements' researched starter cohort does not exist yet.

## Bottom line

The build is real and unusually disciplined: install/typecheck/build clean, **119/119 tests pass** (TierWatch's own 5/5), the scoring core is **live-proven exact** (weights, 100 cap, 35 alert threshold, UNCERTAIN preservation), the Mountain-time/DST logic is **live-proven** across both 2026 transitions, and the failed-fetch/baseline semantics are correct in code. It boots and serves its client and health route with no platform present, and its auth gate demonstrably leaks nothing. What was **not** — and could not be — proven here is a live scan against a database: the app is MySQL-only and this VM has no MySQL. The two genuine blockers to the user running it on his own box are exactly the ones the static grade predicted: **(1) it needs a MySQL database, and (2) its login and scheduler identity are wired to Manus services and must be replaced** — everything else in TierWatch's own code is portable as-is. The empty seed cohort (O4) means even a successful self-host starts with an empty watchlist.
