import { describe, expect, it } from "vitest";
import { extractReferrals } from "./referral";

const from = "john@acme.com";

describe("extractReferrals", () => {
  it("reads the cover person in an out-of-office reply", () => {
    expect(extractReferrals("I am out of the office until 21 December. For urgent matters, contact Priya Sharma at priya.sharma@acme.com.", from))
      .toEqual([{ email: "priya.sharma@acme.com", firstName: "Priya", lastName: "Sharma", phone: "", reason: "cover" }]);
  });
  it("marks a replacement when the person has left", () => {
    expect(extractReferrals("John has left the company. Please reach out to David Lee, david.lee@acme.com.", from))
      .toEqual([{ email: "david.lee@acme.com", firstName: "David", lastName: "Lee", phone: "", reason: "left" }]);
  });
  it("handles Outlook mailto copies, job titles and brackets", () => {
    const [r] = extractReferrals("In my absence please contact Maria Gomez, Purchasing Manager (mgomez@acme.com<mailto:mgomez@acme.com>).", from);
    expect(r).toMatchObject({ email: "mgomez@acme.com", firstName: "Maria", lastName: "Gomez" });
  });
  it("takes the name from the address when none is written", () => {
    const [r] = extractReferrals("Please email sam.wood@acme.com for help.", from);
    expect(r).toMatchObject({ firstName: "Sam", lastName: "Wood" });
  });
  it("reads the new person's phone number, not the sender's", () => {
    expect(extractReferrals("Please contact Priya Sharma at priya@acme.com or (416) 555-0188 ext. 22.", from)[0]!.phone).toBe("(416) 555-0188 ext. 22");
    expect(extractReferrals("Please call Priya Sharma on +44 20 7946 0958 or email priya@acme.com", from)[0]!.phone).toBe("+44 20 7946 0958");
    expect(extractReferrals("My cell is 905-555-0100. Please contact priya@acme.com.\n\nRegards,\nJohn\n905-555-0199", from)[0]!.phone).toBe("");
  });
  it("ignores the sender, shared mailboxes, other companies and signature addresses", () => {
    expect(extractReferrals("Please contact support@acme.com or john@acme.com. Our partner: please contact amy@other.com.", from)).toEqual([]);
    expect(extractReferrals("I am away.\n\nRegards,\nJohn\nKate Hill kate@acme.com", from)).toEqual([]);
  });
});
