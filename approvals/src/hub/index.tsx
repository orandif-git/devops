import * as React from "react";
import * as ReactDOM from "react-dom";
import * as SDK from "azure-devops-extension-sdk";
import { getProject, openWorkItemForm } from "../../../src/shared/ado";
import { canVote, contentHash, decisionComment, evaluate, Evaluation, samePerson, withApprovalTag } from "../core/logic";
import { ApprovalRequest, ApprovalRule, ApprovalSettings, Person } from "../core/types";
import { castVote } from "../data/actions";
import { expandApprovers, me } from "../data/people";
import { getWorkItems, patchWorkItem } from "../data/rest";
import { listRequests, loadSettings } from "../data/stores";
import { ago, errText, StatusChip } from "../ui";
import "../ui.css";

/** My Approvals: what waits for me, what I asked for, and what I decided. */

interface Item {
  key: string; workItemId: number; title: string; type: string; state: string; tags: string; hash: string;
  rule: ApprovalRule; req: ApprovalRequest; members: Person[]; ev: Evaluation;
}
type Tab = "waiting" | "requested" | "decided";

async function loadAll(projectId: string): Promise<{ settings: ApprovalSettings; items: Item[]; missing: number }> {
  const [{ settings }, docs] = await Promise.all([loadSettings(projectId), listRequests(projectId)]);
  const pairs = docs.flatMap(d => Object.values(d.requests ?? {}).map(req => ({ id: d.workItemId, req, rule: settings.rules.find(r => r.id === req.ruleId) })))
    .filter((p): p is { id: number; req: ApprovalRequest; rule: ApprovalRule } => !!p.rule);
  const ids = Array.from(new Set(pairs.map(p => p.id)));
  const wis = new Map((await getWorkItems(ids, ["System.Title", "System.Description", "System.WorkItemType", "System.State", "System.Tags"])).map(w => [w.id, w.fields]));
  const items: Item[] = [];
  for (const p of pairs) {
    const f = wis.get(p.id);
    if (!f) continue;                                          // deleted or not readable
    const members = (await expandApprovers(projectId, p.rule.approvers)).people;
    const hash = contentHash(f["System.Title"], f["System.Description"]);
    items.push({
      key: `${p.id}-${p.rule.id}`, workItemId: p.id, title: String(f["System.Title"] ?? p.req.title), type: String(f["System.WorkItemType"] ?? p.req.workItemType),
      state: String(f["System.State"] ?? ""), tags: String(f["System.Tags"] ?? ""), hash, rule: p.rule, req: p.req, members, ev: evaluate(p.rule, members, p.req, hash),
    });
  }
  return { settings, items, missing: ids.length - wis.size };
}

const myVote = (it: Item, user: Person) => [...it.req.votes].reverse().find(v => samePerson({ id: v.userId, unique: v.unique }, user));

function Hub() {
  const user = me();
  const [projectId, setProjectId] = React.useState("");
  const [data, setData] = React.useState<{ settings: ApprovalSettings; items: Item[]; missing: number }>();
  const [error, setError] = React.useState("");
  const [tab, setTab] = React.useState<Tab>("waiting");
  const [busy, setBusy] = React.useState("");
  const [rejecting, setRejecting] = React.useState<{ key: string; text: string; err: boolean }>();
  const [msg, setMsg] = React.useState<{ kind: "ok" | "err"; text: string }>();

  const reload = React.useCallback(async () => {
    try { const p = projectId || (await getProject()).id; setProjectId(p); setData(await loadAll(p)); setError(""); }
    catch (e) { setError(errText(e)); }
  }, [projectId]);
  React.useEffect(() => { reload(); }, []);                       // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div style={{ padding: 24 }}><div className="msg err" role="alert">My Approvals could not load: {error}</div></div>;
  if (!data) return <div style={{ padding: 24 }} className="muted">Loading…</div>;

  const waiting = data.items.filter(it => canVote(it.ev, user)).sort((a, b) => a.req.at.localeCompare(b.req.at));
  const requested = data.items.filter(it => samePerson(it.req.requester, user)).sort((a, b) => b.req.at.localeCompare(a.req.at));
  const decided = data.items.filter(it => myVote(it, user)).sort((a, b) => myVote(b, user)!.at.localeCompare(myVote(a, user)!.at)).slice(0, 50);
  const rows = tab === "waiting" ? waiting : tab === "requested" ? requested : decided;

  const decide = async (it: Item, decision: "approved" | "rejected", note: string) => {
    setBusy(it.key); setMsg(undefined);
    try {
      const doc = await castVote(projectId, { id: it.workItemId, title: it.title, type: it.type, hash: it.hash }, it.rule.id, user, decision, note);
      const ev = evaluate(it.rule, it.members, doc.requests[it.rule.id], it.hash);
      const fields: Record<string, string> = { "System.History": decisionComment(it.rule, decision, note, it.req.requester, data.settings.mention, ev.status) };
      if (data.settings.tag) fields["System.Tags"] = withApprovalTag(it.tags, ev.status);
      let posted = true;
      try { await patchWorkItem(it.workItemId, fields); } catch (e) { posted = false; console.warn("[Approvals] comment not posted", e); }
      setMsg({ kind: "ok", text: `${decision === "approved" ? "Approved" : "Rejected"} ${it.type} ${it.workItemId}.${posted ? "" : " Your decision is saved, but the comment could not be added to the work item."}` });
      setRejecting(undefined);
      await reload();
    } catch (e) { setMsg({ kind: "err", text: errText(e) }); }
    finally { setBusy(""); }
  };

  const TABS: [Tab, string][] = [["waiting", `Waiting for me (${waiting.length})`], ["requested", `I requested (${requested.length})`], ["decided", "Recently decided"]];
  return (
    <div style={{ padding: "20px 24px", maxWidth: 1240 }} className="col">
      <div className="row" style={{ alignItems: "baseline", gap: 12 }}>
        <h1>My Approvals</h1><span className="muted">Signed in as {user.name}</span>
        <span className="grow" />
        <button type="button" className="btn" onClick={() => { setData(undefined); reload(); }}>Refresh</button>
      </div>
      {msg && <div className={`msg ${msg.kind}`} role={msg.kind === "err" ? "alert" : "status"} style={{ marginTop: 12 }}>{msg.text}</div>}
      <div className="tabs" role="tablist" style={{ marginTop: 12 }}>
        {TABS.map(([k, l]) => <button key={k} type="button" role="tab" className="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      <div className="card" style={{ marginTop: 12, overflowX: "auto" }}>
        {rows.length === 0 ? <div className="muted" style={{ padding: 32, textAlign: "center" }}>{tab === "waiting" ? "Nothing waits for you. You're all caught up." : tab === "requested" ? "You have not requested any approvals." : "You have not decided any approvals yet."}</div> :
          <table className="list" style={{ minWidth: 820 }}>
            <thead><tr><th>ID</th><th>Title</th><th>Moving to</th><th>{tab === "requested" ? "Approvers" : "Requested by"}</th><th>{tab === "decided" ? "Decided" : "Requested"}</th><th>Status</th><th style={{ textAlign: "right" }}>Actions</th></tr></thead>
            <tbody>
              {rows.map(it => {
                const mv = myVote(it, user);
                return (
                  <React.Fragment key={it.key}>
                    <tr>
                      <td style={{ whiteSpace: "nowrap" }}>{it.workItemId}</td>
                      <td><button type="button" className="btn link" onClick={() => openWorkItemForm(it.workItemId)}>{it.title}</button><div className="muted small">{it.type} · {it.state}</div></td>
                      <td>{it.rule.toState}</td>
                      <td>{tab === "requested" ? it.rule.approvers.map(a => a.name).join(", ") : it.req.requester.name}</td>
                      <td className="muted">{ago(tab === "decided" && mv ? mv.at : it.req.at)}</td>
                      <td><StatusChip status={it.ev.status} /></td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        {tab === "waiting" ? <span className="row" style={{ justifyContent: "flex-end", flexWrap: "nowrap" }}>
                          <button type="button" className="btn ok" disabled={!!busy} onClick={() => decide(it, "approved", "")} aria-label={`Approve ${it.title}`}>Approve</button>
                          <button type="button" className="btn bad" disabled={!!busy} onClick={() => setRejecting({ key: it.key, text: "", err: false })} aria-label={`Reject ${it.title}`}>Reject</button>
                        </span> : <button type="button" className="btn" onClick={() => openWorkItemForm(it.workItemId)}>Open</button>}
                      </td>
                    </tr>
                    {rejecting?.key === it.key && <tr><td colSpan={7} style={{ background: "#faf9f8" }}>
                      <div className="row" style={{ alignItems: "flex-end" }}>
                        <label className="col grow"><span className="lbl">Why are you rejecting it?</span>
                          <input className="inp" autoFocus value={rejecting.text} onChange={e => setRejecting({ ...rejecting, text: e.target.value, err: false })} /></label>
                        <button type="button" className="btn bad" disabled={!!busy} onClick={() => rejecting.text.trim() ? decide(it, "rejected", rejecting.text) : setRejecting({ ...rejecting, err: true })}>Reject</button>
                        <button type="button" className="btn" onClick={() => setRejecting(undefined)}>Cancel</button>
                      </div>
                      {rejecting.err && <div className="small" role="alert" style={{ color: "#a4262c", marginTop: 4 }}>Add a reason so the requester knows what to fix.</div>}
                    </td></tr>}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>}
      </div>
      <div className="muted small" style={{ marginTop: 10 }}>Approvers are told by an @mention in the work item's Discussion, which Azure DevOps sends by email.</div>
    </div>
  );
}

async function main() {
  await SDK.init({ loaded: false, applyTheme: false });
  await SDK.ready();
  ReactDOM.render(<Hub />, document.getElementById("root"));
  await SDK.notifyLoadSucceeded();
}
main();
