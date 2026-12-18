import * as React from "react";
import * as ReactDOM from "react-dom";
import * as SDK from "azure-devops-extension-sdk";
import { getProject, listFields, listWorkItemTypes, TeamLite } from "../../../src/shared/ado";
import { projectAdminStatus } from "../../../src/shared/presetAccess";
import { approverNames, modeText, newRuleId, ruleErrors, sentence } from "../core/logic";
import { ApprovalMode, ApprovalRule, ApprovalSettings, Approver } from "../core/types";
import { listTeams, searchPeople } from "../data/people";
import { ConflictError, loadSettings, saveSettings } from "../data/stores";
import { errText } from "../ui";
import "../ui.css";

/** Project settings › Approvals: the rules, and options for all rules. */

interface Ctx { projectId: string; projectName: string; canEdit: boolean; adminUnknown: boolean; types: string[]; teams: TeamLite[] }

const MODES: [ApprovalMode, string][] = [["any", "Any 1"], ["all", "All"], ["atLeast", "At least…"]];
const blankRule = (rules: ApprovalRule[], type: string): ApprovalRule =>
  ({ id: newRuleId(rules), on: true, workItemType: type, toState: "", approvers: [], mode: "any", atLeast: 2, block: true, resetOnEdit: true });

const stateCache = new Map<string, Promise<string[]>>();
function statesOf(project: string, type: string): Promise<string[]> {
  if (!stateCache.has(type)) stateCache.set(type, listFields(project, type).then(fs => fs.find(f => f.referenceName === "System.State")?.allowedValues ?? []).catch(() => []));
  return stateCache.get(type)!;
}

function PeoplePicker({ ctx, onPick, taken }: { ctx: Ctx; onPick: (a: Approver) => void; taken: Approver[] }) {
  const [q, setQ] = React.useState("");
  const [hits, setHits] = React.useState<Approver[]>([]);
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return; }
    let live = true;
    const t = window.setTimeout(() => searchPeople(ctx.projectId, q).then(h => { if (live) { setHits(h); setOpen(true); } }).catch(() => undefined), 300);
    return () => { live = false; window.clearTimeout(t); };
  }, [q, ctx.projectId]);
  const isTaken = (a: Approver) => taken.some(t => t.kind === a.kind && (t.id ? t.id === a.id : t.name === a.name));
  return (
    <div style={{ position: "relative" }} className="grow">
      <input className="inp" placeholder="Search a person by name or email" aria-label="Add a person as approver" value={q}
        onChange={e => setQ(e.target.value)} onFocus={() => setOpen(true)} onBlur={() => window.setTimeout(() => setOpen(false), 200)} />
      {open && hits.length > 0 && <div className="menu" role="listbox">
        {hits.filter(h => !isTaken(h)).map(h => <button key={h.id || h.unique || h.name} type="button" role="option" aria-selected={false} onClick={() => { onPick(h); setQ(""); setHits([]); }}>
          {h.name}{h.unique ? <span className="muted small"> · {h.unique}</span> : null}</button>)}
      </div>}
    </div>
  );
}

function Editor({ ctx, rule, all, onSave, onCancel }: { ctx: Ctx; rule: ApprovalRule; all: ApprovalRule[]; onSave: (r: ApprovalRule) => Promise<void>; onCancel: () => void }) {
  const [d, setD] = React.useState(rule);
  const [states, setStates] = React.useState<string[] | null>(null);
  const [errs, setErrs] = React.useState<string[]>([]);
  const [saving, setSaving] = React.useState(false);
  const upd = (o: Partial<ApprovalRule>) => { setD(x => ({ ...x, ...o })); setErrs([]); };
  React.useEffect(() => {
    let live = true; setStates(null);
    if (d.workItemType) statesOf(ctx.projectName, d.workItemType).then(s => { if (live) setStates(s); });
    return () => { live = false; };
  }, [d.workItemType, ctx.projectName]);
  const taken = (a: Approver) => d.approvers.some(x => x.kind === a.kind && (x.id ? x.id === a.id : x.name === a.name));
  const save = async () => {
    const e = ruleErrors(d, all);
    if (e.length) { setErrs(e); return; }
    setSaving(true);
    try { await onSave(d); } finally { setSaving(false); }
  };
  return (
    <section className="card col" style={{ padding: 18, gap: 14, borderColor: "#0078d4" }} aria-label="Rule editor">
      <h2 style={{ fontSize: 16 }}>{all.some(r => r.id === rule.id) ? "Edit rule" : "New rule"}</h2>
      <div className="row" style={{ alignItems: "flex-start" }}>
        <label className="col grow" style={{ minWidth: 150 }}><span className="lbl">Work item type</span>
          <select className="inp" value={d.workItemType} onChange={e => upd({ workItemType: e.target.value, toState: "" })}>
            <option value="">Choose…</option>{ctx.types.map(t => <option key={t} value={t}>{t}</option>)}
          </select></label>
        <label className="col grow" style={{ minWidth: 150 }}><span className="lbl">When it moves to state</span>
          {states && states.length ? <select className="inp" value={d.toState} onChange={e => upd({ toState: e.target.value })}>
            <option value="">Choose…</option>{states.map(s => <option key={s} value={s}>{s}</option>)}
          </select> : <input className="inp" value={d.toState} placeholder={d.workItemType && states === null ? "Loading states…" : "State name, e.g. Active"} onChange={e => upd({ toState: e.target.value })} />}
        </label>
      </div>
      <div className="col" style={{ gap: 6 }}>
        <span className="lbl">Approvers (teams or people)</span>
        <div className="row" style={{ gap: 6 }}>
          {d.approvers.length === 0 && <span className="muted small">No approvers yet.</span>}
          {d.approvers.map(a => <span key={`${a.kind}:${a.id || a.name}`} className="pill">{a.kind === "team" ? "Team: " : ""}{a.name}
            <button type="button" aria-label={`Remove ${a.name}`} onClick={() => upd({ approvers: d.approvers.filter(x => x !== a) })}>×</button></span>)}
        </div>
        <div className="row" style={{ alignItems: "flex-start" }}>
          <select className="inp" style={{ maxWidth: 240 }} value="" aria-label="Add a team as approver" onChange={e => {
            const t = ctx.teams.find(x => x.id === e.target.value);
            if (t && !taken({ kind: "team", id: t.id, name: t.name })) upd({ approvers: [...d.approvers, { kind: "team", id: t.id, name: t.name }] });
          }}><option value="">+ Add a team…</option>{ctx.teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          <PeoplePicker ctx={ctx} taken={d.approvers} onPick={a => { if (!taken(a)) upd({ approvers: [...d.approvers, a] }); }} />
        </div>
        <span className="muted small">Every member of a team can approve. Azure DevOps security groups are not supported yet: use a team.</span>
      </div>
      <div className="col" style={{ gap: 6 }}>
        <span className="lbl">How many must approve</span>
        <div className="row" style={{ gap: 6 }}>
          {MODES.map(([m, l]) => <button key={m} type="button" className="btn seg" aria-pressed={d.mode === m} onClick={() => upd({ mode: m })}>{l}</button>)}
          {d.mode === "atLeast" && <input className="inp" type="number" min={1} style={{ width: 80 }} aria-label="At least how many" value={d.atLeast} onChange={e => upd({ atLeast: Number(e.target.value) })} />}
        </div>
      </div>
      <label className="row"><input type="checkbox" checked={d.block} onChange={() => upd({ block: !d.block })} style={{ width: 18, height: 18 }} />Block saving the state change until approved</label>
      <label className="row"><input type="checkbox" checked={d.resetOnEdit} onChange={() => upd({ resetOnEdit: !d.resetOnEdit })} style={{ width: 18, height: 18 }} />Ask again if Title or Description change after approval</label>
      <div style={{ background: "#f3f2f1", borderRadius: 4, padding: "10px 12px", lineHeight: 1.5 }}><div className="lbl">In plain words</div>{sentence(d)}</div>
      {errs.length > 0 && <div className="msg err" role="alert">{errs.map(e => <div key={e}>{e}</div>)}</div>}
      <div className="row"><button type="button" className="btn pri" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save rule"}</button><button type="button" className="btn" onClick={onCancel}>Cancel</button></div>
    </section>
  );
}

function SettingsPage() {
  const [ctx, setCtx] = React.useState<Ctx>();
  const [s, setS] = React.useState<ApprovalSettings>();
  const [etag, setEtag] = React.useState(-1);
  const [edit, setEdit] = React.useState<ApprovalRule>();
  const [error, setError] = React.useState("");
  const [msg, setMsg] = React.useState<{ kind: "ok" | "err"; text: string }>();

  React.useEffect(() => {
    (async () => {
      const p = await getProject();
      const [admin, loaded, types, teams] = await Promise.all([projectAdminStatus(p.id), loadSettings(p.id), listWorkItemTypes(p.name), listTeams(p.id)]);
      setCtx({ projectId: p.id, projectName: p.name, canEdit: admin !== "no", adminUnknown: admin === "unknown", types, teams });
      setS(loaded.settings); setEtag(loaded.etag);
    })().catch(e => setError(errText(e)));
  }, []);

  if (error) return <div style={{ padding: 24 }}><div className="msg err" role="alert">Approvals settings could not load: {error}</div></div>;
  if (!ctx || !s) return <div style={{ padding: 24 }} className="muted">Loading…</div>;

  const persist = async (next: ApprovalSettings, done: string) => {
    setMsg(undefined);
    try { setEtag(await saveSettings(ctx.projectId, next, etag)); setS(next); setMsg({ kind: "ok", text: done }); return true; }
    catch (e) { setMsg({ kind: "err", text: e instanceof ConflictError ? e.message : `Not saved: ${errText(e)}` }); return false; }
  };
  const saveRule = async (r: ApprovalRule) => {
    const exists = s.rules.some(x => x.id === r.id);
    if (await persist({ ...s, rules: exists ? s.rules.map(x => x.id === r.id ? r : x) : [...s.rules, r] }, "Rule saved.")) setEdit(undefined);
  };
  const ro = !ctx.canEdit;

  return (
    <div style={{ padding: "20px 24px", maxWidth: 1240 }} className="col">
      <div className="row" style={{ alignItems: "flex-start" }}>
        <div className="grow" style={{ minWidth: 260 }}><h1>Approvals</h1>
          <div className="muted" style={{ marginTop: 4 }}>Require sign-off before a work item moves to a state. Works with any work item type.</div></div>
        {!ro && <button type="button" className="btn pri" onClick={() => setEdit(blankRule(s.rules, ctx.types.includes("Feature") ? "Feature" : ctx.types[0] ?? ""))}>+ New rule</button>}
      </div>
      {ro && <div className="msg info" style={{ marginTop: 12 }}>Only project administrators can change approval rules. You can see them here.</div>}
      {ctx.adminUnknown && <div className="msg warn" style={{ marginTop: 12 }}>Your permissions could not be checked, so editing is allowed. Saving fails if you are not allowed to change settings.</div>}
      {msg && <div className={`msg ${msg.kind}`} role={msg.kind === "err" ? "alert" : "status"} style={{ marginTop: 12 }}>{msg.text}</div>}

      <div className="row" style={{ alignItems: "flex-start", gap: 20, marginTop: 16 }}>
        <div className="card" style={{ flex: "3 1 520px", minWidth: 0, overflowX: "auto" }}>
          {s.rules.length === 0 ? <div className="muted" style={{ padding: 32, textAlign: "center" }}>No rules yet. {ro ? "" : "Press New rule to add the first one."}</div> :
            <table className="list" style={{ minWidth: 600 }}>
              <thead><tr><th>On</th><th>When</th><th>Approvers</th><th>Needs</th><th /></tr></thead>
              <tbody>{s.rules.map(r => (
                <tr key={r.id} style={{ background: edit?.id === r.id ? "#eff6fc" : undefined }}>
                  <td><button type="button" role="switch" className="switch" aria-checked={r.on} aria-label={`Rule ${r.workItemType} to ${r.toState} on`} disabled={ro}
                    onClick={() => {
                      const next = { ...r, on: !r.on };
                      const e = next.on ? ruleErrors(next, s.rules) : [];
                      if (e.length) { setMsg({ kind: "err", text: e.join(" ") }); return; }
                      persist({ ...s, rules: s.rules.map(x => x.id === r.id ? next : x) }, next.on ? "Rule turned on." : "Rule turned off.");
                    }} /></td>
                  <td><b>{r.workItemType}</b> → {r.toState}{!r.block && <div className="muted small">Warning only</div>}</td>
                  <td>{approverNames(r.approvers)}</td>
                  <td>{modeText(r).replace(/ of$/, "")}</td>
                  <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{!ro && <span className="row" style={{ justifyContent: "flex-end", flexWrap: "nowrap" }}>
                    <button type="button" className="btn" onClick={() => setEdit(r)}>Edit</button>
                    <button type="button" className="btn bad" aria-label={`Delete rule ${r.workItemType} to ${r.toState}`} onClick={() => {
                      if (window.confirm(`Delete the rule "${r.workItemType} → ${r.toState}"? Open requests for it are no longer shown.`)) persist({ ...s, rules: s.rules.filter(x => x.id !== r.id) }, "Rule deleted.").then(ok => { if (ok && edit?.id === r.id) setEdit(undefined); });
                    }}>Delete</button></span>}</td>
                </tr>))}
              </tbody>
            </table>}
        </div>
        <div className="col" style={{ flex: "2 1 380px", minWidth: 0, gap: 16 }}>
          {edit ? <Editor key={edit.id} ctx={ctx} rule={edit} all={s.rules} onSave={saveRule} onCancel={() => setEdit(undefined)} />
            : !ro && <section className="card muted" style={{ padding: 18, borderStyle: "dashed", lineHeight: 1.5 }}>Pick <b>Edit</b> on a rule, or <b>New rule</b>, to choose who must approve.</section>}
          <section className="card col" style={{ padding: 18, gap: 10 }}>
            <h2>For all rules</h2>
            <label className="row"><input type="checkbox" disabled={ro} checked={s.mention} onChange={() => persist({ ...s, mention: !s.mention }, "Saved.")} style={{ width: 18, height: 18 }} />Notify people by @mention in the Discussion (Azure DevOps emails them)</label>
            <label className="row"><input type="checkbox" disabled={ro} checked={s.tag} onChange={() => persist({ ...s, tag: !s.tag }, "Saved.")} style={{ width: 18, height: 18 }} />Keep an “Approval: …” tag on work items, for queries and boards</label>
          </section>
        </div>
      </div>
    </div>
  );
}

async function main() {
  await SDK.init({ loaded: false, applyTheme: false });
  await SDK.ready();
  ReactDOM.render(<SettingsPage />, document.getElementById("root"));
  await SDK.notifyLoadSucceeded();
}
main();
