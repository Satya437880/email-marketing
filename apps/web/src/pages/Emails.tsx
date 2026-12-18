import { emailDateRange, EmailFilterSidebar, EmailFiltersButton, emailFiltersToParam, NO_EMAIL_FILTERS, stepName, type EmailFilterState } from "./EmailFilters";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Eye, Mail, Pencil, RefreshCw, Search, Send, SlidersHorizontal, Trash2, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, type SequenceDetail } from "../api";
import { useWs } from "../App";
import { cx, Empty, fmtDate, fmtInZone, Modal, PagerBar, SafeHtml, Spinner, useDebounced, useToast } from "../ui";

interface EmailItem {
  id: string;
  kind: "scheduled" | "sent";
  status: "scheduled" | "paused" | "held" | "sent";
  at: string | null;
  timezone: string | null;
  contactId: string | null;
  email: string;
  name: string;
  sequenceId: string | null;
  sequenceName: string | null;
  step: number | null;
  steps: number | null;
  subject: string;
  snippet: string;
  canSendNow: boolean;
}
interface StepCount { step: number; scheduled: number; sent: number }
interface EmailList { items: EmailItem[]; total: number; scheduled: number; steps?: StepCount[] }

const stepLabel = stepName;

// How many emails are at each step, for whatever the filters and tabs currently show.
function StepCounts({ steps, tab }: { steps: StepCount[]; tab: "all" | "scheduled" | "sent" }) {
  if (!steps.length) return null;
  return (
    <div className="flex flex-wrap gap-2 mb-3" aria-label="Emails by step">
      {steps.map((s) => (
        <div key={s.step} className="rounded-lg border border-ink-200 bg-surface px-3.5 py-2 min-w-[8.5rem]">
          <div className="text-xs font-medium text-ink-500">{stepLabel(s.step)}</div>
          <div className="mt-0.5 flex items-baseline gap-3 text-sm">
            {tab !== "sent" && <span><b className="text-lg tabular-nums text-sky-700">{s.scheduled.toLocaleString()}</b> <span className="text-ink-500">scheduled</span></span>}
            {tab !== "scheduled" && <span><b className="text-lg tabular-nums text-emerald-700">{s.sent.toLocaleString()}</b> <span className="text-ink-500">sent</span></span>}
          </div>
        </div>
      ))}
    </div>
  );
}

// The email a scheduled contact will get, built the way it is sent: the step's wording filled in for that person, the
// mailbox signature and the opt-out line, and for a follow-up the earlier emails underneath.
function DraftPreview({ ws, email, onClose }: { ws: string; email: EmailItem; onClose: () => void }) {
  const [nonce, setNonce] = useState(0);
  const seq = useQuery({ queryKey: ["sequence", ws, email.sequenceId], queryFn: () => api<SequenceDetail>(`/v1/workspaces/${ws}/sequences/${email.sequenceId}`), enabled: !!email.sequenceId });
  const emailSteps = (seq.data?.steps ?? []).filter((x) => x.type === "email");
  const index = (email.step ?? 1) - 1;
  const step = emailSteps[index];
  const variant = step?.variants[0];
  const earlier = emailSteps.slice(0, index).map((x) => ({ subject: x.variants[0]?.subject ?? "", bodyHtml: x.variants[0]?.bodyHtml ?? "" }));
  // Same rule as the step editor: a follow-up with no saved choice replies in the thread when its subject is empty.
  const mode = index > 0 ? (step?.threadMode ?? (variant?.subject.trim() ? "new" : "reply")) : "new";
  const startSubject = [...earlier].reverse().find((x) => x.subject.trim())?.subject.trim() ?? "";
  const subject = mode === "reply" ? "" : mode === "reply_new_subject" && variant?.subject.trim() && !/^re:/i.test(variant.subject.trim()) ? `RE: ${variant.subject.trim()}` : (variant?.subject ?? "");
  const out = useQuery({
    queryKey: ["draft-preview", ws, email.id, email.contactId, nonce, !!step],
    enabled: !!step && !!email.contactId,
    queryFn: () => api<{ subject: string; replySubject?: string; html: string }>(`/v1/workspaces/${ws}/preview`, {
      body: { subject, bodyHtml: variant?.bodyHtml ?? "", replySubject: mode === "reply" ? startSubject : undefined, threaded: mode !== "new", earlier: mode !== "new" ? earlier : undefined, contactId: email.contactId, sequenceId: email.sequenceId, stepIndex: index, at: email.at },
    }),
  });
  const shownSubject = out.data ? (out.data.subject || `RE: ${out.data.replySubject ?? startSubject}`.trimEnd()) : "";
  return (
    <Modal open onClose={onClose} title="Email draft" subtitle={`${stepLabel(email.step ?? 1)} · ${email.sequenceName ?? ""}`} wide
      footer={<><button className="btn-secondary" onClick={() => setNonce((n) => n + 1)}><RefreshCw size={14} /> Refresh</button><button className="btn-primary" onClick={onClose}>Close</button></>}>
      {seq.isLoading || out.isLoading ? <div className="py-10 grid place-items-center"><Spinner /></div>
        : !step || out.isError || !out.data ? <p className="text-sm text-ink-600">This draft can't be shown right now. The sequence or its steps may have changed.</p> : (
          <div className="text-sm">
            <div><span className="font-semibold">To:</span> {email.name ? `${email.name} ` : ""}&lt;{email.email}&gt;</div>
            <div className="mt-1"><span className="font-semibold">Subject:</span> {shownSubject || <span className="text-ink-400">(no subject)</span>}</div>
            <div className="mt-4 rounded-xl border border-ink-200 p-4"><SafeHtml html={out.data.html} minHeight={140} /></div>
            <p className="mt-3 text-xs text-ink-500">Wording that varies, such as {"{Hi|Hello}"}, is picked when the email goes out, so Refresh can show a different option.</p>
          </div>
        )}
    </Modal>
  );
}

// An email that has already gone out, shown from the saved copy.
function SentPreview({ ws, email, onClose }: { ws: string; email: EmailItem; onClose: () => void }) {
  const out = useQuery({
    queryKey: ["sent-preview", ws, email.id],
    queryFn: () => api<{ subject: string; from: string; to: string; html: string }>(`/v1/workspaces/${ws}/emails/sent/${email.id}`),
  });
  return (
    <Modal open onClose={onClose} title="Sent email" subtitle={fmtDate(email.at, true)} wide
      footer={<button className="btn-primary" onClick={onClose}>Close</button>}>
      {out.isLoading ? <div className="py-10 grid place-items-center"><Spinner /></div>
        : out.isError || !out.data ? <p className="text-sm text-ink-600">This email can't be shown right now.</p> : (
          <div className="text-sm">
            <div><span className="font-semibold">From:</span> {out.data.from}</div>
            <div className="mt-1"><span className="font-semibold">To:</span> {out.data.to}</div>
            <div className="mt-1"><span className="font-semibold">Subject:</span> {out.data.subject || <span className="text-ink-400">(no subject)</span>}</div>
            <div className="mt-4 rounded-xl border border-ink-200 p-4"><SafeHtml html={out.data.html} minHeight={140} /></div>
          </div>
        )}
    </Modal>
  );
}

const STATUS_STYLE: Record<EmailItem["status"], string> = {
  scheduled: "bg-sky-50 text-sky-700",
  paused: "bg-amber-50 text-amber-700",
  held: "bg-ink-100 text-ink-600",
  sent: "bg-emerald-50 text-emerald-700",
};
const STATUS_LABEL: Record<EmailItem["status"], string> = { scheduled: "Scheduled", paused: "Paused", held: "On hold", sent: "Sent" };

function SendTime({ m }: { m: EmailItem }) {
  // Scheduled emails always show in their sequence's time zone, whatever zone this computer is set to.
  if (m.status === "held") return <div className="text-ink-500">No date</div>;
  return <div>{m.kind === "scheduled" && m.timezone ? fmtInZone(m.at, m.timezone) : fmtDate(m.at, true)}</div>;
}

export function EmailsPage() {
  const ws = useWs();
  const toast = useToast();
  const qc = useQueryClient();
  const [tab, setTab] = useState<"all" | "scheduled" | "sent">("all");
  const [typed, setTyped] = useState("");
  const search = useDebounced(typed);
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState<EmailItem | null>(null);
  const [viewing, setViewing] = useState<EmailItem | null>(null);
  const [filters, setFilters] = useState<EmailFilterState>(NO_EMAIL_FILTERS);
  const filterParam = emailFiltersToParam(filters);
  const range = emailDateRange(filters.date);

  // Nothing is listed until "Apply Filters" has been clicked (the narrow-screen Filters menu applies as you pick).
  const [applied, setApplied] = useState(false);
  // Typing in the search bar lists matching emails straight away, without needing Apply Filters.
  const showList = applied || !!search.trim();
  // The filter sidebar can be hidden to give the table the whole width (remembered in this browser).
  const [showFilters, setShowFilters] = useState(() => { try { return localStorage.getItem("emails-filters") !== "hidden"; } catch { return true; } });
  const flipFilters = () => setShowFilters((v) => { try { localStorage.setItem("emails-filters", v ? "hidden" : "shown"); } catch { /* not saved */ } return !v; });
  const [pageSize, setPageSize] = useState(() => { try { return [10, 25, 50, 100].includes(Number(localStorage.getItem("emails-page-size"))) ? Number(localStorage.getItem("emails-page-size")) : 50; } catch { return 50; } });
  const list = useQuery({
    enabled: showList,
    queryKey: ["emails", ws, tab, search, page, pageSize, filterParam, range.from, range.to],
    queryFn: () => api<EmailList>(`/v1/workspaces/${ws}/emails?status=${tab}&page=${page}&pageSize=${pageSize}${search.trim() ? `&q=${encodeURIComponent(search.trim())}` : ""}${filterParam ? `&filters=${encodeURIComponent(filterParam)}` : ""}${range.from ? `&from=${encodeURIComponent(range.from)}` : ""}${range.to ? `&to=${encodeURIComponent(range.to)}` : ""}`),
    refetchInterval: 30000,
    placeholderData: keepPreviousData,
  });

  const sendNow = useMutation({
    mutationFn: (id: string) => api(`/v1/workspaces/${ws}/emails/${id}/send-now`, { method: "POST", body: {} }),
    onSuccess: () => { toast("Moved to the front of the queue. It goes out on the next send run."); void qc.invalidateQueries({ queryKey: ["emails", ws] }); },
    onError: (e: Error) => toast(e.message, "error"),
  });

  const remove = useMutation({
    mutationFn: (m: EmailItem) => api(`/v1/workspaces/${ws}/emails/${m.kind}/${m.id}`, { method: "DELETE" }),
    onSuccess: () => { toast("Email deleted"); void qc.invalidateQueries({ queryKey: ["emails", ws] }); },
    onError: (e: Error) => toast(e.message, "error"),
  });
  const askDelete = (m: EmailItem) => {
    const msg = m.kind === "scheduled"
      ? `Delete this scheduled email to ${m.email}? It will not be sent, and this contact gets no more emails from the sequence.`
      : `Delete this sent email to ${m.email} from your history? The recipient keeps the copy they already received.`;
    if (confirm(msg)) remove.mutate(m);
  };

  // Rows ticked for a bulk action, kept as "kind:id" so a scheduled and a sent email never clash.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const keyOf = (m: EmailItem) => `${m.kind}:${m.id}`;
  const bulk = useMutation({
    mutationFn: (v: { action: "delete" | "send-now"; items: { kind: string; id: string }[] }) =>
      api<{ done: number; skipped: number }>(`/v1/workspaces/${ws}/emails/bulk`, { body: v }),
    onSuccess: (r, v) => {
      toast(`${v.action === "delete" ? "Deleted" : "Moved to the front of the queue:"} ${r.done}${r.skipped ? ` (${r.skipped} skipped)` : ""}`);
      setPicked(new Set());
      void qc.invalidateQueries({ queryKey: ["emails", ws] });
    },
    onError: (e: Error) => toast(e.message, "error"),
  });

  const pick = (t: typeof tab) => { setTab(t); setPage(1); setPicked(new Set()); };
  const items = list.data?.items ?? [];
  const allOnPage = items.length > 0 && items.every((m) => picked.has(keyOf(m)));
  const toggleAll = () => setPicked(allOnPage ? new Set() : new Set(items.map(keyOf)));
  const toggle = (m: EmailItem) => setPicked((p) => { const n = new Set(p); if (n.has(keyOf(m))) n.delete(keyOf(m)); else n.add(keyOf(m)); return n; });
  const chosen = items.filter((m) => picked.has(keyOf(m)));
  const reset = () => { setFilters(NO_EMAIL_FILTERS); setTab("all"); setPage(1); setPicked(new Set()); setApplied(false); };
  // What is currently being filtered, as chips with an x, so nobody has to open a menu to see or undo it.
  const DATE_LABEL = { today: "Today", week: "This week", custom: "Selected days" } as const;
  const active: { key: string; label: string; clear: () => void }[] = [
    ...(tab !== "all" ? [{ key: "status", label: tab === "sent" ? "Sent" : "Scheduled", clear: () => { setTab("all"); setPage(1); } }] : []),
    ...(filters.date.preset ? [{ key: "date", label: DATE_LABEL[filters.date.preset], clear: () => { setFilters({ ...filters, date: { ...filters.date, preset: "" } }); setPage(1); } }] : []),
    ...(["step", "sequence", "tag", "mailbox", "dnc", "response"] as const).filter((k) => filters[k].values.length).map((k) => ({
      key: k,
      label: `${{ step: "Step", sequence: "Sequence", tag: "Tag", mailbox: "Mailbox", dnc: "DNC", response: "Responses" }[k]}: ${filters[k].values.length} ${filters[k].mode === "exclude" ? "hidden" : "selected"}`,
      clear: () => { setFilters({ ...filters, [k]: { ...filters[k], values: [] } }); setPage(1); },
    })),
  ];
  const chosenItems = chosen.map((m) => ({ kind: m.kind, id: m.id }));
  const sendable = chosen.filter((m) => m.kind === "scheduled" && m.canSendNow);

  return (
    <div className="h-full flex flex-col">
      <div className="shrink-0 px-4 md:px-8 pt-6">
  <div className="flex flex-wrap items-center gap-2.5 mb-4 rounded-xl border border-ink-200 bg-surface p-2 shadow-sm">
    <div className="relative flex-1 min-w-[200px] max-w-md">
      <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
      <input className="input pl-9 !h-10 !border-transparent !bg-ink-50 focus:!bg-surface" placeholder="Search emails" aria-label="Search emails" value={typed} onChange={(e) => { setTyped(e.target.value); setPage(1); }} />
    </div>
    <button className="hidden lg:inline-flex btn-ghost !h-10 !px-3.5" onClick={flipFilters} aria-pressed={showFilters} title={showFilters ? "Hide the filter list to give the table more room" : "Show the filter list"}><SlidersHorizontal size={15} /> {showFilters ? "Hide filters" : "Show filters"}{!showFilters && active.length > 0 && <span className="chip bg-brand-600 text-white">{active.length}</span>}</button>
    <span className="lg:hidden"><EmailFiltersButton ws={ws} value={filters} status={tab} onStatus={(t) => { setTab(t); setPage(1); setPicked(new Set()); setApplied(true); }} onChange={(f) => { setFilters(f); setPage(1); setPicked(new Set()); setApplied(true); }} /></span>
    <span className="ml-auto pr-2 text-sm text-ink-500 tabular-nums" aria-live="polite">{showList && list.data ? `${list.data.total.toLocaleString()} email${list.data.total === 1 ? "" : "s"}` : ""}{list.isFetching && !list.isLoading ? " · updating…" : ""}</span>
    <Link to={`/${ws}/emails/compose`} className="btn-primary !h-10 !px-4 shadow-sm"><Pencil size={16} /> Compose</Link>
  </div>
      </div>

      <div className="flex flex-1 min-h-0">
      {showFilters && <EmailFilterSidebar ws={ws} scheduledCount={list.data?.scheduled} steps={list.data?.steps} value={filters} status={tab} applied={applied} onClear={reset} onApply={(f, st) => { setFilters(f); setTab(st); setPage(1); setPicked(new Set()); setApplied(true); }} />}
      <div className="flex-1 min-w-0 overflow-y-auto px-4 md:px-8 pt-0 pb-4">
        {active.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 mb-3">
            {active.map((a) => (
              <span key={a.key} className="inline-flex items-center gap-1 rounded-full border border-brand-200 bg-brand-50 text-brand-800 text-sm pl-3 pr-1.5 h-7">
                {a.label}
                <button className="grid place-items-center w-5 h-5 rounded-full hover:bg-brand-100" aria-label={`Remove filter ${a.label}`} onClick={a.clear}><X size={13} /></button>
              </span>
            ))}
            <button className="text-sm font-medium text-brand-700 hover:underline" onClick={reset}>Clear all</button>
          </div>
        )}

        {chosen.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 mb-3 rounded-lg border border-brand-200 bg-brand-50 px-4 py-2.5">
            <span className="text-sm font-medium">{chosen.length} selected</span>
            {sendable.length > 0 && (
              <button className="btn-secondary btn-sm" disabled={bulk.isPending}
                onClick={() => { if (confirm(`Send ${sendable.length} email${sendable.length === 1 ? "" : "s"} now?`)) bulk.mutate({ action: "send-now", items: sendable.map((m) => ({ kind: m.kind, id: m.id })) }); }}>
                <Send size={14} /> Send now ({sendable.length})
              </button>
            )}
            <button className="btn-secondary btn-sm text-red-600 hover:bg-red-50 hover:border-red-200" disabled={bulk.isPending}
              onClick={() => { if (confirm(`Delete ${chosen.length} email${chosen.length === 1 ? "" : "s"}? Scheduled ones will not be sent (and those contacts get no more emails from their sequence). Sent ones are only removed from your history.`)) bulk.mutate({ action: "delete", items: chosenItems }); }}>
              <Trash2 size={14} /> Delete ({chosen.length})
            </button>
            <button className="btn-ghost btn-sm ml-auto" onClick={() => setPicked(new Set())}>Clear selection</button>
          </div>
        )}

        {showList && !!list.data?.steps?.length && <StepCounts steps={list.data.steps} tab={tab} />}

        <div className={cx("card overflow-x-auto transition-opacity", list.isFetching && !list.isLoading && "opacity-70", !showList && "hidden")} aria-busy={list.isFetching}>
          {!showList ? (
            null
          ) : list.isLoading ? <div className="py-16 grid place-items-center"><Spinner /></div> : !items.length ? (
            active.length || search.trim()
              ? <Empty icon={<Search size={20} />} title="No emails match" text="Nothing fits the filters and search you have on. Try removing one, or clear them all." action={<button className="btn-secondary" onClick={() => { reset(); setTyped(""); }}>Clear filters and search</button>} />
              : <Empty icon={<Mail size={20} />} title={tab === "scheduled" ? "Nothing scheduled" : tab === "sent" ? "No emails sent yet" : "No emails yet"}
                text="Emails appear here once a sequence has contacts. Scheduled ones show when they will go out, and you can send them early." />
          ) : (
            <table className="w-full table-fixed min-w-[720px]">
              <thead>
                <tr><th scope="col" className="th w-12"><input type="checkbox" aria-label="Select all emails on this page" ref={(el) => { if (el) el.indeterminate = !allOnPage && items.some((m) => picked.has(keyOf(m))); }} checked={allOnPage} onChange={toggleAll} /></th><th className="th">Recipient</th><th className="th w-28">Status</th><th className="th w-44">Date</th><th className="th">Sequence</th><th className="th">Message</th><th className="th w-56 text-right">Actions</th></tr>
              </thead>
              <tbody>
                {items.map((m) => (
                  <tr key={`${m.kind}-${m.id}`} className={cx("hover:bg-ink-50/60", picked.has(keyOf(m)) && "bg-brand-50/60")}>
                    <td className="td w-12"><input type="checkbox" aria-label={`Select email to ${m.email}`} checked={picked.has(keyOf(m))} onChange={() => toggle(m)} /></td>
                    <td className="td">
                      <div className="font-medium text-ink-900 truncate" title={m.name || m.email}>{m.name || m.email}</div>
                      {m.name && <div className="text-xs text-ink-500 truncate" title={m.email}>{m.email}</div>}
                    </td>
                    <td className="td"><span className={cx("chip", STATUS_STYLE[m.status])}>{STATUS_LABEL[m.status]}</span></td>
                    <td className="td whitespace-nowrap">
                      <SendTime m={m} />
                      <div className="text-xs text-ink-500">{m.status === "held" ? "Fresh contacts per day is 0" : m.kind === "scheduled" ? "Goes out" : "Sent"}</div>
                    </td>
                    <td className="td">
                      {m.sequenceId ? <Link className="block truncate underline decoration-ink-300 hover:decoration-ink-700" title={m.sequenceName ?? undefined} to={`/${ws}/sequences/${m.sequenceId}`}>{m.step && m.steps ? `Step ${m.step} of ${m.steps}` : "Sequence"} · {m.sequenceName}</Link> : <span className="text-ink-400">Manual</span>}
                    </td>
                    <td className="td">
                      <div className="font-medium text-ink-900 truncate" title={m.subject || undefined}>{m.subject || "(no subject)"}</div>
                      <div className="text-xs text-ink-500 truncate" title={m.snippet}>{m.snippet}</div>
                    </td>
                    <td className="td text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                      {m.kind === "scheduled" && m.sequenceId && m.contactId && (
                        <button className="btn-secondary btn-sm" title="See the email as it will be sent" onClick={() => setDraft(m)}><Eye size={14} /> Preview</button>
                      )}
                      {m.kind === "sent" && (
                        <button className="btn-secondary btn-sm" title="See the email that was sent" onClick={() => setViewing(m)}><Eye size={14} /> Preview</button>
                      )}
                      {m.kind === "scheduled" && (
                        <button className="btn-secondary btn-sm" disabled={!m.canSendNow || sendNow.isPending} title={m.canSendNow ? "Send this email as soon as possible" : "Resume the sequence to send"}
                          onClick={() => { if (confirm(`Send this email to ${m.email} now?`)) sendNow.mutate(m.id); }}>
                          <Send size={14} /> Send now
                        </button>
                      )}
                      <button className="btn-secondary btn-sm px-2 text-red-600 hover:bg-red-50 hover:border-red-200" aria-label={`Delete email to ${m.email}`} title="Delete this email" disabled={remove.isPending} onClick={() => askDelete(m)}>
                        <Trash2 size={14} />
                      </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!!list.data?.total && <PagerBar page={page} pageSize={pageSize} total={list.data.total} onPage={setPage} sizes={[10, 25, 50, 100]} onPageSize={(n) => { setPageSize(n); setPage(1); try { localStorage.setItem("emails-page-size", String(n)); } catch { /* not saved */ } }} />}
        </div>
      </div>
      </div>
      {viewing && <SentPreview ws={ws} email={viewing} onClose={() => setViewing(null)} />}
      {draft && <DraftPreview ws={ws} email={draft} onClose={() => setDraft(null)} />}
    </div>
  );
}
