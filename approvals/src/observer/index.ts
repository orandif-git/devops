import * as SDK from "azure-devops-extension-sdk";
import { getFormService, getProject } from "../../../src/shared/ado";
import { checkMove, contentHash, evaluate, rulesFor } from "../core/logic";
import { ApprovalRule, ApprovalSettings } from "../core/types";
import { expandApprovers } from "../data/people";
import { loadRequests, loadSettings } from "../data/stores";

/**
 * Runs invisibly on every work item form. When the State is moved into a state that needs approval and the approval
 * is not there, saving is blocked with a message (rules set to "warn only" are left to the Approvals section).
 */
let projectId = "";
let settings: ApprovalSettings | undefined;
let weSetError = false;
let running = false;
let again = false;

async function check() {
  if (running) { again = true; return; }
  running = true;
  try {
    if (!projectId) projectId = (await getProject()).id;
    if (!settings) settings = (await loadSettings(projectId)).settings;
    const svc = await getFormService();
    const v = await svc.getFieldValues(["System.WorkItemType", "System.State", "System.Title", "System.Description"]) as Record<string, unknown>;
    const type = String(v["System.WorkItemType"] ?? "");
    const clear = async () => { if (weSetError) { await svc.clearError(); weSetError = false; } };
    if (!rulesFor(settings, type).length) return clear();
    const isNew = await svc.isNew();
    const from = isNew ? "" : String(await svc.getFieldValue("System.State", { returnOriginalValue: true }) ?? "");
    const to = String(v["System.State"] ?? "");
    const id = isNew ? 0 : Number(await svc.getId());
    const hash = contentHash(v["System.Title"], v["System.Description"]);
    const doc = id ? await loadRequests(projectId, id) : undefined;
    const statusOf = async (rule: ApprovalRule) => evaluate(rule, (await expandApprovers(projectId, rule.approvers)).people, doc?.requests[rule.id], hash).status;
    const statuses = new Map<string, Awaited<ReturnType<typeof statusOf>>>();
    for (const r of rulesFor(settings, type)) statuses.set(r.id, await statusOf(r));
    const hit = checkMove(settings, type, from, to, r => statuses.get(r.id) ?? "none");
    if (hit?.block) { await svc.setError(isNew ? `A new ${type} cannot be created in ${hit.rule.toState}: save it in an earlier state, then request approval.` : hit.message); weSetError = true; }
    else await clear();
  } catch (e) {
    console.warn("[Approvals] check failed", e);
  } finally {
    running = false;
    if (again) { again = false; check(); }
  }
}

const watched = new Set(["System.State", "System.Title", "System.Description"]);

async function main() {
  await SDK.init({ loaded: false, applyTheme: false });
  await SDK.ready();
  SDK.register(SDK.getContributionId(), () => ({
    onLoaded: () => { settings = undefined; check(); },
    onFieldChanged: (a: { changedFields?: Record<string, unknown> }) => { if (Object.keys(a?.changedFields ?? {}).some(f => watched.has(f))) check(); },
    onSaved: () => check(),
    onReset: () => check(),
    onRefreshed: () => { settings = undefined; check(); },
  }));
  await SDK.notifyLoadSucceeded();
  check();
}
main();
