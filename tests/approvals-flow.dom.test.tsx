// @vitest-environment jsdom
import { act, Simulate } from "react-dom/test-utils";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The whole approval flow on the real pages (form section, blocking check, My Approvals, settings) against a fake Azure DevOps:
 * a work item form, the extension data storage, teams and the signed-in user.
 */
const users = {
  aman: { id: "a", name: "aman@x.com", displayName: "Aman K" },
  priya: { id: "p", name: "priya@x.com", displayName: "Priya Nair" },
  omar: { id: "o", name: "omar@x.com", displayName: "Omar Haddad" },
};
const h = vi.hoisted(() => ({
  user: { id: "a", name: "aman@x.com", displayName: "Aman K" } as { id: string; name: string; displayName: string },
  contribution: "",
  handlers: [] as Record<string, (a: unknown) => void>[],
  docs: new Map<string, Record<string, unknown>>(),
  form: {
    fields: {} as Record<string, unknown>, original: {} as Record<string, unknown>, error: "", saves: 0,
  },
  patches: [] as { id: number; set: Record<string, string> }[],
  others: [] as { id: number; fields: Record<string, unknown> }[],
}));

const fire = (ev: string, arg: unknown) => h.handlers.forEach(x => x[ev]?.(arg));
const formService = {
  getFieldValues: async (refs: string[]) => Object.fromEntries(refs.map(r => [r, h.form.fields[r]])),
  getFieldValue: async (r: string, o?: { returnOriginalValue?: boolean }) => (o?.returnOriginalValue ? h.form.original : h.form.fields)[r],
  isNew: async () => false,
  getId: async () => 1234,
  setFieldValue: async (f: string, v: unknown) => { h.form.fields[f] = v; fire("onFieldChanged", { changedFields: { [f]: v } }); return true; },
  setError: async (m: string) => { h.form.error = m; },
  clearError: async () => { h.form.error = ""; },
  save: async () => {
    if (h.form.error) throw new Error(h.form.error);
    h.form.saves++; h.form.original = { ...h.form.fields }; delete h.form.fields["System.History"]; fire("onSaved", {});
  },
};

vi.mock("azure-devops-extension-sdk", () => ({
  init: async () => undefined, ready: async () => undefined, notifyLoadSucceeded: async () => undefined, resize: () => undefined,
  getContributionId: () => h.contribution,
  register: (_id: string, f: () => Record<string, (a: unknown) => void>) => { h.handlers.push(f()); },
  getUser: () => h.user,
  getService: async () => { throw new Error("no host"); },
}));
vi.mock("azure-devops-extension-api/Identities", () => ({ IdentityServiceIds: { IdentityService: "x" } }));
vi.mock("../src/shared/presetAccess", () => ({ projectAdminStatus: async () => "yes" }));
vi.mock("../src/shared/ado", () => ({
  withTimeout: <T,>(p: Promise<T>) => p,
  getProject: async () => ({ id: "P1", name: "Web Store" }),
  getFormService: async () => formService,
  openWorkItemForm: async () => undefined,
  listWorkItemTypes: async () => ["Bug", "Epic", "Feature", "User Story"],
  listFields: async (_p: string, t: string) => [{ referenceName: "System.State", allowedValues: t === "Epic" ? ["New", "In Progress", "Done"] : ["New", "Active", "Resolved", "Closed"] }],
  getTeamsCompat: async () => [{ id: "t-arch", name: "Architects" }, { id: "t-qa", name: "QA leads" }],
  getTeamMembersCompat: async (_p: string, team: string) => team === "t-arch"
    ? [{ identity: { id: "p", displayName: "Priya Nair", uniqueName: "priya@x.com" } }, { identity: { id: "o", displayName: "Omar Haddad", uniqueName: "omar@x.com" } }]
    : [{ identity: { id: "l", displayName: "Lina Park", uniqueName: "lina@x.com" } }],
  dataManager: async () => ({
    getDocument: async (c: string, id: string) => { const d = h.docs.get(`${c}/${id}`); if (!d) throw Object.assign(new Error("DocumentDoesNotExist"), { status: 404 }); return JSON.parse(JSON.stringify(d)); },
    getDocuments: async (c: string) => [...h.docs.entries()].filter(([k]) => k.startsWith(c + "/")).map(([, d]) => JSON.parse(JSON.stringify(d))),
    setDocument: async (c: string, doc: Record<string, unknown>) => {
      const key = `${c}/${doc.id}`, cur = h.docs.get(key);
      if (cur && doc.__etag !== -1 && doc.__etag !== cur.__etag) throw Object.assign(new Error("conflict"), { status: 409 });
      const saved = { ...JSON.parse(JSON.stringify(doc)), __etag: ((cur?.__etag as number) ?? 0) + 1 };
      h.docs.set(key, saved); return JSON.parse(JSON.stringify(saved));
    },
  }),
}));
vi.mock("../approvals/src/data/rest", () => ({
  getWorkItems: async (ids: number[]) => [{ id: 1234, fields: h.form.fields }, ...h.others].filter(w => ids.includes(w.id)),
  patchWorkItem: async (id: number, set: Record<string, string>) => { h.patches.push({ id, set }); },
}));

const tick = async (ms = 0) => { await act(async () => { await new Promise(r => setTimeout(r, ms)); }); };
async function settle(ms = 30) { for (let i = 0; i < 6; i++) await tick(ms / 6); }
async function mountPage(name: string, path: string): Promise<HTMLElement> {
  document.body.innerHTML = "";
  const root = document.createElement("div"); root.id = "root"; document.body.appendChild(root);
  h.contribution = name;
  await act(async () => { await import(/* @vite-ignore */ path); });
  await settle();
  return root;
}
const button = (el: HTMLElement, text: RegExp) => Array.from(el.querySelectorAll("button")).find(b => text.test(b.textContent ?? "")) as HTMLButtonElement | undefined;
const click = async (b: HTMLButtonElement | undefined) => { expect(b, "button").toBeTruthy(); await act(async () => { Simulate.click(b!); }); await settle(60); };
const as = async (u: keyof typeof users) => { h.user = users[u]; fire("onLoaded", {}); await settle(60); };

const RULE = { id: "r1", on: true, workItemType: "Feature", toState: "Active", approvers: [{ kind: "team", id: "t-arch", name: "Architects" }], mode: "any", atLeast: 2, block: true, resetOnEdit: true };

describe("Work Item Approvals, end to end", () => {
  let panel: HTMLElement;
  beforeAll(async () => {
    h.docs.set("wia-settings/project-P1", { id: "project-P1", settings: { version: 1, mention: true, tag: true, rules: [RULE] }, __etag: 1 });
    h.form.fields = { "System.WorkItemType": "Feature", "System.State": "New", "System.Title": "Payment retry", "System.Description": "<p>Retry soft declines</p>", "System.Tags": "payments" };
    h.form.original = { ...h.form.fields };
    await mountPage("observer", "../approvals/src/observer/index");
    panel = await mountPage("group", "../approvals/src/group/index");
  });

  it("shows the rule and who must approve", () => {
    expect(panel.textContent).toContain("Needed to move to Active");
    expect(panel.textContent).toContain("Priya Nair");
    expect(panel.textContent).toContain("Omar Haddad");
    expect(panel.textContent).toContain("Not requested");
  });

  it("blocks moving to Active without approval", async () => {
    await act(async () => { await formService.setFieldValue("System.State", "Active"); });
    await settle(60);
    expect(h.form.error).toMatch(/Moving this Feature to Active needs approval from any 1 of Architects/);
    await expect(formService.save()).rejects.toThrow(/needs approval/);
    expect(panel.textContent).toContain("can't be saved until it is approved");
  });

  it("Request approval: records it, @mentions the approvers, tags the item and puts the state back", async () => {
    const saves = h.form.saves;
    await click(button(panel, /Request approval/));
    await settle(1500);                                         // the save waits for the blocking message to clear
    expect(h.form.saves).toBe(saves + 1);
    expect(h.form.original["System.State"]).toBe("New");
    expect(String(h.form.original["System.History"])).toContain('data-vss-mention="version:2.0,p"');
    expect(String(h.form.original["System.History"])).toContain('data-vss-mention="version:2.0,o"');
    expect(h.form.original["System.Tags"]).toBe("payments; Approval: Pending");
    const doc = h.docs.get("wia-requests-P1/wi-1234") as { requests: Record<string, { requester: { name: string } }> };
    expect(doc.requests.r1.requester.name).toBe("Aman K");
    expect(panel.textContent).toContain("Pending");
    expect(button(panel, /Cancel request/)).toBeTruthy();
    expect(button(panel, /^Approve$/)).toBeUndefined();            // the requester is not an approver
  });

  it("an approver must give a reason to reject", async () => {
    await as("priya");
    expect(button(panel, /^Approve$/)).toBeTruthy();
    await click(button(panel, /^Reject$/));
    expect(panel.textContent).toContain("Add a reason");
  });

  it("Priya approves: one of Architects is enough, the requester is told", async () => {
    await click(button(panel, /^Approve$/));
    expect(panel.textContent).toContain("Approved");
    expect(String(h.form.original["System.History"])).toContain('data-vss-mention="version:2.0,a"');
    expect(h.form.original["System.Tags"]).toBe("payments; Approval: Approved");
  });

  it("now Aman can move it to Active", async () => {
    await as("aman");
    await act(async () => { await formService.setFieldValue("System.State", "Active"); });
    await settle(60);
    expect(h.form.error).toBe("");
    await act(async () => { await formService.save(); });
    expect(h.form.original["System.State"]).toBe("Active");
  });

  it("an edited Title asks for approval again", async () => {
    await act(async () => { await formService.setFieldValue("System.Title", "Payment retry, now with SMS"); });
    await settle(60);
    expect(panel.textContent).toContain("Changed after approval");
    expect(button(panel, /Request again/)).toBeTruthy();
    await act(async () => { await formService.setFieldValue("System.Title", "Payment retry"); });
    await settle(60);
  });

  it("My Approvals: Omar sees what waits for him and approves it there", async () => {
    h.docs.set("wia-requests-P1/wi-77", { id: "wi-77", workItemId: 77, __etag: 1, requests: { r1: { ruleId: "r1", toState: "Active", requester: { id: "a", name: "Aman K" }, at: "2026-12-17T09:00:00Z", hash: "x", votes: [], title: "Loyalty points", workItemType: "Feature" } } });
    h.others = [{ id: 77, fields: { "System.Title": "Loyalty points", "System.WorkItemType": "Feature", "System.State": "New", "System.Tags": "" } }];
    h.user = users.omar;
    const hub = await mountPage("hub", "../approvals/src/hub/index");
    await settle(60);
    expect(hub.textContent).toContain("Waiting for me (1)");
    expect(hub.textContent).toContain("Loyalty points");
    expect(hub.textContent).not.toContain("Payment retry");       // already approved
    await click(button(hub, /^Approve$/));
    expect(h.patches[h.patches.length - 1]?.id).toBe(77);
    expect(h.patches[h.patches.length - 1]?.set["System.Tags"]).toBe("Approval: Approved");
    expect(hub.textContent).toContain("Waiting for me (0)");
    await click(button(hub, /Recently decided/));
    expect(hub.textContent).toContain("Loyalty points");
  });

  it("Settings: lists the rule and saves a new one", async () => {
    h.user = users.aman;
    const page = await mountPage("settings", "../approvals/src/settings/index");
    await settle(60);
    expect(page.textContent).toContain("Feature → Active");
    await click(button(page, /New rule/));
    const selects = Array.from(page.querySelectorAll("select")) as HTMLSelectElement[];
    await act(async () => { selects[0].value = "Epic"; Simulate.change(selects[0]); });
    await settle(60);
    const state = Array.from(page.querySelectorAll("select")).find(s => Array.from(s.options).some(o => o.value === "In Progress")) as HTMLSelectElement;
    await act(async () => { state.value = "In Progress"; Simulate.change(state); });
    await click(button(page, /Save rule/));
    expect(page.textContent).toContain("Add at least one approver.");
    const team = page.querySelector("select[aria-label='Add a team as approver']") as HTMLSelectElement;
    await act(async () => { team.value = "t-qa"; Simulate.change(team); });
    await click(button(page, /All/));
    await click(button(page, /Save rule/));
    expect(page.textContent).toContain("Rule saved.");
    const saved = (h.docs.get("wia-settings/project-P1") as { settings: { rules: { workItemType: string; toState: string; mode: string; approvers: { name: string }[] }[] } }).settings.rules;
    expect(saved[1]).toMatchObject({ workItemType: "Epic", toState: "In Progress", mode: "all", approvers: [{ name: "QA leads" }] });
  });
});
