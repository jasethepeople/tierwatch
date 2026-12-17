import { useEffect, useMemo, useState } from "react";
import {
  Activity, AlertTriangle, ArrowDownToLine, ArrowRight, Bell, Check, ChevronDown,
  CircleHelp, Clock3, ExternalLink, FileText, Filter, Globe2, LoaderCircle,
  LogOut, Plus, Radar, RefreshCw, Search, ShieldCheck, Sparkles, X,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/_core/hooks/useAuth";
import { startLogin } from "@/const";
import { trpc } from "@/lib/trpc";

type Tab = "watchlist" | "candidates" | "activity";
const CATEGORIES = ["all", "app-builder", "computer-agent", "sandbox", "inference-api", "ide-agent"];
const STATUSES = ["all", "FREE_GENEROUS", "FREE_RESTRICTED", "ZO_PIVOT_ALERT", "PAID_ONLY / TRIAL_ONLY", "UNCERTAIN"];

function statusTone(status: string) {
  if (status === "ZO_PIVOT_ALERT") return "tone-alert";
  if (status === "FREE_GENEROUS") return "tone-good";
  if (status === "FREE_RESTRICTED") return "tone-warn";
  if (status === "PAID_ONLY / TRIAL_ONLY") return "tone-muted";
  return "tone-unknown";
}

function statusLabel(status: string) {
  return status === "PAID_ONLY / TRIAL_ONLY" ? "PAID / TRIAL" : status.replaceAll("_", " ");
}

function formatDate(value?: Date | string | null) {
  if (!value) return "Not scanned yet";
  const date = new Date(value);
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

function downloadFile(name: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function LoginGate() {
  return (
    <main className="gate-wrap">
      <div className="gate-card">
        <div className="brand-lockup"><span className="brand-mark"><Radar size={23} /></span><span>Tier<span className="brand-accent">Watch</span></span></div>
        <p className="eyebrow">PRIVATE MONITORING WORKSPACE</p>
        <h1>Keep an eye on the free tier.</h1>
        <p className="muted">Sign in with Manus to view the watchlist, snapshots, and change evidence.</p>
        <button className="primary-button wide" onClick={() => startLogin()}><ShieldCheck size={16} /> Continue with Manus</button>
      </div>
    </main>
  );
}

function EmptyState({ icon: Icon, title, detail }: { icon: typeof CircleHelp; title: string; detail: string }) {
  return <div className="empty-state"><span className="empty-icon"><Icon size={20} /></span><strong>{title}</strong><p>{detail}</p></div>;
}

export default function Home() {
  const auth = useAuth();
  const utils = trpc.useUtils();
  const [tab, setTab] = useState<Tab>("watchlist");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [status, setStatus] = useState("all");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [sourceDraft, setSourceDraft] = useState<Record<string, string>>({});

  const overview = trpc.tierwatch.overview.useQuery(undefined, { enabled: auth.user?.role === "admin", refetchInterval: 60_000 });
  const providers = trpc.tierwatch.providers.useQuery({ category, status, search }, { enabled: auth.user?.role === "admin" });
  const candidates = trpc.tierwatch.candidates.useQuery({ status: "new" }, { enabled: auth.user?.role === "admin" });
  const runs = trpc.tierwatch.runs.useQuery(undefined, { enabled: auth.user?.role === "admin" });
  const report = trpc.tierwatch.report.useQuery(undefined, { enabled: auth.user?.role === "admin" });
  const detail = trpc.tierwatch.providerDetail.useQuery({ providerId: selectedId ?? 0 }, { enabled: auth.user?.role === "admin" && selectedId !== null });

  const runNow = trpc.tierwatch.runNow.useMutation({
    onSuccess: async (result) => {
      toast.success(result.status === "partial" ? "Scan finished with source warnings" : "Monitoring scan complete", { description: `${result.providersChecked} providers checked · ${result.changesFound} changed · ${result.warningsFound} warnings` });
      await Promise.all([utils.tierwatch.overview.invalidate(), utils.tierwatch.providers.invalidate(), utils.tierwatch.runs.invalidate(), utils.tierwatch.report.invalidate(), utils.tierwatch.candidates.invalidate()]);
    },
    onError: (error) => toast.error("Scan did not complete", { description: error.message }),
  });
  const approve = trpc.tierwatch.approveCandidate.useMutation({ onSuccess: async (result) => { toast.success(`${result.providerName} added to watchlist`, { description: "Add official pricing and limits URLs before relying on automated monitoring." }); await Promise.all([utils.tierwatch.candidates.invalidate(), utils.tierwatch.providers.invalidate(), utils.tierwatch.overview.invalidate()]); } });
  const dismiss = trpc.tierwatch.dismissCandidate.useMutation({ onSuccess: async () => { toast.success("Candidate dismissed"); await Promise.all([utils.tierwatch.candidates.invalidate(), utils.tierwatch.overview.invalidate()]); } });
  const saveSources = trpc.tierwatch.updateProviderSources.useMutation({ onSuccess: async () => { toast.success("Source links saved"); await Promise.all([utils.tierwatch.providerDetail.invalidate(), utils.tierwatch.providers.invalidate()]); } });
  const exportWatchlist = trpc.tierwatch.exportWatchlist.useQuery(undefined, { enabled: false });
  const exportSnapshots = trpc.tierwatch.exportSnapshots.useQuery(undefined, { enabled: false });

  useEffect(() => {
    if (!detail.data?.provider) return;
    const provider = detail.data.provider;
    setSourceDraft({
      websiteUrl: provider.websiteUrl ?? "",
      pricingUrl: provider.pricingUrl ?? "",
      limitsUrl: provider.limitsUrl ?? "",
      termsUrl: provider.termsUrl ?? "",
      changelogUrl: provider.changelogUrl ?? "",
    });
  }, [detail.data?.provider]);

  const latest = overview.data?.lastRun;
  const rows = providers.data ?? [];
  const visibleProviders = useMemo(() => rows, [rows]);

  if (auth.loading) return <main className="loading-screen"><LoaderCircle className="spin" size={24} /><span>Loading your workspace…</span></main>;
  if (!auth.isAuthenticated) return <LoginGate />;
  if (auth.user?.role !== "admin") return <main className="gate-wrap"><div className="gate-card"><ShieldCheck size={25} /><p className="eyebrow">OWNER ACCESS ONLY</p><h1>This workspace is private.</h1><p className="muted">TierWatch data is available only to the project owner.</p><button className="secondary-button" onClick={() => auth.logout()}>Sign out</button></div></main>;

  const handleExportWatchlist = async () => {
    const result = await exportWatchlist.refetch();
    if (result.data) downloadFile("watchlist.json", JSON.stringify(result.data, null, 2), "application/json");
  };
  const handleExportSnapshots = async () => {
    const result = await exportSnapshots.refetch();
    if (result.data) downloadFile("snapshots.json", JSON.stringify(result.data, null, 2), "application/json");
  };
  const handleExportReport = () => downloadFile("changes_latest.md", report.data?.markdown ?? "# TierWatch\n\nNo scan report yet.", "text/markdown");

  return (
    <div className="app-shell">
      <aside className="side-rail">
        <div className="brand-lockup"><span className="brand-mark"><Radar size={21} /></span><span>Tier<span className="brand-accent">Watch</span></span></div>
        <div className="rail-label">MONITOR</div>
        <nav className="rail-nav" aria-label="Main navigation">
          <button className={tab === "watchlist" ? "rail-link active" : "rail-link"} onClick={() => setTab("watchlist")}><Globe2 size={17} /><span>Watchlist</span><span className="nav-count">{overview.data?.providerCount ?? "—"}</span></button>
          <button className={tab === "candidates" ? "rail-link active" : "rail-link"} onClick={() => setTab("candidates")}><Sparkles size={17} /><span>New candidates</span><span className="nav-count">{overview.data?.candidateCount ?? 0}</span></button>
          <button className={tab === "activity" ? "rail-link active" : "rail-link"} onClick={() => setTab("activity")}><Activity size={17} /><span>Run history</span></button>
        </nav>
        <div className="rail-bottom">
          <div className="coverage-box"><div className="coverage-title"><span className="pulse-dot" /> SOURCES ACTIVE</div><p>Official provider pages, Hacker News, and GitHub public search.</p><p className="coverage-note">X/social search is not connected. Discovery leads need verification.</p></div>
          <button className="rail-link" onClick={() => auth.logout()}><LogOut size={17} /><span>Sign out</span></button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div><div className="eyebrow">FREE-TIER INTELLIGENCE</div><h1>{tab === "watchlist" ? "Provider watchlist" : tab === "candidates" ? "New candidates" : "Monitoring history"}</h1></div>
          <div className="top-actions">
            <div className="schedule-pill"><Clock3 size={15} /><span>Daily · 8:00 a.m. Mountain · pending activation</span></div>
            <button className="secondary-button" onClick={handleExportWatchlist}><ArrowDownToLine size={15} /> Export watchlist</button>
            <button className="primary-button" disabled={runNow.isPending} onClick={() => runNow.mutate()}>{runNow.isPending ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />} {runNow.isPending ? "Scanning…" : "Run scan"}</button>
          </div>
        </header>

        <section className="content-wrap">
          <div className="metric-strip">
            <article className="metric-card"><span className="metric-label">WATCHED PROVIDERS</span><strong>{overview.data?.providerCount ?? "—"}</strong><span className="metric-foot">Across builders, agents & inference</span></article>
            <article className="metric-card metric-alert"><span className="metric-label">PIVOT ALERTS</span><strong>{overview.data?.alertCount ?? "—"}</strong><span className="metric-foot">Newly tightening free tiers</span></article>
            <article className="metric-card"><span className="metric-label">NEW CANDIDATES</span><strong>{overview.data?.candidateCount ?? "—"}</strong><span className="metric-foot">Discovery leads to verify</span></article>
            <article className="metric-card"><span className="metric-label">LAST SUCCESSFUL CHECK</span><strong className="metric-time">{latest?.finishedAt ? formatDate(latest.finishedAt) : "Not run yet"}</strong><span className="metric-foot">{latest ? `${latest.providersChecked} providers · ${latest.warningsFound} warnings` : "Baseline scan pending"}</span></article>
          </div>

          {tab === "watchlist" && <>
            <div className="section-heading"><div><h2>Current coverage</h2><p>Official plan pages are compared against the last successful snapshot.</p></div><div className="export-group"><button className="text-button" onClick={handleExportSnapshots}><ArrowDownToLine size={14} /> Snapshot JSON</button><button className="text-button" onClick={handleExportReport}><FileText size={14} /> Latest Markdown</button></div></div>
            <div className="filter-row">
              <label className="search-box"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search providers, features, or quotas" /></label>
              <label className="filter-select"><Filter size={14} /><select value={category} onChange={(event) => setCategory(event.target.value)}>{CATEGORIES.map((item) => <option key={item} value={item}>{item === "all" ? "All categories" : item.replaceAll("-", " ")}</option>)}</select><ChevronDown size={13} /></label>
              <label className="filter-select status-select"><select value={status} onChange={(event) => setStatus(event.target.value)}>{STATUSES.map((item) => <option key={item} value={item}>{item === "all" ? "All statuses" : statusLabel(item)}</option>)}</select><ChevronDown size={13} /></label>
            </div>
            <div className="table-shell">
              <div className="table-scroll"><table className="provider-table">
                <thead><tr><th>Provider</th><th>Category</th><th>Free-tier status</th><th>Pivot risk</th><th>Last checked</th><th aria-label="Details" /></tr></thead>
                <tbody>{visibleProviders.map((provider) => <tr key={provider.id} onClick={() => setSelectedId(provider.id)} className="click-row">
                  <td><div className="provider-name"><span className="provider-monogram">{provider.name.slice(0, 1)}</span><span><strong>{provider.name}</strong><small>{provider.websiteUrl ? new URL(provider.websiteUrl).hostname.replace(/^www\./, "") : "No website source"}</small></span></div></td>
                  <td><span className="category-chip">{provider.category.replaceAll("-", " ")}</span></td>
                  <td><span className={`status-pill ${statusTone(provider.status)}`}><i />{statusLabel(provider.status)}</span></td>
                  <td><div className="risk-cell"><div className="risk-track"><span style={{ width: `${provider.pivotRiskScore}%` }} className={provider.pivotRiskScore >= 35 ? "risk-fill high" : provider.pivotRiskScore > 0 ? "risk-fill medium" : "risk-fill"} /></div><b>{provider.pivotRiskScore}</b></div></td>
                  <td className="last-check">{formatDate(provider.lastCheckedAt)}</td><td><ArrowRight size={16} className="row-arrow" /></td>
                </tr>)}</tbody>
              </table>
              {!providers.isLoading && visibleProviders.length === 0 && <EmptyState icon={Globe2} title="No providers match this view" detail="Try another filter, or add a candidate from the discovery queue." />}
              {providers.isLoading && <div className="loading-inline"><LoaderCircle className="spin" size={18} /> Loading watchlist…</div>}
              </div>
              <div className="table-footer"><span>{visibleProviders.length} tracked providers</span><span>Risk scores use the specified 35 / 25 / 25 / 15 signal weights.</span></div>
            </div>
          </>}

          {tab === "candidates" && <>
            <div className="section-heading"><div><h2>Discovery queue</h2><p>Launch-source mentions are leads—not verified pricing claims. Confirm official plan pages before tracking.</p></div></div>
            <div className="candidate-list">
              {(candidates.data ?? []).map((candidate) => <article className="candidate-card" key={candidate.id}>
                <div className="candidate-main"><div className="candidate-mark"><Sparkles size={18} /></div><div><div className="candidate-title-row"><h3>{candidate.name}</h3><span className="category-chip">{candidate.category.replaceAll("-", " ")}</span></div><p>{candidate.summary || candidate.freeTierEvidence}</p><div className="candidate-source">Found via {candidate.sourceName} · {formatDate(candidate.firstSeenAt)} · <a href={candidate.sourceUrl} target="_blank" rel="noreferrer">source <ExternalLink size={12} /></a></div></div></div>
                <div className="candidate-actions"><a className="icon-link" href={candidate.candidateUrl} target="_blank" rel="noreferrer" title="Open candidate"><ExternalLink size={16} /></a><button className="secondary-button small" disabled={approve.isPending} onClick={() => approve.mutate({ candidateId: candidate.id })}><Plus size={14} /> Add to watchlist</button><button className="quiet-button" onClick={() => dismiss.mutate({ candidateId: candidate.id })} title="Dismiss"><X size={16} /></button></div>
                <div className="candidate-evidence"><CircleHelp size={14} /> {candidate.freeTierEvidence}</div>
              </article>)}
              {!candidates.isLoading && (candidates.data ?? []).length === 0 && <EmptyState icon={Sparkles} title="No new candidates yet" detail="Run a scan to look for relevant new tools in HN and GitHub public search." />}
            </div>
          </>}

          {tab === "activity" && <>
            <div className="section-heading"><div><h2>Run history</h2><p>Each record summarizes a single incremental scan and its source health.</p></div><button className="text-button" onClick={handleExportReport}><FileText size={14} /> Download latest report</button></div>
            <div className="history-layout"><div className="run-list">
              {(runs.data ?? []).map((run) => <article className="run-row" key={run.id}><span className={run.status === "failed" ? "run-state failed" : run.warningsFound ? "run-state warning" : "run-state"}><i /></span><div className="run-copy"><strong>{run.mode === "scheduled" ? "Scheduled monitor" : "Manual scan"}</strong><small>{formatDate(run.startedAt)} · {run.localDate ?? "date unavailable"}</small></div><div className="run-counts"><b>{run.providersChecked}</b><small>providers</small></div><div className="run-counts"><b>{run.changesFound}</b><small>changes</small></div><div className="run-counts"><b>{run.warningsFound}</b><small>warnings</small></div><span className="run-status-text">{run.status}</span></article>)}
              {!runs.isLoading && (runs.data ?? []).length === 0 && <EmptyState icon={Clock3} title="No scans in history" detail="Run an initial scan to establish the first baseline." />}
            </div><aside className="report-preview"><div className="report-head"><span><FileText size={15} /> LATEST REPORT</span><button className="icon-link" onClick={handleExportReport} title="Download report"><ArrowDownToLine size={15} /></button></div><pre>{report.data?.markdown ?? "# TierWatch\n\nNo report yet. Run the initial baseline scan to start."}</pre></aside></div>
          </>}
        </section>
      </main>

      {selectedId !== null && <div className="drawer-backdrop" onClick={() => setSelectedId(null)}>
        <aside className="detail-drawer" onClick={(event) => event.stopPropagation()}>
          <div className="drawer-top"><span className="eyebrow">PROVIDER RECORD</span><button className="icon-button" onClick={() => setSelectedId(null)}><X size={18} /></button></div>
          {detail.isLoading || !detail.data ? <div className="loading-inline"><LoaderCircle className="spin" size={18} /> Loading source history…</div> : <>
            <div className="drawer-title"><span className="provider-monogram large">{detail.data.provider.name.slice(0, 1)}</span><div><h2>{detail.data.provider.name}</h2><span className={`status-pill ${statusTone(detail.data.provider.status)}`}><i />{statusLabel(detail.data.provider.status)}</span></div></div>
            <p className="drawer-summary">{detail.data.provider.freeTierEvidence || "No current free-tier evidence recorded."}</p>
            <div className="drawer-risk"><span>Pivot-risk score</span><strong>{detail.data.provider.pivotRiskScore}<small>/100</small></strong></div>
            <section className="drawer-section"><h3>Official source links</h3>
              <label>Website<input value={sourceDraft.websiteUrl ?? ""} onChange={(event) => setSourceDraft({ ...sourceDraft, websiteUrl: event.target.value })} placeholder="https://…" /></label>
              <label>Pricing<input value={sourceDraft.pricingUrl ?? ""} onChange={(event) => setSourceDraft({ ...sourceDraft, pricingUrl: event.target.value })} placeholder="https://…" /></label>
              <label>Limits / credits<input value={sourceDraft.limitsUrl ?? ""} onChange={(event) => setSourceDraft({ ...sourceDraft, limitsUrl: event.target.value })} placeholder="https://…" /></label>
              <label>Terms<input value={sourceDraft.termsUrl ?? ""} onChange={(event) => setSourceDraft({ ...sourceDraft, termsUrl: event.target.value })} placeholder="https://…" /></label>
              <label>Changelog<input value={sourceDraft.changelogUrl ?? ""} onChange={(event) => setSourceDraft({ ...sourceDraft, changelogUrl: event.target.value })} placeholder="https://…" /></label>
              <button className="primary-button small" disabled={saveSources.isPending} onClick={() => saveSources.mutate({ providerId: detail.data!.provider.id, ...Object.fromEntries(Object.entries(sourceDraft).map(([key, value]) => [key, value.trim() || null])) })}><Check size={14} /> Save source links</button>
            </section>
            <section className="drawer-section"><h3>Recent changes</h3>{detail.data.changes.length ? detail.data.changes.map((change) => <div className="evidence-row" key={change.id}><div className="evidence-label"><span>{change.signalCode.replaceAll("_", " ")}</span><b>+{change.points}</b></div><p><strong>Before:</strong> {change.beforeValue || "—"}</p><p><strong>After:</strong> {change.afterValue || "—"}</p>{change.evidenceUrl && <a href={change.evidenceUrl} target="_blank" rel="noreferrer">Open evidence <ExternalLink size={12} /></a>}</div>) : <p className="muted">No changes recorded yet.</p>}</section>
            <section className="drawer-section"><h3>Snapshot history</h3>{detail.data.snapshots.slice(0, 8).map((snapshot) => <div className="snapshot-row" key={snapshot.id}><div><strong>{snapshot.sourceKey}</strong><small>{formatDate(snapshot.retrievedAt)}</small></div><span>{snapshot.responseStatus ? `HTTP ${snapshot.responseStatus}` : "warning"}</span>{snapshot.sourceUrl && <a href={snapshot.sourceUrl} target="_blank" rel="noreferrer" aria-label={`Open ${snapshot.sourceKey} source`}><ExternalLink size={13} /></a>}</div>)}</section>
            {detail.data.warnings.length > 0 && <section className="drawer-section"><h3>Fetch warnings</h3>{detail.data.warnings.map((warning) => <div className="warning-row" key={warning.id}><AlertTriangle size={14} /><span>{warning.detail}</span></div>)}</section>}
          </>}
        </aside>
      </div>}
    </div>
  );
}
