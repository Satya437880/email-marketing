import { contacts, db, mailboxes, messages, referrals } from "@outreach/db";
import { classifyInbound, extractReferrals, LEFT_COMPANY, replyOwnText } from "@outreach/mail";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { dncMatches } from "./workspace";

// Saves the people an automatic reply points to. Anyone already known (a contact, one of our own mailboxes, on the
// do-not-contact list, or listed before) is left out. Returns how many new people were added to the review list.
export async function collectReferrals(workspaceId: string, source: { id: string; email: string }, text: string): Promise<number> {
  const own = replyOwnText(text.replace(/\r\n/g, "\n"));
  const found = extractReferrals(own, source.email);
  if (!found.length) return 0;
  const emails = found.map((f) => f.email);
  const known = new Set([
    ...(await db.select({ e: contacts.email }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.email, emails)))).map((r) => r.e),
    ...(await db.select({ e: mailboxes.email }).from(mailboxes).where(eq(mailboxes.workspaceId, workspaceId))).map((r) => r.e.toLowerCase()),
    ...(await dncMatches(workspaceId, emails)),
  ]);
  const rows = found.filter((f) => !known.has(f.email));
  if (!rows.length) return 0;
  const added = await db.insert(referrals)
    .values(rows.map((f) => ({ workspaceId, sourceContactId: source.id, ...f, snippet: own.replace(/\s+/g, " ").slice(0, 400) })))
    .onConflictDoNothing().returning({ id: referrals.id });
  return added.length;
}

// Whether a message is worth reading for another person's details: an automatic or out-of-office reply, or a "has left" note.
export function mayNameSomeoneElse(msg: { from: string; subject: string; text: string; headers?: Record<string, string> }): boolean {
  const kind = classifyInbound({ from: msg.from, subject: msg.subject, text: msg.text, headers: msg.headers ?? {} }).kind;
  return kind === "out_of_office" || kind === "auto_reply" || LEFT_COMPANY.test(msg.text)
    || /out of (the )?office|automatic reply|auto[- ]?reply/i.test(`${msg.subject}\n${msg.text}`);
}

// Looks through replies already received, for the ones that arrived before this feature existed.
export async function scanPastReplies(workspaceId: string): Promise<{ checked: number; found: number }> {
  const rows = await db.select({ from: messages.fromAddress, subject: messages.subject, text: messages.bodyText, contactId: messages.contactId, contactEmail: contacts.email })
    .from(messages).innerJoin(contacts, eq(contacts.id, messages.contactId))
    .where(and(eq(messages.workspaceId, workspaceId), eq(messages.direction, "in"), isNotNull(messages.contactId)))
    .orderBy(desc(messages.sentAt)).limit(2000);
  let found = 0;
  for (const r of rows) {
    if (mayNameSomeoneElse(r)) found += await collectReferrals(workspaceId, { id: r.contactId!, email: r.contactEmail }, r.text);
  }
  return { checked: rows.length, found };
}
