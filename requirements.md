# TierWatch requirements

## Product intent
TierWatch is a private monitoring dashboard for AI builders, autonomous computer/agent platforms, sandboxes, IDE agents, and LLM/inference providers that advertise free access. It compares public terms over time and highlights possible monetization tightening (“Zo Pivot” signals).

## User-visible capabilities
- Maintain a categorized provider watchlist with official pricing, limits/credits, terms, and changelog/release-note URLs.
- Store timestamped source extracts and normalized free-tier summaries in durable managed database tables; support JSON export for a watchlist and snapshots.
- Classify each provider as `FREE_GENEROUS`, `FREE_RESTRICTED`, `ZO_PIVOT_ALERT`, or `PAID_ONLY / TRIAL_ONLY`; preserve an explicit uncertain/review state when the sources do not support a factual classification.
- Compare each successful scan to its previous snapshot, retain evidence and exact before/after values, and calculate a 0–100 pivot-risk score using the user's weighted signals: free-tier removal/hiding (+35), quota/credit/runtime reduction (+25), move to metering or paid cloud hosting (+25), acquisition/enterprise pivot/compute-cost warning (+15), capped at 100.
- Discover candidates from accessible public launch/developer sources, deduplicate by canonical URL/domain, and keep them as reviewable candidates rather than silently auto-adding unverified providers to the active watchlist.
- Generate a concise Markdown-compatible latest report for new candidates, newly flagged changes, upcoming explicit resets/expirations, and fetch warnings.
- Record blocked, changed-layout, rate-limited, and otherwise failed sources as warnings; a failed fetch must not be treated as a deleted tier or advance that provider's baseline.
- Support a manual scan from the dashboard and an unattended daily scan at 8:00 a.m. Mountain time.

## Monitoring semantics
- Only official provider pages are evidence for a provider's free-tier terms; launch feeds are discovery leads, not proof of pricing.
- Keep a raw source extract, retrieval time, URL, content hash, normalized summary, and source warnings for auditability.
- A material change should be shown with its evidence URL and before/after summary. Heuristic findings are labeled as suspected and should not claim exact quotas when extraction is ambiguous.
- Scheduled callbacks must be idempotent across retries and deduplicated to one completed run per Mountain local date. The scheduler uses UTC; handle Mountain daylight-saving changes without duplicate daily scans.
- Do not send email, post publicly, change provider accounts, or purchase services.

## Initial provider cohort
Research a balanced starter cohort across builders, IDE agents, computer-use/agent platforms, sandboxes, and inference providers. Provider-specific quotas and statuses must be populated only from current official sources and retain provenance.

## Private data and access
The project is intended for the owner. Keep the dashboard and API behind Manus authentication/owner access; do not publish public pricing claims or expose private raw snapshots through unauthenticated API routes.

## Acceptance checks
1. A successful scan creates an idempotent run record, raw/versioned snapshots, normalized summaries, change rows, and fetch warnings as applicable.
2. Repeated content or a retried scheduled request does not duplicate changes or reports.
3. Risk scores match the configured signal weights and cap at 100.
4. The latest report separates newly discovered candidates, new pivot alerts, upcoming resets/expirations, and warnings.
5. A failed page fetch leaves the last known status intact and records a warning.
6. The UI can browse providers, inspect before/after evidence, view run health, and export the watchlist/report.
7. The recurring monitor is registered only after the published handler is ready; the configured schedule and current publication/readiness state are reported truthfully.

## Source coverage caveat
Public pricing and changelog pages can be monitored without provider credentials, but automated scraping can be blocked or layouts can change. Social-network search, especially X, may not expose a stable anonymous feed; such a source must be shown as unavailable unless a supported public feed/API is configured. No unavailable source is to be represented as successfully checked.
