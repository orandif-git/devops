import * as React from "react";
import * as ReactDOM from "react-dom";
import * as SDK from "azure-devops-extension-sdk";
import { IWorkItemFormService } from "azure-devops-extension-api/WorkItemTracking/WorkItemTrackingServices";
import { getFormService, getProject } from "../../../src/shared/ado";
import { cancelComment, canVote, contentHash, decisionComment, evaluate, Evaluation, modeText, approverNames, requestComment, rulesFor, samePerson, withApprovalTag } from "../core/logic";
import { ApprovalDoc, ApprovalRequest, ApprovalRule, ApprovalSettings, Person } from "../core/types";
import { cancelRequest, castVote, startRequest, WorkItemInfo } from "../data/actions";
import { expandApprovers, me } from "../data/people";
import { loadRequests, loadSettings } from "../data/stores";
import { ago, Avatar, errText, MemberChip, StatusChip } from "../ui";
import "../ui.css";

/** The Approvals section on the work item form. */

interface Form { id: number; isNew: boolean; type: string; state: string; origState: string; title: string; tags: string; hash: string }
interface RuleView { rule: ApprovalRule; members: Person[]; failed: string[]; req?: ApprovalRequest; ev: Evaluation }
interface Loaded { form: Form; settings: ApprovalSettings; views: RuleView[]; projectId: string }

const lc = (s: string) => s.trim().toLowerCase();
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function readForm(svc: IWorkItemFormService): Promise<Form> {
  const v = await svc.getFieldValues(["System.WorkItemType", "System.State", "System.Title", "System.Description", "System.Tags"]) as Record<string, unknown>;
  const isNew = await svc.isNew();
  return {
    id: isNew ? 0 : Number(await svc.getId()), isNew, type: String(v["System.WorkItemType"] ?? ""), state: String(v["System.State"] ?? ""),
    origState: isNew ? "" : String(await svc.getFieldValue("System.State", { returnOriginalValue: true }) ?? ""),
    title: String(v["System.Title"] ?? ""), tags: String(v["System.Tags"] ?? ""), hash: contentHash(v["System.Title"], v["System.Description"]),
  };
}

async function load(): Promise<Loaded> {
  const projectId = (await getProject()).id;
  const svc = await getFormService();
  const [form, { settings }] = await Promise.all([readForm(svc), loadSettings(projectId)]);
  const rules = rulesFor(settings, form.type);
  const doc: ApprovalDoc | undefined = form.id && rules.length ? await loadRequests(projectId, form.id) : undefined;
  const views: RuleView[] = [];
  for (const rule of rules) {
    const { people, failed } = await expandApprovers(projectId, rule.approvers);
    const req = doc?.requests[rule.id];
    views.push({ rule, members: people, failed, req, ev: evaluate(rule, people, req, form.hash) });
  }
  return { form, settings, views, projectId };
}

/** Save the form; our own blocking check may still be clearing its message, so try again a few times. */
async function saveForm(svc: IWorkItemFormService): Promise<string | null> {
  let last: unknown;
  for (let i = 0; i < 4; i++) {
    try { await svc.save(); return null; } catch (e) { last = e; await sleep(600 * (i + 1)); }
  }
  return errText(last);
}

function Panel() {
  const [data, setData] = React.useState<Loaded>();
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState<Record<string, string>>({});
  const [noteErr, setNoteErr] = React.useState("");
  const [msg, setMsg] = React.useState<{ kind: "ok" | "err" | "info"; text: string }>();
  const user = me();

  const reload = React.useCallback(() => { load().then(d => { setData(d); setError(""); }).catch(e => setError(errText(e))); }, []);
  React.useEffect(() => {
    formEvents = kind => { if (kind === "loaded") setMsg(undefined); reload(); };
    reload();
    return () => { formEvents = undefined; };
  }, [reload]);
  React.useEffect(() => { SDK.resize(); });

  if (error) return <div className="msg err" role="alert">Approvals could not load: {error}</div>;
  if (!data) return <div className="muted small">Loading approvals…</div>;
  const { form, settings, views, projectId } = data;
  if (!views.length) return <div className="muted small">No approval rule is on for {form.type || "this type"}. Project administrators set them up in Project settings › Approvals.</div>;

  const wi: WorkItemInfo = { id: form.id, title: form.title, type: form.type, hash: form.hash };

  const act = async (what: () => Promise<{ text: string; fields: Record<string, string> }>) => {
    setBusy(true); setMsg(undefined);
    try {
      const { text, fields } = await what();
      const svc = await getFormService();
      for (const [f, v] of Object.entries(fields)) await svc.setFieldValue(f, v);
      const failed = await saveForm(svc);
      setMsg(failed ? { kind: "info", text: `${text} The work item could not be saved yet (${failed}). Save it to post the comment${settings.mention ? " and notify people" : ""}.` } : { kind: "ok", text });
    } catch (e) { setMsg({ kind: "err", text: errText(e) }); }
    finally { setBusy(false); reload(); }
  };
  const tagged = (fields: Record<string, string>, status: Evaluation["status"] | null) =>
    settings.tag ? { ...fields, "System.Tags": withApprovalTag(form.tags, status) } : fields;

  const request = (v: RuleView) => act(async () => {
    await startRequest(projectId, wi, v.rule, user);
    const fields: Record<string, string> = { "System.History": requestComment(v.rule, v.members, settings.mention) };
    let back = "";
    if (lc(form.state) === lc(v.rule.toState) && form.origState && lc(form.origState) !== lc(form.state)) { fields["System.State"] = form.origState; back = ` State was put back to ${form.origState} until it is approved.`; }
    return { text: `Approval requested.${settings.mention ? " Approvers were notified." : ""}${back}`, fields: tagged(fields, "pending") };
  });
  const cancel = (v: RuleView) => act(async () => {
    await cancelRequest(projectId, form.id, v.rule.id);
    return { text: "Request cancelled.", fields: tagged({ "System.History": cancelComment(v.rule) }, null) };
  });
  const vote = (v: RuleView, decision: "approved" | "rejected") => {
    const text = note[v.rule.id] ?? "";
    if (decision === "rejected" && !text.trim()) { setNoteErr(v.rule.id); return; }
    setNoteErr("");
    return act(async () => {
      const doc = await castVote(projectId, wi, v.rule.id, user, decision, text);
      const ev = evaluate(v.rule, v.members, doc.requests[v.rule.id], form.hash);
      setNote(n => ({ ...n, [v.rule.id]: "" }));
      return {
        text: decision === "approved" ? (ev.status === "approved" ? "Approved. It can now move on." : "Your approval is recorded. More approvals are needed.") : "Rejected. The requester was told why.",
        fields: tagged({ "System.History": decisionComment(v.rule, decision, text, v.req!.requester, settings.mention, ev.status) }, ev.status),
      };
    });
  };

  return (
    <div className="col" style={{ gap: 14, padding: "2px 2px 8px" }}>
      {msg && <div className={`msg ${msg.kind}`} role={msg.kind === "err" ? "alert" : "status"}>{msg.text}</div>}
      {views.map(v => {
        const { rule, ev, req } = v;
        const moving = !form.isNew && lc(form.state) === lc(rule.toState) && lc(form.origState) !== lc(rule.toState);
        const mine = !!req && samePerson(req.requester, user);
        const canRequest = !form.isNew && (ev.status === "none" || ev.status === "rejected" || ev.status === "changed");
        const voting = canVote(ev, user);
        const approver = v.members.some(m => samePerson(m, user));
        return (
          <section key={rule.id} className="col" style={{ gap: 10 }} aria-label={`Approval for moving to ${rule.toState}`}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <div>Needed to move to <b>{rule.toState}</b> · {modeText(rule)} {approverNames(rule.approvers)}</div>
              <StatusChip status={ev.status} />
            </div>
            {moving && ev.status !== "approved" && <div className={`msg ${rule.block ? "err" : "warn"}`} role="alert">
              {rule.block ? `This change can't be saved until it is approved.` : `Moving to ${rule.toState} should be approved first.`}{canRequest ? " Request approval below." : ""}</div>}
            {v.failed.length > 0 && <div className="msg warn">Could not read the members of {v.failed.join(", ")}.</div>}
            {!v.members.length && !v.failed.length && <div className="msg warn">This rule has no approvers. Ask a project administrator to add some.</div>}
            <div className="col" style={{ gap: 6 }}>
              {ev.members.map(m => (
                <div key={m.person.id || m.person.name} className="row" style={{ flexWrap: "nowrap" }}>
                  <Avatar name={m.person.name} />
                  <span className="grow">{m.person.name}{m.vote?.comment ? <span className="muted small"> · “{m.vote.comment}”</span> : null}</span>
                  <MemberChip state={m.state} />
                </div>
              ))}
            </div>
            {req && <div className="muted small">Requested by {req.requester.name} {ago(req.at)}{ev.status === "approved" ? ` · ${ev.approvedCount} of ${ev.needed} approved` : ev.status === "pending" ? ` · ${ev.approvedCount} of ${ev.needed} approvals` : ""}</div>}
            {ev.status === "changed" && <div className="msg warn">Title or Description changed after it was approved. Request approval again.</div>}
            {ev.rejection && <div className="msg err">Rejected by {ev.rejection.name}{ev.rejection.comment ? `: “${ev.rejection.comment}”` : ""}</div>}
            {form.isNew && <div className="muted small">Save the work item first, then request approval.</div>}
            {voting && (
              <div className="col" style={{ gap: 6 }}>
                <label className="col"><span className="lbl">Comment (needed to reject)</span>
                  <textarea className="inp" rows={2} value={note[rule.id] ?? ""} onChange={e => { const t = e.target.value; setNote(n => ({ ...n, [rule.id]: t })); setNoteErr(""); }} /></label>
                {noteErr === rule.id && <div className="small" role="alert" style={{ color: "#a4262c" }}>Add a reason so the requester knows what to fix.</div>}
                <div className="row"><button type="button" className="btn ok" disabled={busy} onClick={() => vote(v, "approved")}>Approve</button><button type="button" className="btn bad" disabled={busy} onClick={() => vote(v, "rejected")}>Reject</button></div>
              </div>
            )}
            <div className="row">
              {canRequest && <button type="button" className="btn pri" disabled={busy} onClick={() => request(v)}>{ev.status === "none" ? "Request approval" : "Request again"}</button>}
              {ev.status === "pending" && mine && <button type="button" className="btn" disabled={busy} onClick={() => cancel(v)}>Cancel request</button>}
              {ev.status === "pending" && !voting && approver && <span className="muted small">You have voted. Waiting for the others.</span>}
            </div>
            {rule.resetOnEdit && ev.status === "approved" && <div className="muted small">Changing the Title or Description sends it back for approval.</div>}
          </section>
        );
      })}
    </div>
  );
}

/** Form events arrive from the host; the panel listens once it is on screen. */
let formEvents: ((kind: "loaded" | "changed") => void) | undefined;

async function main() {
  await SDK.init({ loaded: false, applyTheme: false });
  await SDK.ready();
  // register first, so no form event is missed while the panel starts
  SDK.register(SDK.getContributionId(), () => ({
    onLoaded: () => formEvents?.("loaded"),
    onFieldChanged: (a: { changedFields?: Record<string, unknown> }) => { if (Object.keys(a?.changedFields ?? {}).some(f => /^System\.(State|Title|Description|Tags)$/.test(f))) formEvents?.("changed"); },
    onSaved: () => formEvents?.("changed"),
    onReset: () => formEvents?.("changed"),
    onRefreshed: () => formEvents?.("loaded"),
  }));
  ReactDOM.render(<Panel />, document.getElementById("root"));
  await SDK.notifyLoadSucceeded();
}
main();
