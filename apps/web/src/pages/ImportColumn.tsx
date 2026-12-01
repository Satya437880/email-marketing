import { Trash2, Undo2 } from "lucide-react";
import { useRef } from "react";

// The "Import as" choice for one CSV column. A column kept as a custom variable gets a box for the variable's name, which
// starts as the column's own name. A column can also be deleted from the import, and brought back.

// The same tidying the server does, so the box shows the name that will really be saved.
export const variableName = (s: string) => s.trim().toLowerCase().replace(/[\s-]+/g, "_");

// How a saved name reads on screen: "corporate_phone" shows as "Corporate phone". Only the display changes.
export const displayName = (name: string) => name.replace(/_+/g, " ").trim().replace(/[a-z]/i, (c) => c.toUpperCase());

// Names that mean a standard field (or "don't import") to the importer, so a custom variable can't use them.
const TAKEN = new Set(["email", "first_name", "last_name", "title", "company_name", "linkedin_url", "skip"]);

// What is wrong with each custom variable name, by column. Columns without a problem are left out.
export function nameProblems(mapping: Record<string, string>, custom: ReadonlySet<string>): Record<string, string> {
  const used = new Map<string, number>();
  for (const h of custom) used.set(variableName(mapping[h] ?? ""), (used.get(variableName(mapping[h] ?? "")) ?? 0) + 1);
  const out: Record<string, string> = {};
  for (const h of custom) {
    const name = variableName(mapping[h] ?? "");
    if (!name) out[h] = "Type a name";
    else if (TAKEN.has(name)) out[h] = "This is a standard field. Choose it from the list or use another name";
    else if (used.get(name)! > 1) out[h] = "Two columns have this name";
  }
  return out;
}

export function ImportColumn({ column, value, custom, problem, options, onChange }: {
  column: string; value: string; custom: boolean; problem?: string; options: { v: string; l: string }[];
  onChange: (value: string, custom: boolean) => void;
}) {
  // What the column was set to before it was deleted, so Undo brings that back.
  const before = useRef<{ value: string; custom: boolean } | null>(null);
  const remove = () => { before.current = { value, custom }; onChange("skip", false); };
  const restore = () => (before.current ? onChange(before.current.value, before.current.custom) : onChange(variableName(column), true));
  if (!custom && value === "skip") {
    return (
      <div className="flex items-center gap-3 h-8">
        <span className="text-sm text-ink-500">Deleted — this column won't be imported</span>
        <button type="button" className="btn-ghost btn-sm" aria-label={`Bring back ${column}`} onClick={restore}><Undo2 size={14} /> Undo</button>
      </div>
    );
  }
  return (
    <div>
      <div className="flex gap-2">
        <select aria-label={`Import ${column} as`} className="input h-8 flex-1 min-w-[150px]" value={custom ? "custom" : value}
          onChange={(e) => (e.target.value === "skip" ? remove() : e.target.value === "custom" ? onChange(variableName(column), true) : onChange(e.target.value, false))}>
          {options.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
          <option value="custom">Custom variable</option>
        </select>
        {custom && (
          <input aria-label={`Variable name for ${column}`} title="Variable name" className="input h-8 flex-1 min-w-[150px]" value={value} maxLength={60}
            // These characters have a meaning inside {{…}}, so a name can't contain them.
            onChange={(e) => onChange(e.target.value.replace(/[{}|:]/g, ""), true)}
            onBlur={() => onChange(variableName(value), true)} />
        )}
        <button type="button" className="grid place-items-center w-8 h-8 shrink-0 rounded-lg text-ink-400 hover:bg-red-50 hover:text-red-600" title="Delete this column" aria-label={`Delete column ${column}`} onClick={remove}><Trash2 size={15} /></button>
      </div>
      {custom && (problem
        ? <p className="text-xs text-red-600 mt-1">{problem}</p>
        : <p className="text-xs text-ink-500 mt-1">Use in emails as {`{{${variableName(value)}}}`}</p>)}
    </div>
  );
}
