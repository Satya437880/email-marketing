import { addContactsToSequence, scanPastReplies } from "@outreach/core";
import { contacts, contactTags, db, referrals, tags } from "@outreach/db";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { wsId } from "../auth";
import { body } from "../http";
import { upsertContacts } from "./contacts";

const TAG = "from-auto-reply";

export async function referralRoutes(app: FastifyInstance) {
  // People waiting for a decision, newest first, with the contact whose automatic reply named them.
  app.get("/v1/workspaces/:ws/referrals", async (req) => {
    return db.select({
      id: referrals.id, email: referrals.email, firstName: referrals.firstName, lastName: referrals.lastName, phone: referrals.phone,
      reason: referrals.reason, snippet: referrals.snippet, createdAt: referrals.createdAt,
      sourceEmail: contacts.email, sourceFirstName: contacts.firstName, sourceLastName: contacts.lastName, companyName: contacts.companyName,
    }).from(referrals).leftJoin(contacts, eq(contacts.id, referrals.sourceContactId))
      .where(and(eq(referrals.workspaceId, wsId(req)), eq(referrals.status, "pending")))
      .orderBy(desc(referrals.createdAt)).limit(500);
  });

  app.post("/v1/workspaces/:ws/referrals/scan", async (req) => scanPastReplies(wsId(req)));

  // Saves the chosen people as contacts and, if a sequence is picked, adds them to it.
  app.post("/v1/workspaces/:ws/referrals/approve", async (req) => {
    const b = body(req, z.object({ ids: z.array(z.string().uuid()).min(1).max(500), sequenceId: z.string().uuid().optional() }));
    const workspaceId = wsId(req);
    const rows = await db.select({ r: referrals, source: contacts }).from(referrals)
      .leftJoin(contacts, eq(contacts.id, referrals.sourceContactId))
      .where(and(eq(referrals.workspaceId, workspaceId), eq(referrals.status, "pending"), inArray(referrals.id, b.ids)));
    if (!rows.length) return { added: 0, enrolled: 0 };
    const { ids } = await upsertContacts(workspaceId, rows.map(({ r, source }) => {
      // {{referred_by}} can be used in the sequence's wording.
      const referredBy = source ? `${source.firstName} ${source.lastName}`.trim() || source.email : "";
      const variables = { ...(referredBy ? { referred_by: referredBy } : {}), ...(r.phone ? { phone: r.phone } : {}) };
      return { email: r.email, first_name: r.firstName, last_name: r.lastName, company_name: source?.companyName ?? "", variables };
    }));
    await db.insert(tags).values({ workspaceId, name: TAG }).onConflictDoNothing();
    const tag = await db.query.tags.findFirst({ where: and(eq(tags.workspaceId, workspaceId), eq(tags.name, TAG)) });
    if (tag && ids.length) await db.insert(contactTags).values(ids.map((contactId) => ({ contactId, tagId: tag.id }))).onConflictDoNothing();
    const enrolled = b.sequenceId ? await addContactsToSequence(workspaceId, b.sequenceId, ids) : 0;
    await db.update(referrals).set({ status: "added" }).where(inArray(referrals.id, rows.map((x) => x.r.id)));
    return { added: ids.length, enrolled };
  });

  app.post("/v1/workspaces/:ws/referrals/skip", async (req) => {
    const b = body(req, z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }));
    await db.update(referrals).set({ status: "skipped" }).where(and(eq(referrals.workspaceId, wsId(req)), inArray(referrals.id, b.ids)));
    return { ok: true };
  });
}
