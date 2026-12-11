// Reads the other person named in an automatic reply, for example "I am away, please contact Priya Sharma at priya@acme.com"
// or "John has left the company, reach out to david.lee@acme.com". Deliberately careful: it only returns an address that the
// message points to, on the same company domain as the sender, and never a shared mailbox such as support@.

export type ReferralReason = "left" | "cover";

export interface Referral {
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  reason: ReferralReason;
}

export const LEFT_COMPANY = /(no longer (with|at|work(s|ing)?|employed|part of|in this (role|position))|has left\b|have left (the )?(company|organi[sz]ation|firm)|left the (company|organi[sz]ation|firm)|has retired|replaced by|replacement is)/i;

const EMAIL = /[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+/gi;
const SHARED = /^(no-?reply|do-?not-?reply|reply|support|info|help|helpdesk|sales|careers|jobs|hr|admin|accounts?|billing|contact(us)?|enquir(y|ies)|inquir(y|ies)|office|team|service|services|marketing|privacy|unsubscribe|postmaster|mailer-daemon|webmaster|reception|orders|quotes|hello|mail)$/i;
// Words just before an address that show the reader is being sent there (so an address in a signature is not picked up).
const POINTS_TO = /\b(contact|reach|e-?mail|forward|assist(ance)?|speak|touch|direct(ed)?|send|replac(ed|ement)|absence|cover(ing|ed)?|write|follow up with)\b/i;

const NAME = String.raw`\p{Lu}[\p{L}'’-]+(?:[ \t]+\p{Lu}[\p{L}'’-]*\.?){0,2}`;
const AFTER_CUE = new RegExp(String.raw`(?:[Cc]ontact|[Rr]each(?:[ \t]+out)?(?:[ \t]+to)?|[Ee]-?mail|[Ff]orward[^.\n]{0,30}?\bto|[Rr]eplaced[ \t]+by|[Rr]eplacement[ \t]+is|[Cc]olleague,?|[Ss]peak[ \t]+(?:to|with)|[Tt]ouch[ \t]+with)[ \t]+(?:(?:my|our)[ \t]+(?:colleague|assistant|manager),?[ \t]+)?(${NAME})`, "gu");
const BEFORE_ADDRESS = new RegExp(String.raw`(${NAME})[ \t]*(?:,?[ \t]*(?:at|on|via)\b)?[ \t]*[(<\[:,–-]*[ \t]*$`, "u");
const NOT_NAMES = new Set(["me", "my", "our", "the", "us", "please", "kindly", "i", "we", "you", "for", "in", "at", "on", "or", "and", "email", "e-mail", "mail", "contact", "manager", "team", "sales", "support", "office", "colleague", "assistant", "department", "directly", "urgent", "matters", "thank", "thanks", "regards", "hi", "hello", "dear"]);

const PHONE = /(?<![\w+])(?:(?:\+?1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}|\+\d[\d .()-]{7,16}\d)(?:[ \t]*,?[ \t]*(?:ext(?:ension)?|x)\.?[ \t]*\d{1,6})?(?!\d)/i;
// Where the text about one person ends: a blank line, a sign-off or another address.
const BLOCK_END = /\n\s*\n|\b(?:regards|sincerely|cheers|thanks|thank you)\b|@/i;
const PERSON_CUE = /\b(contact|reach|call|speak|touch|replaced by|replacement is|follow up with)\b/gi;

// The number written beside the new person, never the sender's own number from elsewhere in the message.
function phoneNear(before: string, after: string): string {
  const next = after.split(BLOCK_END)[0]!.match(PHONE)?.[0];
  if (next) return next.trim();
  const sentence = before.split(/\n\s*\n|[.!?]\s+(?=\p{Lu})|@/u).pop() ?? "";
  const cue = [...sentence.matchAll(PERSON_CUE)].pop();
  return cue ? (sentence.slice(cue.index).match(PHONE)?.[0].trim() ?? "") : "";
}

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");

function usableName(name: string | undefined): string[] {
  if (!name) return [];
  const words = name.trim().split(/\s+/);
  while (words.length && NOT_NAMES.has(words[0]!.toLowerCase())) words.shift();
  return words.length && !words.some((w) => NOT_NAMES.has(w.toLowerCase())) ? words : [];
}

const sameCompany = (a: string, b: string) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

export function extractReferrals(text: string, senderEmail: string): Referral[] {
  const sender = senderEmail.toLowerCase();
  const senderDomain = sender.split("@")[1] ?? "";
  // Outlook writes "a@x.com<mailto:a@x.com>"; the repeat would confuse the name search.
  const clean = text.replace(/\r\n/g, "\n").replace(/<mailto:[^>]*>|\[mailto:[^\]]*\]/gi, "");
  const reason: ReferralReason = LEFT_COMPANY.test(clean) ? "left" : "cover";
  const out = new Map<string, Referral>();

  for (const m of clean.matchAll(EMAIL)) {
    const email = m[0].toLowerCase().replace(/^['.]+|['.]+$/g, "");
    const [local = "", domain = ""] = email.split("@");
    if (email === sender || out.has(email) || SHARED.test(local) || !sameCompany(domain, senderDomain)) continue;
    const before = clean.slice(Math.max(0, m.index - 220), m.index);
    if (!POINTS_TO.test(before)) continue;
    // Name: the one after "contact / reach out to", else the one right before the address, else from firstname.lastname@.
    const cued = [...before.matchAll(AFTER_CUE)].map((x) => usableName(x[1])).filter((w) => w.length).pop();
    const near = usableName(before.match(BEFORE_ADDRESS)?.[1]);
    const parts = local.split(/[._]/).filter((p) => /^[a-z-]{2,}$/.test(p));
    const words = cued ?? (near.length ? near : parts.length >= 2 ? [cap(parts[0]!), cap(parts[parts.length - 1]!)] : []);
    out.set(email, { email, firstName: words[0] ?? "", lastName: words.slice(1).join(" "), phone: phoneNear(before, clean.slice(m.index + m[0].length, m.index + m[0].length + 120)), reason });
  }
  return [...out.values()].slice(0, 5);
}
