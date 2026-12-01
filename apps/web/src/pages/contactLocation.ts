// The contact list shows one "Location" column. An import may keep the pieces apart (address, city, state, country), so they
// are put together here. Only the display changes: each variable stays saved and can still be used in emails.
const PARTS = ["address", "street", "city", "state", "province", "country", "location"];

export const isLocationPart = (name: string) => PARTS.includes(name.toLowerCase());

export function fullLocation(variables: Record<string, string> | undefined): string {
  const byName = new Map(Object.entries(variables ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const seen = new Set<string>();
  const out: string[] = [];
  // An address such as "Burlington, Ontario, Canada" often repeats the city and country, so each piece is shown once.
  for (const name of PARTS) {
    for (const piece of (byName.get(name) ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
      if (!seen.has(piece.toLowerCase())) {
        seen.add(piece.toLowerCase());
        out.push(piece);
      }
    }
  }
  return out.join(", ");
}
