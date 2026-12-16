import { describe, expect, it } from "vitest";
import { classifyInbound, classifyReplyIntent, extractReturnDate, replyOwnText } from "./classify";
import { composeEmail } from "./compose";
import { buildQuoteHistory } from "./history";
import { espFromMx } from "./esp";
import { htmlToText, listVariables, render } from "./render";
import { spamCheck } from "./spam-check";

describe("render", () => {
  const vars = { first_name: "Matt", Company: "Acme & Co", empty: "" };

  it("substitutes variables case-insensitively with fallbacks", () => {
    expect(render("Hi {{First Name}} at {{company}}, {{empty:friend}} {{missing:there}}", vars, { seed: "x" }))
      .toBe("Hi Matt at Acme & Co, friend there");
  });

  it("escapes variable values in HTML mode", () => {
    expect(render("<p>{{company}}</p>", vars, { seed: "x", html: true })).toBe("<p>Acme &amp; Co</p>");
  });

  it("is deterministic per seed and covers every option", () => {
    const t = "{{Hi|Hello|Hey}} {{first_name}}";
    expect(render(t, vars, { seed: "c1:s1" })).toBe(render(t, vars, { seed: "c1:s1" }));
    const seen = new Set(Array.from({ length: 60 }, (_, i) => render(t, vars, { seed: `c${i}` })));
    expect(seen).toEqual(new Set(["Hi Matt", "Hello Matt", "Hey Matt"]));
  });

  it("supports nested spintax and variables inside options", () => {
    const out = render("{{Hi {{first_name}}|{{Hello|Hey}} there}}", vars, { seed: "n" });
    expect(["Hi Matt", "Hello there", "Hey there"]).toContain(out);
  });

  it("never parses syntax inside variable values", () => {
    expect(render("{{x}}", { x: "{{a|b}}" }, { seed: "s" })).toBe("{{a|b}}");
  });

  it("lists variables but not spin options", () => {
    expect(listVariables("{{Hi|Hey}} {{first_name}} {{Company:you}}").sort()).toEqual(["company", "first_name"]);
  });

  it("converts html to text", () => {
    expect(htmlToText('<p>Hi&nbsp;there</p><p>See <a href="https://x.io">site</a></p>')).toBe("Hi there\nSee site (https://x.io)");
  });
});

describe("spamCheck", () => {
  it("scores a clean short email as good", () => {
    const r = spamCheck("quick question", "<p>Hi Matt, saw your team is hiring SDRs. Are you open to a short chat next week about how others ramp new reps faster without extra tools?</p>");
    expect(r.rating).toBe("good");
  });

  it("flags spammy content", () => {
    const r = spamCheck("ACT NOW!!! Limited time FREE GIFT", '<p>Click here <a href="https://a">a</a> <a href="https://b">b</a> <a href="https://c">c</a> to get 50% off! Guarantee! Winner!</p><img src="x">');
    expect(r.rating).toBe("poor");
    expect(r.issues.map((i) => i.code)).toEqual(expect.arrayContaining(["spam_words", "links", "images", "subject_punct", "caps"]));
  });
});

describe("compose", () => {
  it("asks for an unsubscribe reply with no link or list header, skips tracking in plain text", () => {
    const e = composeEmail({
      from: { name: "Mark", address: "mark@acme.io" },
      to: "matt@x.com",
      subject: "hello",
      bodyHtml: '<p>Hi <a href="https://acme.io">acme</a></p>',
      plainText: true,
      optOut: { url: "https://t.acme.io/u/abc", text: "Not interested? Opt out" },
      openPixelUrl: "https://t.acme.io/o/1",
      clickRewrite: (u) => `https://t.acme.io/c?u=${u}`,
    });
    expect(e.html).toBe("");
    expect(e.text).toContain("just reply “unsubscribe”");
    expect(e.text).not.toContain("https://t.acme.io");
    expect(e.headers).toEqual({});
    expect(e.messageId).toMatch(/^<.+@acme\.io>$/);
  });

  it("threads follow-ups with Re: subject and tracks clicks", () => {
    const e = composeEmail({
      from: { name: "Mark", address: "mark@acme.io" },
      to: "matt@x.com",
      subject: "hello",
      bodyHtml: '<a href="https://acme.io">acme</a>',
      plainText: false,
      optOut: { url: "https://t.acme.io/u/abc", text: "Opt out" },
      clickRewrite: (u) => `https://t.acme.io/c?u=${encodeURIComponent(u)}`,
      thread: { inReplyTo: "<a@acme.io>", references: ["<a@acme.io>"] },
    });
    expect(e.subject).toBe("RE: hello");
    expect(e.html).toContain("https://t.acme.io/c?u=https%3A%2F%2Facme.io");
    expect(e.html).not.toContain("https://t.acme.io/u/abc");
  });
});

describe("classifyInbound", () => {
  const base = { from: "matt@x.com", subject: "Re: hello", text: "", headers: {} };

  it("detects hard bounces and the failed recipient", () => {
    const c = classifyInbound({ ...base, from: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Failure)", text: "Final-Recipient: rfc822; bob@nowhere.com\nStatus: 5.1.1 The email account does not exist" });
    expect(c).toMatchObject({ kind: "bounce", bounceType: "hard", bouncedRecipient: "bob@nowhere.com" });
  });

  it("detects out of office with a return date", () => {
    const c = classifyInbound({ ...base, subject: "Automatic reply: hello", text: "I am out of the office until 14 November 2026.", receivedAt: new Date("2026-11-03T10:00:00Z") });
    expect(c.kind).toBe("out_of_office");
    expect(c.returnDate?.toISOString().slice(0, 10)).toBe("2026-11-14");
  });

  it("does not treat a human reply mentioning being back as OOO", () => {
    expect(classifyInbound({ ...base, text: "Sounds good, I'm back on Monday - let's talk then." }).kind).toBe("reply");
  });

  it("detects unsubscribe requests", () => {
    expect(classifyInbound({ ...base, text: "Please remove me from your list.\n\nOn Mon, Mark wrote:\n> hi" }).kind).toBe("unsubscribe");
    expect(classifyInbound({ ...base, text: "Stop" }).kind).toBe("unsubscribe");
    expect(classifyInbound({ ...base, text: "LEAVE OUT\n\nBest regards,\nJason\nPresident" }).kind).toBe("unsubscribe");
    expect(classifyInbound({ ...base, text: "Leave out please" }).kind).toBe("unsubscribe");
    expect(classifyInbound({ ...base, subject: "Re: Leave Out", text: "" }).kind).toBe("unsubscribe");
    expect(classifyInbound({ ...base, subject: "LEAVE OUT", text: "Thanks" }).kind).toBe("unsubscribe");
    expect(classifyInbound({ ...base, text: "Hi Sam,\n\nLeave out\n\nOn Mon, Mark wrote:\n> hi" }).kind).toBe("unsubscribe");
    for (const t of ["Unsubscribe", "unsubscribe me please", "Please unsubscribe", "remove me", "Please remove me from this", "Remove", "Stop", "please stop", "Stop emailing me", "Opt out", "Opt me out", "OPT-OUT", "Leave out", "leave me out", "Take me off", "No, thank you. No more please", "No more emails", "Please don't contact me again", "Thanks, remove me.\n\nRegards\nJo\nCEO"])
      expect(classifyInbound({ ...base, text: t }).kind, t).toBe("unsubscribe");
    for (const t of ["Stop by our booth next week to see the new line", "Can you remove the second item from the quote and resend it for the project plan", "We do not unsubscribe anyone, but happy to talk Tuesday if you are free then, please call me"])
      expect(classifyInbound({ ...base, text: t }).kind, t).toBe("reply");
    expect(classifyInbound({ ...base, text: "Interesting, we will leave out the legacy parts and talk next week." }).kind).toBe("reply");
  });

  it("detects generic auto replies via headers", () => {
    expect(classifyInbound({ ...base, headers: { "Auto-Submitted": "auto-replied" }, text: "Thanks, we got your message." }).kind).toBe("auto_reply");
  });

  it("parses common return date formats", () => {
    const now = new Date("2026-11-03T00:00:00Z");
    expect(extractReturnDate("Back on November 20th", now)?.toISOString().slice(0, 10)).toBe("2026-11-20");
    expect(extractReturnDate("returning 2026-12-01", now)?.toISOString().slice(0, 10)).toBe("2026-12-01");
    expect(extractReturnDate("away until 5 Jan", now)?.toISOString().slice(0, 10)).toBe("2027-01-05");
  });
});

describe("espFromMx", () => {
  it("maps MX hosts to providers", () => {
    expect(espFromMx(["aspmx.l.google.com"])).toBe("google");
    expect(espFromMx(["acme-io.mail.protection.outlook.com"])).toBe("microsoft");
    expect(espFromMx(["mx.zoho.com"])).toBe("other");
    expect(espFromMx([])).toBe("unknown");
  });

  it("never puts a localhost link in an email", () => {
    const e = composeEmail({
      from: { name: "Mara", address: "m@x.com" }, to: "s@y.com", subject: "s", plainText: false, bodyHtml: "Hi <a href=\"https://site.io\">site</a>",
      optOut: { url: "http://localhost:4000/u/abc", text: "If you'd rather not hear from me, let me know" },
      openPixelUrl: "http://localhost:4000/t/o/abc", clickRewrite: (u) => `http://localhost:4000/t/c/abc?u=${encodeURIComponent(u)}`,
    });
    expect(e.html).not.toMatch(/localhost/);
    expect(e.text).not.toMatch(/localhost/);
    expect(e.html).toContain("just reply");
    expect(e.html).toContain('href="https://site.io"');
    expect(e.headers).toEqual({});
  });

  it("keeps only what the person wrote, not the quoted email", () => {
    expect(replyOwnText("Iam interested\n\nOn Sat, 14 Nov 2026, Mara John <mara@x.com> wrote:\n> Hi sarah")).toBe("Iam interested");
    expect(replyOwnText("Iam interested\n\nFrom: Mara John <mara@x.com>\nSent: Saturday\nSubject: test")).toBe("Iam interested");
    expect(replyOwnText("Iam interested On Sat, 14 Nov 2026, Mara John <mara@x.com> wrote: Hi sarah")).toBe("Iam interested");
    expect(replyOwnText("Sounds good\n\nSent from my iPhone")).toBe("Sounds good");
    expect(replyOwnText("Just a plain reply")).toBe("Just a plain reply");
  });

  it("labels replies from what they say", () => {
    const L = (t: string) => classifyReplyIntent(t);
    expect(L("Yes, I'm interested. Can you send more details?")).toBe("Positive");
    expect(L("Sounds good, let's chat next week.")).toBe("Positive");
    expect(L("Not interested, thanks.")).toBe("Negative");
    expect(L("We're all set with our current vendor.")).toBe("Negative");
    expect(L("Not at this time, please reach out again next quarter.")).toBe("Not at this time");
    expect(L("Bad timing, circle back in a few months.")).toBe("Not at this time");
    expect(L("I'm no longer with Acme. Please contact Sam instead.")).toBe("Wrong contact");
    expect(L("Booked! I sent a calendar invite for the call on Tuesday.")).toBe("Meeting booked");
    expect(L("Thanks for reaching out.")).toBeNull();
    expect(L("")).toBeNull();
    // Quoted history is ignored: the original email says \"interested\" but the reply is a no.
    expect(L("No thanks.\n\nOn Mon, Alex wrote:\n> Are you interested in a demo?")).toBe("Negative");
  });

  it("plain text keeps the signature, one blank line and the opt-out on separate lines", () => {
    const e = composeEmail({
      from: { name: "Mara", address: "m@x.com" }, to: "s@y.com", subject: "s", plainText: false,
      bodyHtml: "Hey sarah,<br><br>how are you<br><br><br>", signatureHtml: "Mara Johnson<br>Maplempss",
      optOut: { url: "https://t.acme.io/u/abc", text: "If you'd rather not hear from me, let me know" },
    });
    expect(e.text).toBe("Hey sarah,\n\nhow are you\n\nMara Johnson\nMaplempss\nIf you'd rather not hear from me, just reply “unsubscribe”.");
  });
});

describe("buildQuoteHistory (Outlook-style, newest first)", () => {
  const at = (h: number) => new Date(Date.UTC(2026, 10, 18, h, 39));
  const out = (n: number, body: string, subject = "Re: hi", quoted = ""): import("./history").HistoryMessage => ({
    direction: "out", fromName: "Rachel McKay", fromAddress: "rachel@example.com", toAddress: "sam@example.org", subject, sentAt: at(n),
    bodyHtml: `<!doctype html><html><body><div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5">${body}<div style="margin:0;padding:0;font-size:10px;line-height:1.3;color:#888">opt out here.</div>${quoted}</div></body></html>`,
    bodyText: body,
  });
  it("lists every earlier message as its own From / Sent / To / Subject block, newest to oldest", async () => {
    const { buildQuoteHistory } = await import("./history");
    const q = buildQuoteHistory([out(1, "one", "hi"), out(2, "two"), out(3, "three"), out(4, "four")], { timeZone: "America/Toronto" })!;
    expect(q.preformatted).toBe(true);
    expect(q.html.indexOf("four")).toBeLessThan(q.html.indexOf("three"));
    expect(q.html.indexOf("three")).toBeLessThan(q.html.indexOf("two"));
    expect(q.html.indexOf("two")).toBeLessThan(q.html.indexOf("one"));
    expect((q.html.match(/<b>From:<\/b>/g) ?? []).length).toBe(4);
    expect(q.html).toContain("<b>Subject:</b> RE: hi");
    expect(q.html).not.toContain("blockquote");
    expect((q.html.match(/opt out here/g) ?? []).length).toBe(1); // kept on the original email only
    expect(q.html.indexOf("opt out here")).toBeGreaterThan(q.html.indexOf("one"));
    expect(q.text).toContain("________________________________\nFrom: Rachel McKay\nSent: 17 November 2026 ");
  });
  it("shows the date like Outlook, in the sender's time zone", async () => {
    const { formatSent } = await import("./history");
    expect(formatSent(new Date(Date.UTC(2026, 10, 18, 15, 39)), "America/Toronto")).toBe("18 November 2026 10:39 AM");
    expect(formatSent(new Date(Date.UTC(2026, 10, 18, 15, 39)), "Not/AZone")).toBe("18 November 2026 3:39 PM");
  });
  it("does not repeat history that an older email already carried inside itself", async () => {
    const { buildQuoteHistory } = await import("./history");
    const inner = `<hr data-quote style="border:0"><div><b>From:</b> Rachel McKay</div><div>one</div>`;
    const q = buildQuoteHistory([out(1, "one", "hi"), out(2, "two", "Re: hi", inner)])!;
    expect((q.html.match(/one/g) ?? []).length).toBe(1);
  });
  it("includes the contact's replies, cut off before their own quoted text", async () => {
    const { buildQuoteHistory } = await import("./history");
    const reply = { direction: "in" as const, fromName: "Sam", fromAddress: "sam@example.org", toAddress: "rachel@example.com", subject: "RE: hi", sentAt: at(2), bodyHtml: "", bodyText: "Sounds good\n\nOn Tue, Nov 17, 2026 Rachel wrote:\n> one" };
    const q = buildQuoteHistory([out(1, "one", "hi"), reply, out(3, "three")])!;
    expect(q.html).toContain("Sounds good");
    expect((q.html.match(/one/g) ?? []).length).toBe(1);
    expect(q.html).toContain("<b>From:</b> Sam");
  });
  it("is placed under the new message as it is, and the subject gets RE:", async () => {
    const { buildQuoteHistory } = await import("./history");
    const q = buildQuoteHistory([out(1, "one", "hi")])!;
    const e = composeEmail({ from: { name: "R", address: "rachel@example.com" }, to: "sam@example.org", subject: "hi", bodyHtml: "<p>Hello</p>", plainText: false, thread: { inReplyTo: "<a@b>", references: ["<a@b>"] }, quote: q });
    expect(e.subject).toBe("RE: hi");
    expect(e.html.indexOf("Hello")).toBeLessThan(e.html.indexOf("<b>From:</b>"));
    expect(e.html).not.toContain("wrote:");
  });
  it("returns nothing for an empty thread", async () => {
    const { buildQuoteHistory } = await import("./history");
    expect(buildQuoteHistory([])).toBeUndefined();
  });
});

describe("opt-out line in follow-ups", () => {
  it("is added to the fresh email only and stays in the quoted history", () => {
    const base = { from: { name: "A", address: "a@example.com" }, to: "b@example.org", subject: "Hi", plainText: false, optOut: { lead: "Not relevant?" } };
    const first = composeEmail({ ...base, bodyHtml: "<p>First</p>" });
    const quote = buildQuoteHistory([{ direction: "out", fromName: "A", fromAddress: "a@example.com", toAddress: "b@example.org", subject: "Hi", sentAt: new Date(), bodyHtml: first.html, bodyText: first.text }]);
    const next = composeEmail({ ...base, bodyHtml: "<p>Second</p>", thread: { inReplyTo: "<a@b>", references: ["<a@b>"] }, quote });
    expect((next.text.match(/Not relevant\?/g) ?? []).length).toBe(1);
    expect(next.text.indexOf("Not relevant?")).toBeGreaterThan(next.text.indexOf("First"));
  });
});

describe("links", () => {
  it("are not underlined, and keep their own style when they have one", () => {
    const e = composeEmail({ from: { name: "A", address: "a@example.com" }, to: "b@example.org", subject: "Hi", plainText: false,
      bodyHtml: '<a href="https://x.io">one</a> <a href="https://y.io" style="color:red">two</a>' });
    expect(e.html).toContain('<a style="text-decoration:none" href="https://x.io">one</a>');
    expect(e.html).toContain('<a href="https://y.io" style="color:red">two</a>');
  });
});

describe("opt-out line", () => {
  const base = { from: { name: "A", address: "a@example.com" }, to: "b@example.org", subject: "Hi", bodyHtml: "<p>Hello</p>", plainText: false };
  it("replaces the old \"let me know\" ending with the reply instruction", () => {
    const e = composeEmail({ ...base, optOut: { url: "https://track.example.com/u/abc", lead: "If you'd rather not hear from me, let me know" } });
    expect(e.text).toContain("If you'd rather not hear from me, just reply “unsubscribe”.");
    expect(e.html).not.toContain("href");
  });
  it("keeps a custom sentence", () => {
    const e = composeEmail({ ...base, optOut: { lead: "Not relevant?" } });
    expect(e.text).toContain("Not relevant? Just reply");
  });
});

describe("thread history spacing", () => {
  it("draws the line above From as a border Outlook shows, and does not quote it twice", () => {
    const m = { direction: "out" as const, fromName: "A", fromAddress: "a@x.com", toAddress: "b@x.com", subject: "hi", sentAt: new Date(), bodyText: "", bodyHtml: "<p>one</p>" };
    const first = buildQuoteHistory([m])!;
    expect(first.html).toContain("border-top:solid #e1e1e1 1.0pt");
    const again = buildQuoteHistory([{ ...m, bodyHtml: `<p>two</p>${first.html}` }])!;
    expect(again.html.match(/<b>From:<\/b>/g)).toHaveLength(1);
  });
  it("drops empty blocks at the end of a quoted message and zeroes paragraph margins", () => {
    const m = { direction: "out" as const, fromName: "A", fromAddress: "a@x.com", toAddress: "b@x.com", subject: "hi", sentAt: new Date(), bodyText: "",
      bodyHtml: `<html><body><div style="line-height:1.5"><p>Business Development</p><p>&nbsp;</p><div><br></div><div style="margin:0;padding:0"><br></div></div></body></html>` };
    const q = buildQuoteHistory([m])!;
    expect(q.html).toContain('<p style="margin:0">Business Development</p>');
    expect(q.html).not.toMatch(/&nbsp;<\/p>/);
    expect(q.html).not.toMatch(/<br><\/div><\/div>\s*$/);
  });
});

describe("removal requests in replies", () => {
  const kind = (text: string) => classifyInbound({ from: "matt@x.com", subject: "Re: hello", text, headers: {} }).kind;
  it("is found after a greeting", () => {
    expect(kind("Hi Sam,\n\nPlease remove me from your list.")).toBe("unsubscribe");
    expect(kind("Hello,\nUnsubscribe")).toBe("unsubscribe");
    expect(kind("Stop.")).toBe("unsubscribe");
  });
  it("is not read into ordinary replies or the quoted email", () => {
    expect(kind("Stop by on Tuesday, happy to talk.")).toBe("reply");
    expect(kind("Sounds good.\n\nFrom: Sam <s@y.com>\nPlease remove me")).toBe("reply");
  });
});

describe("spintax rotation across a sequence", () => {
  const greeting = "{{Hi|Hello|Hey|Dear}} {{first_name}},";
  const at = (key: string, index: number) => render(greeting, { first_name: "Sam" }, { seed: "x", rotate: { key, index } }).split(" ")[0];
  const order = ["Hi", "Hello", "Hey", "Dear"];

  it("each email uses the next option and wraps round", () => {
    for (const key of ["c1", "c2", "c3", "c4", "c5"]) {
      const start = order.indexOf(at(key, 0)!);
      expect(start).toBeGreaterThanOrEqual(0);
      for (let i = 1; i < 6; i++) expect(at(key, i)).toBe(order[(start + i) % 4]);
    }
  });
  it("the same contact and email number always gets the same greeting", () => {
    expect(at("c1", 2)).toBe(at("c1", 2));
  });
  it("different contacts do not all start on the same option", () => {
    const firsts = new Set(Array.from({ length: 40 }, (_, i) => at(`contact-${i}`, 0)));
    expect(firsts.size).toBeGreaterThan(1);
  });
  it("without rotation it still picks at random from the options", () => {
    expect(order).toContain(render(greeting, { first_name: "Sam" }, { seed: "abc" }).split(" ")[0]);
  });
});

describe("sign-off: fresh fixed, follow-ups rotate", () => {
  const sig = "{{Best Regards|Kind Regards|Best|Warm Regards}}";
  const order = ["Best Regards", "Kind Regards", "Best", "Warm Regards"];
  const at = (key: string, index: number) => render(sig, {}, { seed: "x", rotate: { key, index, firstFixed: true } });
  it("the first email is always Best Regards", () => {
    for (let i = 0; i < 30; i++) expect(at(`c${i}`, 0)).toBe("Best Regards");
  });
  it("follow-ups start anywhere, then each uses the next option", () => {
    for (let i = 0; i < 30; i++) {
      const start = order.indexOf(at(`c${i}`, 1));
      expect(start).toBeGreaterThanOrEqual(0);
      for (let n = 2; n < 6; n++) expect(at(`c${i}`, n)).toBe(order[(start + n - 1) % 4]);
    }
  });
  it("different contacts start their follow-ups on different options", () => {
    expect(new Set(Array.from({ length: 40 }, (_, i) => at(`k${i}`, 1))).size).toBeGreaterThan(1);
  });
});
