import { contacts, db, sequenceContacts } from "@outreach/db";
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { maybeCompleteSequence } from "./send";
import { addDnc, emailDomain } from "./workspace";

// Mailbox providers many unrelated people share. Blocking "gmail.com" would block everyone on Gmail, so these are never blocked as a whole.
export const FREE_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.ca", "yahoo.co.uk", "ymail.com", "outlook.com", "hotmail.com", "hotmail.ca", "live.com", "live.ca", "msn.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "mail.com", "zoho.com", "yandex.com", "rogers.com", "bell.net",
  "sympatico.ca", "videotron.ca", "shaw.ca", "telus.net", "cogeco.ca", "eastlink.ca", "sasktel.net", "qq.com", "163.com",
]);

// A new do-not-contact entry (one address or a whole domain) takes effect straight away: everyone it covers is stopped in every sequence,
// so they leave the Emails page too, instead of waiting for the planner to notice when their turn comes.
export async function stopCovered(workspaceId: string, type: "email" | "domain", value: string): Promise<number> {
  const v = value.trim().toLowerCase();
  const match = type === "email" ? sql`lower(${contacts.email}) = ${v}` : sql`split_part(lower(${contacts.email}), '@', 2) = ${v}`;
  const covered = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), match));
  if (!covered.length) return 0;
  const stopped = await db.update(sequenceContacts).set({ state: "opted_out", nextRunAt: null })
    .where(and(inArray(sequenceContacts.contactId, covered.map((c) => c.id)), inArray(sequenceContacts.state, ["queued", "active", "sending", "ooo"])))
    .returning({ sequenceId: sequenceContacts.sequenceId });
  for (const sid of new Set(stopped.map((x) => x.sequenceId))) await maybeCompleteSequence(sid);
  return stopped.length;
}

// When someone opts out (by reply, by moving their reply to Unsubscribed, or by being blocked by hand), the whole company they work for is
// left alone: their domain goes on the do-not-contact list and everyone else at that company stops getting emails.
// "The company" is the same company record, or the same email domain (unless it's a shared mailbox provider, then only the same company record).
export async function blockCompany(workspaceId: string, contactId: string, source: string): Promise<{ blocked: number }> {
  const [contact] = await db.select({ email: contacts.email, companyId: contacts.companyId }).from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, workspaceId)));
  if (!contact) return { blocked: 0 };
  const domain = emailDomain(contact.email);
  const ownDomain = !!domain && !FREE_MAIL_DOMAINS.has(domain);
  if (!ownDomain && !contact.companyId) return { blocked: 0 };

  if (ownDomain) await addDnc(workspaceId, "domain", domain, source);

  const sameCompany = or(
    contact.companyId ? eq(contacts.companyId, contact.companyId) : undefined,
    ownDomain ? sql`split_part(lower(${contacts.email}), '@', 2) = ${domain}` : undefined,
  );
  const others = await db.select({ id: contacts.id, email: contacts.email }).from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), ne(contacts.id, contactId), sameCompany));
  if (!others.length) return { blocked: 0 };

  // Company-mates on a different domain are not covered by the domain entry, so their own address is listed.
  for (const o of others) if (!ownDomain || emailDomain(o.email) !== domain) await addDnc(workspaceId, "email", o.email, source);

  const stopped = await db.update(sequenceContacts).set({ state: "opted_out", nextRunAt: null })
    .where(and(inArray(sequenceContacts.contactId, others.map((o) => o.id)), inArray(sequenceContacts.state, ["queued", "active", "sending", "ooo"])))
    .returning({ sequenceId: sequenceContacts.sequenceId });
  for (const sid of new Set(stopped.map((x) => x.sequenceId))) await maybeCompleteSequence(sid);
  return { blocked: others.length };
}
