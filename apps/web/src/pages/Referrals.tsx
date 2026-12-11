import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Mail, RefreshCw } from "lucide-react";
import { useState } from "react";
import { api, type SequenceRow } from "../api";
import { useWs } from "../App";
import { Empty, fmtDate, Spinner, useToast } from "../ui";

interface Referral {
  id: string; email: string; firstName: string; lastName: string; phone: string; reason: "left" | "cover"; snippet: string; createdAt: string;
  sourceEmail: string | null; sourceFirstName: string | null; sourceLastName: string | null; companyName: string | null;
}

// People named in contacts' automatic replies. Nobody here is emailed until they are approved.
export function ReferralList() {
  const ws = useWs();
  const qc = useQueryClient();
  const toast = useToast();
  const [picked, setPicked] = useState<string[]>([]);
  const [sequenceId, setSequenceId] = useState("");
  const list = useQuery({ queryKey: ["referrals", ws], queryFn: () => api<Referral[]>(`/v1/workspaces/${ws}/referrals`), refetchInterval: 60_000 });
  const sequences = useQuery({ queryKey: ["sequences", ws], queryFn: () => api<SequenceRow[]>(`/v1/workspaces/${ws}/sequences`) });
  const rows = list.data ?? [];
  const ids = picked.filter((id) => rows.some((r) => r.id === id));
  const done = () => { setPicked([]); for (const key of ["referrals", "contacts", "tags", "sequences", "sequence", "seq-contacts"]) qc.invalidateQueries({ queryKey: [key, ws] }); };
  const fail = (e: Error) => toast(e.message, "error");
  const scan = useMutation({
    mutationFn: () => api<{ checked: number; found: number }>(`/v1/workspaces/${ws}/referrals/scan`, { method: "POST", body: {} }),
    onSuccess: (r) => { done(); toast(r.found ? `${r.found} new ${r.found === 1 ? "person" : "people"} found` : `No new people found in ${r.checked} replies`); },
    onError: fail,
  });
  const approve = useMutation({
    mutationFn: () => api<{ added: number; enrolled: number }>(`/v1/workspaces/${ws}/referrals/approve`, { body: { ids, sequenceId: sequenceId || undefined } }),
    onSuccess: (r) => { done(); toast(`${r.added} saved to contacts${sequenceId ? `, ${r.enrolled} added to the sequence` : ""}`); },
    onError: fail,
  });
  const skip = useMutation({ mutationFn: () => api(`/v1/workspaces/${ws}/referrals/skip`, { body: { ids } }), onSuccess: done, onError: fail });
  const busy = approve.isPending || skip.isPending;

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 p-4 border-b border-ink-100">
        <select className="input sm:w-72" value={sequenceId} onChange={(e) => setSequenceId(e.target.value)} aria-label="Sequence to add them to">
          <option value="">Save to contacts only</option>
          {sequences.data?.map((s) => <option key={s.id} value={s.id}>Add to: {s.name}</option>)}
        </select>
        <button className="btn-primary" disabled={!ids.length || busy} onClick={() => approve.mutate()}>Approve{ids.length ? ` (${ids.length})` : ""}</button>
        <button className="btn-secondary" disabled={!ids.length || busy} onClick={() => skip.mutate()}>Skip</button>
        <button className="btn-secondary ml-auto" disabled={scan.isPending} onClick={() => scan.mutate()}><RefreshCw size={15} /> {scan.isPending ? "Checking…" : "Check past replies"}</button>
      </div>
      {list.isLoading ? <Spinner /> : !rows.length ? <Empty icon={<Mail size={20} />} title="Nobody waiting" text="When an automatic reply names another person, they appear here for you to approve." /> : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr>
              <th className="th w-8"><input type="checkbox" aria-label="Select all" checked={ids.length === rows.length} onChange={(e) => setPicked(e.target.checked ? rows.map((r) => r.id) : [])} /></th>
              <th className="th">New person</th><th className="th">Phone</th><th className="th">Company</th><th className="th">Why</th><th className="th">Named by</th><th className="th">What the reply said</th><th className="th">Found</th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="td"><input type="checkbox" aria-label={`Select ${r.email}`} checked={ids.includes(r.id)} onChange={(e) => setPicked(e.target.checked ? [...ids, r.id] : ids.filter((x) => x !== r.id))} /></td>
                  <td className="td"><div className="font-medium">{`${r.firstName} ${r.lastName}`.trim() || "No name found"}</div><div className="text-sm text-ink-500">{r.email}</div></td>
                  <td className="td whitespace-nowrap text-sm">{r.phone || "—"}</td>
                  <td className="td text-sm">{r.companyName || "—"}</td>
                  <td className="td"><span className="chip bg-ink-100 text-ink-600 whitespace-nowrap">{r.reason === "left" ? "Replacement" : "Covering"}</span></td>
                  <td className="td"><div>{`${r.sourceFirstName ?? ""} ${r.sourceLastName ?? ""}`.trim() || r.sourceEmail || "—"}</div></td>
                  <td className="td text-sm text-ink-600 max-w-md"><div className="line-clamp-3" title={r.snippet}>{r.snippet}</div></td>
                  <td className="td whitespace-nowrap text-sm">{fmtDate(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
