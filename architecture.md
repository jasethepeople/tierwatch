# TierWatch architecture and design

## Architecture
- **Runtime:** Manus-managed Web project using the initialized React + Express + tRPC + Drizzle stack, with the managed MySQL database. Development and publication share this database; all migrations and scheduled writes must be additive and reviewed.
- **Server:** Keep all fetching, normalization, scoring, scheduling callbacks, database writes, exports, and authorization on the server. Frontend requests use typed tRPC procedures. The `/api/scheduled/*` HTTP callback is the platform-scheduler entry point and must validate its signed project JWT, resolve its task identity through the documented auth service, and be idempotent.
- **Persistence:** Additive Drizzle schema: providers/watchlist; source snapshots (retrieval URL/time/hash/raw text/normalized summary); monitoring runs (daily idempotency key, status, counts); change records (evidence and before/after summary, score, signal reasons); discovery candidates; and fetch warnings. Retain raw page extracts with bounded size. Provide deterministic JSON/Markdown exports rather than writing ephemeral local SQLite files in the hosted runtime.
- **Fetching and discovery:** Monitor official provider pages configured on each provider. Discovery uses accessible public sources such as Hacker News Algolia and GitHub public search; a Product Hunt public feed/page is best effort. X/social is not assumed accessible anonymously. Use explicit timeouts, bounded response sizes, per-host pacing, conditional requests where supported, and a source-specific warning on failures. Candidates are deduplicated and held for review.
- **Normalization:** Convert HTML to readable text, retain the extract and SHA-256 hash, detect explicit recurring-free/trial-only language, quota and reset facts, metering/paid-hosting language, acquisitions, and compute-cost warnings. Use cautious deterministic heuristics; do not infer a quota from an unparseable page. Keep the prior normalized state when a fetch fails. Surface extraction uncertainty.
- **Scoring:** Implement the user's additive signal weights (35/25/25/15; max 100), with evidence links and a transparent list of triggered signals. Assign `ZO_PIVOT_ALERT` when an explicit free-tier removal is observed or a newly detected high-confidence contraction reaches the chosen alert threshold; do not turn arbitrary page edits into pivot alerts. Keep `UNCERTAIN` as an internal review state for insufficient evidence.
- **Idempotency and timezone:** Store a unique scan key per Mountain local date for scheduled work and unique provider snapshots per run. Scheduler cron is UTC-only, so use a single daily `14,15` UTC job and let the callback proceed only at 8:00 a.m. `America/Denver`; skip the adjacent UTC hour and protect with the unique local-date key. This follows MST and MDT without manually changing the schedule.
- **Security:** Owner-only project visibility when published; all private data APIs require a verified application session or the signed scheduled-callback identity. Do not trust IDs, auth claims, or schedule payload fields supplied by the browser/callback body.
- **Scheduling and delivery:** Register the HTTP schedule through the WebDev Heartbeat service only after the handler is included in a published version. The current task is to build and preview the app; publication is a separate user-controlled action. After publication, the authenticated schedule must be created and its first execution verified.

## Data flow
1. Fetch a provider's official pricing, limits, terms, and changelog URLs with bounded requests.
2. Convert each successful response to source text, hash and persist a snapshot; leave status unchanged for failed pages and add a warning.
3. Normalize the successful extracts; compare against the last successful snapshot, compute change signals, and persist exact before/after evidence.
4. Query HN/GitHub (and optional public Product Hunt sources) for recent candidate launches; deduplicate and store as reviewable candidates.
5. Create a daily Markdown report and dashboard metrics. Expose JSON exports for the watchlist and snapshot history.

## UI / visual design
Style candidates: **Audit Ledger (0.08):** a clean evidence-first monitoring ledger with restrained ink, warm paper, and small signal colors. **Night Shift Console (0.06):** a dark ops interface with crisp lime/cyan alert accents. **Research Atlas (0.04):** a light editorial directory with dense notes and source annotations. Choose **Audit Ledger** for scanability and evidence trust.

- **Design Movement:** Contemporary editorial data-viz / analyst notebook, applied to a practical operational dashboard.
- **Core Principles:** Provenance before interpretation; urgent changes are legible without alarm fatigue; compact information density; uncertainty stays visible.
- **Color Philosophy:** Warm off-white surface and deep graphite ink provide a calm reading canvas; muted green denotes verified ongoing free access, amber marks restrictions/review, and restrained red signals confirmed or strong pivot risk.
- **Layout Paradigm:** A broad evidence ledger with a narrow left navigation rail, headline metrics, compact status strips, and a provider-first table that opens into a source-and-history detail drawer; avoid card-grid sprawl.
- **Signature Elements:** Fine ruled separators, a tiny source-origin marker next to every claim, and a slim colored “risk spine” at the left edge of a flagged row.
- **Interaction Philosophy:** Filters and tabs are immediate; history and sources expand inline; scan actions show progress and preserve results if a source fails; all risky claims can be traced to raw evidence.
- **Animation:** Short 120–180 ms fades/height transitions for drawers and toasts; no ambient movement; reduced-motion respected.
- **Typography System:** System sans for readable interface text with a monospace face for quota values, timestamps, hashes, and score chips; clear tabular numerals.
- **Brand Essence:** Evidence-led early warning for the economics of free AI tooling; precise, skeptical, useful. Personality: observant, sober, practical.
- **Brand Voice:** Headlines state the signal, not hype. Examples: “What changed since the last scan?” and “No verified free-tier contraction detected.”
- **Wordmark & Logo:** A compact wordmark with a small two-line watch/ledger glyph; no decorative stock imagery.
- **Signature Brand Color:** Signal teal `#087E83`, reserved for TierWatch controls and verified source markers.

## Project structure
- `drizzle/schema.ts` — feature tables/types.
- `drizzle/` — additive SQL migrations.
- `server/tierwatch/` — types, fetchers, normalization, scoring, and scan orchestration.
- `server/routers.ts` — owner-authenticated reads, manual scans, exports, and candidate review actions.
- `server/_core/index.ts` — heartbeat HTTP callback and readiness.
- `client/src/pages/Home.tsx` and focused components — dashboard and evidence views.
- `requirements.md` — product acceptance and monitoring semantics.
