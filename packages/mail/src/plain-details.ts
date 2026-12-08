// Email apps turn street addresses and phone numbers into blue links on their own. Putting them in a link tag that goes
// nowhere stops most apps doing that, so the recipient sees normal text. The text itself is never altered: hidden characters
// inside it look like an attempt to get past spam filters. Links, email and web addresses are left alone.
const plain = (text: string) => `<a style="color:inherit;text-decoration:none;cursor:text">${text}</a>`;

const SEP = "(?:&nbsp;|[\\s().\\u2013-])";
const PHONE = new RegExp(`\\+?\\(?\\d(?:${SEP}*\\d){6,}`, "g");
const STREET = /\b\d{1,6}[A-Za-z]?(?:\s|&nbsp;)+(?:[A-Z0-9][\w.'-]*(?:\s|&nbsp;)+){0,4}(?:Ave|Avenue|St|Street|Rd|Road|Blvd|Boulevard|Dr|Drive|Lane|Ln|Way|Court|Ct|Cres|Crescent|Hwy|Highway|Pkwy|Parkway|Place|Pl)\b/;
const POSTAL = /\b[A-Z]\d[A-Z](?:\s|&nbsp;)?\d[A-Z]\d\b/;

export function unlinkContactDetails(html: string): string {
  let inLink = 0;
  return html
    .split(/(<[^>]*>)/)
    .map((part) => {
      if (part.startsWith("<")) {
        if (/^<a[\s>]/i.test(part)) inLink++;
        else if (/^<\/a\s*>/i.test(part)) inLink = Math.max(0, inLink - 1);
        return part;
      }
      if (inLink) return part;
      // An address line is wrapped whole; otherwise only the phone number is.
      if (STREET.test(part) || POSTAL.test(part)) return plain(part);
      return part.replace(PHONE, (n) => plain(n));
    })
    .join("");
}
