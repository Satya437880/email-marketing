import { ChevronDown, ListChecks } from "lucide-react";
import { useState } from "react";
import { api } from "../api";
import { NumberInput } from "../NumberInput";
import { PortalMenu, useToast } from "../ui";

type Mode = "number" | "page" | "all";

interface Props {
  ws: string;
  // The search and filters the list is showing now, so the choice is made from the same people.
  filter: { q?: string; filters?: string };
  pageIds: string[];
  total: number;
  onSelect: (ids: string[]) => void;
}

// "Select people" on the Contacts page: a number of people (optionally only so many from one company), this page, or everyone.
export function SelectPeople(props: Props) {
  return (
    <PortalMenu align="left" width={350} trigger={<button type="button" className="btn-secondary"><ListChecks size={16} /> Select people <ChevronDown size={14} /></button>}>
      {(close) => <Panel {...props} close={close} />}
    </PortalMenu>
  );
}

function Panel({ ws, filter, pageIds, total, onSelect, close }: Props & { close: () => void }) {
  const toast = useToast();
  const [mode, setMode] = useState<Mode>("number");
  const [count, setCount] = useState(25);
  const [limitCompany, setLimitCompany] = useState(false);
  const [perCompany, setPerCompany] = useState(1);
  const [busy, setBusy] = useState(false);

  const apply = async () => {
    if (mode === "page") { onSelect(pageIds); return close(); }
    setBusy(true);
    try {
      const { ids } = await api<{ ids: string[] }>(`/v1/workspaces/${ws}/contacts/select`, {
        body: { filter, ...(mode === "number" && { count, ...(limitCompany && { perCompany }) }) },
      });
      onSelect(ids);
      if (mode === "number" && ids.length < count) toast(`Only ${ids.length.toLocaleString()} people match, so ${ids.length.toLocaleString()} were selected`);
      close();
    } catch (e) {
      toast((e as Error).message, "error");
      setBusy(false);
    }
  };

  const radio = (value: Mode, label: string, n?: number) => (
    <label className="flex items-center gap-3 cursor-pointer">
      <input type="radio" name="select-people" checked={mode === value} onChange={() => setMode(value)} />
      {label}
      {n !== undefined && <span className="chip bg-ink-100 text-ink-600">{n.toLocaleString()}</span>}
    </label>
  );

  return (
    <form className="text-sm text-ink-700" onSubmit={(e) => { e.preventDefault(); void apply(); }}>
      <div className="space-y-3 p-2.5">
        {radio("number", "Select number of people")}
        {mode === "number" && (
          <div className="pl-7 space-y-2.5">
            <NumberInput aria-label="Number of people" min={1} max={100000} className="input" value={count} onChange={setCount} />
            <div className="flex items-center justify-between gap-3">
              <label className="flex items-center gap-2.5 cursor-pointer whitespace-nowrap" title="Set the maximum number of people you'll contact at the same company.">
                <input type="checkbox" checked={limitCompany} onChange={(e) => setLimitCompany(e.target.checked)} /> Max people per company
              </label>
              <NumberInput aria-label="Max people per company" min={1} max={1000} className="input w-20" value={perCompany} onChange={setPerCompany} disabled={!limitCompany} />
            </div>
          </div>
        )}
        {radio("page", "Select this page", pageIds.length)}
        {radio("all", "Select all", total)}
      </div>
      <div className="flex justify-end gap-2 border-t border-ink-100 px-1 pt-2">
        <button type="button" className="btn-ghost" onClick={close}>Cancel</button>
        <button type="submit" className="btn-primary" disabled={busy || !total}>{busy ? "Selecting…" : "Apply"}</button>
      </div>
    </form>
  );
}
