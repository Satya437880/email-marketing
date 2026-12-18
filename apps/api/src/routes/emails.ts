import { MANUAL_SEND_MAX, sendManualEmails, timeGreeting } from "@outreach/core";
import { db } from "@outreach/db";
import { localDayKey, nextDayWindowStart, type SendSchedule } from "@outreach/engine";
import { render } from "@outreach/mail";
import { sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { wsId } from "../auth";
import { body, HttpError, idParams, notFound, params, query } from "../http";

interface StepCount { step: number; scheduled: number; sent: number }

interface EmailRow {
  id: string;
  kind: "scheduled" | "sent";
  status: "scheduled" | "paused" | "held" | "sent";
  at: string | null;
  // Time zone of the sequence schedule, so the web can show the send time in it.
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

type DueRow = {
  id: string; state: string; next_run_at: Date; seq_status: string; contact_id: string; email: string; first_name: string; last_name: string;
  company_name: string; title: string; seq_id: string; seq_name: string; step_no: number; step_total: number; subject: string | null; body_html: string | null; tz: string | null;
  cur: number; lim: number | null; sched: { timezone?: string } | null;
};

type SentRow = {
  id: string; sent_at: Date; contact_id: string | null; to_address: string; first_name: string | null; last_name: string | null; seq_id: string | null; seq_name: string | null;
  step_no: number | null; step_total: number | null; subject: string; body_text: string;
};

const listQuery = z.object({
  status: z.enum(["all", "scheduled", "sent"]).default("all"),
  q: z.string().trim().max(200).optional(),
  filters: z.string().max(20000).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

const CAP = 500;
const DUE_CAP = 5000;

// The Filters panel on the Emails page: each filter is "include" (only these) or "exclude" (not these).
const filterList = z.object({ mode: z.enum(["include", "exclude"]), values: z.array(z.string().max(100)).max(300) });
const panelFilters = z.object({ sequence: filterList.optional(), tag: filterList.optional(), mailbox: filterList.optional(), dnc: filterList.optional(), response: filterList.optional(), step: filterList.optional() });

// Column names of the table being filtered (fixed strings from this file, never user input).
interface EmailRefs { contact: string; sequence: string; mailbox: string; email: string; state: string; stepNo: string }

// withStep is off for the per-step counts, so every step stays in the count boxes while one is picked in the list.
function emailFilterSql(raw: string | undefined, workspaceId: string, r: EmailRefs, withStep = true): SQL {
  if (!raw) return sql``;
  let f: z.infer<typeof panelFilters>;
  try { f = panelFilters.parse(JSON.parse(raw)); } catch { throw new HttpError(400, "bad_filters", "The filters could not be read"); }
  const uuids = (v: string[]) => v.filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  const inList = (v: string[]) => sql.join(uuids(v).map((i) => sql`${i}::uuid`), sql`, `);
  const apply = (l: z.infer<typeof filterList> | undefined, make: (values: string[]) => SQL | null): SQL => {
    if (!l?.values.length) return sql``;
    const cond = make(l.values);
    if (!cond) return sql`and false`;
    return l.mode === "exclude" ? sql`and not (${cond})` : sql`and (${cond})`;
  };
  const contact = sql.raw(r.contact), sequence = sql.raw(r.sequence), mailbox = sql.raw(r.mailbox), email = sql.raw(r.email), state = sql.raw(r.state), stepNo = sql.raw(r.stepNo);
  const replied = sql`(${state} = 'replied' or exists (select 1 from events e where e.type = 'replied' and e.contact_id = ${contact} and e.sequence_id = ${sequence}))`;
  const onDnc = sql`exists (select 1 from dnc_entries d where d.workspace_id = ${workspaceId} and ((d.type = 'email' and d.value = lower(${email})) or (d.type = 'domain' and d.value = split_part(lower(${email}), '@', 2))))`;
  const responseCond: Record<string, SQL> = {
    replied, no_reply: sql`not ${replied}`, bounced: sql`${state} = 'bounced'`, unsubscribed: sql`${state} = 'opted_out'`, ooo: sql`${state} = 'ooo'`,
  };
  const any = (parts: SQL[]) => (parts.length ? sql`(${sql.join(parts, sql` or `)})` : null);
  return sql`
    ${apply(f.sequence, (v) => (uuids(v).length ? sql`${sequence} in (${inList(v)})` : null))}
    ${apply(f.tag, (v) => (uuids(v).length ? sql`exists (select 1 from contact_tags ct where ct.contact_id = ${contact} and ct.tag_id in (${inList(v)}))` : null))}
    ${apply(f.mailbox, (v) => (uuids(v).length ? sql`${mailbox} in (${inList(v)})` : null))}
    ${apply(f.dnc, (v) => any(v.flatMap((x) => (x === "on" ? [onDnc] : x === "off" ? [sql`not ${onDnc}`] : []))))}
    ${apply(f.response, (v) => any(v.flatMap((x) => (responseCond[x] ? [responseCond[x]!] : []))))}
    ${withStep ? apply(f.step, (v) => { const n = v.filter((x) => /^\d{1,3}$/.test(x)).map(Number); return n.length ? sql`${stepNo} in (${sql.join(n.map((i) => sql`${i}`), sql`, `)})` : null; }) : sql``}`;
}

export async function emailRoutes(app: FastifyInstance) {
  // Every email in the workspace: the ones waiting to go out (scheduled by sequences) and the ones already sent.
  app.get("/v1/workspaces/:ws/emails", async (req) => {
    const q = query(req, listQuery);
    const workspaceId = wsId(req);
    const like = q.q ? `%${q.q}%` : null;
    const rows: EmailRow[] = [];

    // The same conditions drive the list and the per-step counts, so the two always agree.
    const dueWhere = (withStep: boolean) => sql`sc.workspace_id = ${workspaceId} and sc.state in ('queued', 'active', 'ooo') and sc.next_run_at is not null and sc.next_step is not null
          ${like ? sql`and (c.email ilike ${like} or (c.first_name || ' ' || c.last_name) ilike ${like} or s.name ilike ${like})` : sql``}
          ${emailFilterSql(q.filters, workspaceId, { contact: "sc.contact_id", sequence: "sc.sequence_id", mailbox: "sc.assigned_mailbox_id", email: "c.email", state: "sc.state", stepNo: "(select count(*)::int from sequence_steps x where x.sequence_id = sc.sequence_id and x.type = 'email' and x.position <= sc.next_step)" }, withStep)}`;
    const sentWhere = (withStep: boolean) => sql`m.workspace_id = ${workspaceId} and m.direction = 'out'
          ${like ? sql`and (m.to_address ilike ${like} or m.subject ilike ${like} or s.name ilike ${like} or (coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')) ilike ${like})` : sql``}
          ${q.from ? sql`and m.sent_at >= ${q.from.toISOString()}` : sql``} ${q.to ? sql`and m.sent_at <= ${q.to.toISOString()}` : sql``}
          ${emailFilterSql(q.filters, workspaceId, { contact: "m.contact_id", sequence: "m.sequence_id", mailbox: "m.mailbox_id", email: "m.to_address", state: "(select sc2.state from sequence_contacts sc2 where sc2.contact_id = m.contact_id and sc2.sequence_id = m.sequence_id limit 1)", stepNo: "(case when st.id is null then null else (select count(*)::int from sequence_steps x where x.sequence_id = st.sequence_id and x.type = 'email' and x.position <= st.position) end)" }, withStep)}`;

    // The sent list and its step counts don't depend on the waiting list, so they run at the same time (each query is a round trip to the database).
    const sentP = q.status === "scheduled" ? null : (db.execute<SentRow>(sql`
        select m.id, m.sent_at, m.contact_id, m.to_address, c.first_name, c.last_name, s.id as seq_id, s.name as seq_name,
               case when st.id is null then null else (select count(*)::int from sequence_steps x where x.sequence_id = st.sequence_id and x.type = 'email' and x.position <= st.position) end as step_no,
               case when st.id is null then null else (select count(*)::int from sequence_steps x where x.sequence_id = st.sequence_id and x.type = 'email') end as step_total,
               m.subject, left(m.body_text, 160) as body_text
        from messages m
        left join contacts c on c.id = m.contact_id
        left join sequences s on s.id = m.sequence_id
        left join sequence_steps st on st.id = m.step_id
        where ${sentWhere(true)}
        order by m.sent_at desc
        limit ${CAP}
      `) as unknown as Promise<SentRow[]>);
    const stepsP = q.status === "scheduled" ? null : (db.execute<{ step_no: number | null; n: number }>(sql`
        select case when st.id is null then null else (select count(*)::int from sequence_steps x where x.sequence_id = st.sequence_id and x.type = 'email' and x.position <= st.position) end as step_no, count(*)::int as n
        from messages m left join contacts c on c.id = m.contact_id left join sequences s on s.id = m.sequence_id left join sequence_steps st on st.id = m.step_id
        where ${sentWhere(false)} group by 1`) as unknown as Promise<{ step_no: number | null; n: number }[]>);
    sentP?.catch(() => {}); stepsP?.catch(() => {});

    // Fresh contacts are held back by "Fresh contacts per day", so only part of them go out today. Each waiting one is placed on the day it
    // will really go out (today's remaining share first, then the next sending days at the daily number; with a limit of 0 they are on
    // hold, with no date). That way Today, the date filter and the counts show what is sent, not everyone waiting.
    type DueShown = DueRow & { when: Date | null; held: boolean };
    let dueAll: DueShown[] = [];
    if (q.status !== "sent") {
      const due = await db.execute<DueRow>(sql`
        select sc.id, sc.state, sc.next_run_at, s.status as seq_status, c.id as contact_id, c.email, c.first_name, c.last_name, c.company_name, c.title,
               s.id as seq_id, s.name as seq_name,
               (select count(*)::int from sequence_steps x where x.sequence_id = sc.sequence_id and x.type = 'email' and x.position <= sc.next_step) as step_no,
               (select count(*)::int from sequence_steps x where x.sequence_id = sc.sequence_id and x.type = 'email') as step_total,
               v.subject, v.body_html, s.settings->'schedule'->>'timezone' as tz,
               sc.current_step as cur, (s.settings->>'newPerDay')::int as lim, s.settings->'schedule' as sched
        from sequence_contacts sc
        join contacts c on c.id = sc.contact_id
        join sequences s on s.id = sc.sequence_id
        left join sequence_steps st on st.sequence_id = sc.sequence_id and st.position = sc.next_step
        left join lateral (select subject, body_html from step_variants v where v.step_id = st.id order by label limit 1) v on true
        where ${dueWhere(false)}
        order by sc.next_run_at asc, sc.id asc
        limit ${DUE_CAP}
      `) as unknown as DueRow[];
      const shown: DueShown[] = due.map((r) => ({ ...r, when: new Date(r.next_run_at), held: false }));
      const fresh = new Map<string, DueShown[]>();
      for (const r of shown) if (r.cur < 0 && r.lim != null) fresh.set(r.seq_id, [...(fresh.get(r.seq_id) ?? []), r]);
      const now = new Date();
      for (const [sid, list] of fresh) {
        const lim = list[0]!.lim!;
        if (lim === 0) { for (const r of list) { r.held = true; r.when = null; } continue; }
        const sched = list[0]!.sched as unknown as SendSchedule;
        const tz = sched.timezone ?? "UTC";
        list.sort((x, y) => x.when!.getTime() - y.when!.getTime() || (x.id < y.id ? -1 : 1));
        const first = list[0]!.when!;
        // How many fresh contacts the first day can still take: today's share minus those already sent, a full day otherwise.
        let cap0 = lim;
        if (localDayKey(first, tz) === localDayKey(now, tz)) {
          const [sent] = await db.execute<{ n: number }>(sql`
            select (
              select count(*) from (select contact_id, min(occurred_at) as first_at from events where sequence_id = ${sid} and type = 'sent' group by contact_id) f
              where to_char(f.first_at at time zone ${tz}, 'YYYY-MM-DD') = ${localDayKey(now, tz)}
            )::int + (select count(*) from sequence_contacts where sequence_id = ${sid} and state = 'sending' and current_step < 0)::int as n`) as unknown as { n: number }[];
          cap0 = Math.max(0, lim - (sent?.n ?? 0));
        }
        const days: Date[] = [];
        const dayStart = (k: number) => { while (days.length < k) days.push(nextDayWindowStart(days[days.length - 1] ?? first, sched)); return days[k - 1]!; };
        list.forEach((r, i) => {
          if (i < cap0) return;
          const d = dayStart(Math.floor((i - cap0) / lim) + 1);
          if (r.when!.getTime() < d.getTime()) r.when = d;
        });
      }
      const inRange = (d: Date | null) => (!q.from && !q.to) || (d !== null && (!q.from || d >= q.from) && (!q.to || d <= q.to));
      dueAll = shown.filter((r) => inRange(r.when));
      let stepSel: { mode?: string; values?: string[] } | undefined;
      try { stepSel = q.filters ? (JSON.parse(q.filters) as { step?: { mode?: string; values?: string[] } }).step : undefined; } catch { /* bad filters are reported by the filter parser */ }
      const wantStep = (n: number) => {
        if (!stepSel?.values?.length) return true;
        const hit = stepSel.values.map(Number).includes(n);
        return stepSel.mode === "exclude" ? !hit : hit;
      };
      for (const r of dueAll.filter((x) => wantStep(x.step_no))) {
        const at = r.when ?? new Date(r.next_run_at);
        const vars = { first_name: r.first_name, last_name: r.last_name, company: r.company_name, company_name: r.company_name, title: r.title, email: r.email, time_greeting: timeGreeting(at, r.tz ?? "UTC") };
        const rotate = { key: r.contact_id, index: Math.max(0, r.step_no - 1) };
        const subject = r.subject ? render(r.subject, vars, { seed: r.id, rotate }) : "";
        const plain = (r.body_html ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
        const paused = r.seq_status !== "active" || r.state === "ooo";
        rows.push({
          id: r.id, kind: "scheduled", status: r.held ? "held" : paused ? "paused" : "scheduled", at: r.when ? r.when.toISOString() : null, timezone: r.tz, contactId: r.contact_id,
          email: r.email, name: `${r.first_name} ${r.last_name}`.trim(), sequenceId: r.seq_id, sequenceName: r.seq_name, step: r.step_no, steps: r.step_total,
          subject: subject || "Replies in the same thread", snippet: render(plain, vars, { seed: r.id, rotate }).slice(0, 160), canSendNow: !paused && !r.held,
        });
      }
    }

    if (q.status !== "scheduled") {
      const sent = await sentP!;
      for (const r of sent) {
        rows.push({
          id: r.id, kind: "sent", status: "sent", at: new Date(r.sent_at).toISOString(), timezone: null, contactId: r.contact_id, email: r.to_address,
          name: `${r.first_name ?? ""} ${r.last_name ?? ""}`.trim(), sequenceId: r.seq_id, sequenceName: r.seq_name, step: r.step_no, steps: r.step_total,
          subject: r.subject, snippet: r.body_text.replace(/\s+/g, " ").trim(), canSendNow: false,
        });
      }
    }

    // Upcoming first (soonest at the top), then what was sent, newest first.
    const upcoming = rows.filter((r) => r.kind === "scheduled").sort((a, b) => (a.at ?? "9").localeCompare(b.at ?? "9"));
    const done = rows.filter((r) => r.kind === "sent").sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
    const all = [...upcoming, ...done];
    const start = (q.page - 1) * q.pageSize;

    // How many emails are at each step (1 = fresh, 2 = follow-up 1, and so on), counted over everything that matches,
    // not just the page shown. Waiting emails count by the step they will send; sent ones by the step they were.
    const counts = new Map<number, StepCount>();
    const bump = (step: number | null, key: "scheduled" | "sent", n: number) => {
      if (!step) return;
      const row = counts.get(step) ?? { step, scheduled: 0, sent: 0 };
      row[key] += n;
      counts.set(step, row);
    };
    for (const r of dueAll) bump(r.step_no, "scheduled", 1);
    if (q.status !== "scheduled") {
      const rowsByStep = await stepsP!;
      for (const r of rowsByStep) bump(r.step_no, "sent", r.n);
    }
    const steps = [...counts.values()].sort((a, b) => a.step - b.step);
    return { items: all.slice(start, start + q.pageSize), total: all.length, scheduled: upcoming.length, steps };
  });

  // A sent email as it went out, for viewing. The open pixel and all link targets are removed, so looking at it
  // can't count as an open or a click, or unsubscribe the recipient.
  app.get("/v1/workspaces/:ws/emails/sent/:id", async (req) => {
    const p = params(req, idParams);
    const rows = await db.execute<{ subject: string; from_name: string; from_address: string; to_address: string; body_html: string }>(sql`
      select subject, from_name, from_address, to_address, body_html from messages
      where id = ${p.id} and workspace_id = ${wsId(req)} and direction = 'out'`) as unknown as { subject: string; from_name: string; from_address: string; to_address: string; body_html: string }[];
    const m = rows[0];
    if (!m) notFound("Email");
    const html = m.body_html
      .replace(/<img[^>]*(display:\s*none|\/t\/o\/)[^>]*>/gi, "")
      .replace(/\shref\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
    return { subject: m.subject, from: m.from_name ? `${m.from_name} <${m.from_address}>` : m.from_address, to: m.to_address, html };
  });

  // Manual send: moves a scheduled email to the front of the queue. It still goes out through the normal sender, so
  // the sending window, mailbox daily limits and gaps between emails are respected.
  app.post("/v1/workspaces/:ws/emails/:id/send-now", async (req) => {
    const p = params(req, idParams);
    const workspaceId = wsId(req);
    const [row] = await db.execute<{ id: string; seq_status: string }>(sql`
      select sc.id, s.status as seq_status from sequence_contacts sc join sequences s on s.id = sc.sequence_id
      where sc.id = ${p.id} and sc.workspace_id = ${workspaceId} and sc.state in ('queued', 'active') and sc.next_step is not null
    `) as unknown as { id: string; seq_status: string }[];
    if (!row) notFound("Scheduled email");
    if (row.seq_status !== "active") throw new HttpError(409, "sequence_not_active", "Resume the sequence first, then send this email.");
    await db.execute(sql`update sequence_contacts set next_run_at = now(), due_at = now() where id = ${row.id}`);
    return { ok: true };
  });

  // Several emails at once: delete them, or move the scheduled ones to the front of the queue.
  app.post("/v1/workspaces/:ws/emails/bulk", async (req) => {
    const b = body(req, z.object({
      action: z.enum(["delete", "send-now"]),
      items: z.array(z.object({ kind: z.enum(["scheduled", "sent"]), id: z.string().uuid() })).min(1).max(500),
    }));
    const workspaceId = wsId(req);
    const scheduled = b.items.filter((i) => i.kind === "scheduled").map((i) => i.id);
    const sent = b.items.filter((i) => i.kind === "sent").map((i) => i.id);
    let done = 0;
    if (b.action === "delete") {
      if (scheduled.length) {
        const r = await db.execute(sql`
          update sequence_contacts set state = 'finished', next_step = null, next_run_at = null, due_at = null, last_error = 'cancelled'
          where workspace_id = ${workspaceId} and id in ${scheduled} and state in ('queued', 'active', 'ooo') returning id
        `) as unknown as { id: string }[];
        done += r.length;
      }
      if (sent.length) {
        const r = await db.execute(sql`delete from messages where workspace_id = ${workspaceId} and direction = 'out' and id in ${sent} returning id`) as unknown as { id: string }[];
        done += r.length;
      }
    } else if (scheduled.length) {
      const r = await db.execute(sql`
        update sequence_contacts sc set next_run_at = now(), due_at = now()
        from sequences s
        where s.id = sc.sequence_id and s.status = 'active' and sc.workspace_id = ${workspaceId} and sc.id in ${scheduled}
          and sc.state in ('queued', 'active') and sc.next_step is not null returning sc.id
      `) as unknown as { id: string }[];
      done += r.length;
    }
    return { ok: true, done, skipped: b.items.length - done };
  });

  // Delete a scheduled email: it is cancelled and that contact gets nothing more from the sequence.
  app.delete("/v1/workspaces/:ws/emails/scheduled/:id", async (req) => {
    const p = params(req, idParams);
    const workspaceId = wsId(req);
    const gone = await db.execute(sql`
      update sequence_contacts set state = 'finished', next_step = null, next_run_at = null, due_at = null, last_error = 'cancelled'
      where id = ${p.id} and workspace_id = ${workspaceId} and state in ('queued', 'active', 'ooo') returning id
    `) as unknown as { id: string }[];
    if (!gone.length) notFound("Scheduled email");
    return { ok: true };
  });

  // Delete a sent email from the history. The copy the recipient already received is not affected.
  app.delete("/v1/workspaces/:ws/emails/sent/:id", async (req) => {
    const p = params(req, idParams);
    const workspaceId = wsId(req);
    const gone = await db.execute(sql`delete from messages where id = ${p.id} and workspace_id = ${workspaceId} and direction = 'out' returning id`) as unknown as { id: string }[];
    if (!gone.length) notFound("Email");
    return { ok: true };
  });

  // Compose and send by hand, no sequence needed. Recipients are contacts picked in the Compose screen.
  app.post("/v1/workspaces/:ws/emails/send", async (req) => {
    const b = body(req, z.object({
      mailboxId: z.string().uuid(),
      contactIds: z.array(z.string().uuid()).min(1, "Pick at least one recipient").max(MANUAL_SEND_MAX, `Send to ${MANUAL_SEND_MAX} contacts or fewer at a time`),
      subject: z.string().trim().min(1, "Add a subject").max(500),
      bodyHtml: z.string().min(1, "Write your email").max(8_000_000),
      attachments: z.array(z.object({
        name: z.string().min(1).max(200), type: z.string().max(150).default("application/octet-stream"),
        size: z.number().int().min(0).max(10 * 1024 * 1024), data: z.string().max(Math.ceil(10 * 1024 * 1024 * 1.4)),
      })).max(5).default([]),
    }));
    if (!b.bodyHtml.replace(/<[^>]+>/g, "").trim() && !/<img\s/i.test(b.bodyHtml)) throw new HttpError(400, "empty_body", "Write your email");
    try {
      const results = await sendManualEmails({ workspaceId: wsId(req), ...b }, { trackingBaseUrl: process.env.TRACKING_BASE_URL ?? "http://localhost:4000" });
      return { results, sent: results.filter((r) => r.status === "sent").length };
    } catch (e) {
      throw new HttpError(400, "send_failed", (e as Error).message);
    }
  });
}
