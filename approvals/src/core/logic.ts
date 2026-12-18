import { ApprovalRequest, ApprovalRule, ApprovalSettings, ApprovalStatus, Approver, Person, Vote } from "./types";

const lc = (s: unknown) => String(s ?? "").trim().toLowerCase();

/** The same person? By identity id, or by sign-in name when an id is missing on one side. */
export function samePerson(a: { id?: string; unique?: string }, b: { id?: string; unique?: string }): boolean {
  if (a.id && b.id && lc(a.id) === lc(b.id)) return true;
  return !!a.unique && !!b.unique && lc(a.unique) === lc(b.unique);
}

export const rulesFor = (s: ApprovalSettings, type: string): ApprovalRule[] =>
  s.rules.filter(r => r.on && lc(r.workItemType) === lc(type));

export const ruleFor = (s: ApprovalSettings, type: string, toState: string): ApprovalRule | undefined =>
  rulesFor(s, type).find(r => lc(r.toState) === lc(toState));

/** How many approvals the rule needs, given how many people can approve. */
export function needed(rule: ApprovalRule, memberCount: number): number {
  if (rule.mode === "all") return Math.max(1, memberCount);
  if (rule.mode === "atLeast") return Math.max(1, Math.min(Math.floor(rule.atLeast) || 1, memberCount || 1));
  return 1;
}

export const modeText = (rule: ApprovalRule): string =>
  rule.mode === "all" ? "all of" : rule.mode === "atLeast" ? `at least ${Math.max(1, Math.floor(rule.atLeast) || 1)} of` : "any 1 of";

export const approverNames = (a: Approver[]): string => a.map(x => x.name).join(", ") || "nobody yet";

/** The rule in plain words, as the settings page shows it. */
export function sentence(rule: ApprovalRule): string {
  const a = `When a ${rule.workItemType || "[type]"} moves to ${rule.toState || "[state]"}, ${modeText(rule)} ${approverNames(rule.approvers)} must approve`;
  const b = rule.block ? ". Saving is blocked until then." : ". The form only warns; saving is not blocked.";
  return a + b + (rule.resetOnEdit ? " Changing Title or Description afterwards asks for approval again." : "");
}

/** A short fingerprint of what was approved: Title and Description, whitespace and tags ignored. */
export function contentHash(title: unknown, description: unknown): string {
  const text = `${String(title ?? "")}\n${String(description ?? "").replace(/<[^>]*>/g, " ")}`.replace(/\s+/g, " ").trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export type MemberState = "not-requested" | "waiting" | "approved" | "rejected" | "not-needed";
export interface Evaluation {
  status: ApprovalStatus;
  needed: number;
  approvedCount: number;
  members: { person: Person; state: MemberState; vote?: Vote }[];
  /** the vote that rejected it, when rejected */
  rejection?: Vote;
}

/**
 * Where a request stands. Only votes of people who can approve count. With "send back on edit", an approval given before
 * Title or Description changed no longer counts ("changed"). A rejection stands until approval is requested again.
 */
export function evaluate(rule: ApprovalRule, members: Person[], req: ApprovalRequest | undefined, currentHash: string): Evaluation {
  const need = needed(rule, members.length);
  if (!req) return { status: "none", needed: need, approvedCount: 0, members: members.map(person => ({ person, state: "not-requested" })) };
  const voteOf = (p: Person) => [...req.votes].reverse().find(v => samePerson({ id: v.userId, unique: v.unique }, p));
  const counts = (v: Vote) => !rule.resetOnEdit || v.hash === currentHash;
  const rows = members.map(person => ({ person, vote: voteOf(person) }));
  const rejection = rows.map(r => r.vote).find(v => v?.decision === "rejected");
  const approvedValid = rows.filter(r => r.vote?.decision === "approved" && counts(r.vote)).length;
  const approvedAny = rows.filter(r => r.vote?.decision === "approved").length;
  const status: ApprovalStatus = rejection ? "rejected" : approvedValid >= need ? "approved" : approvedAny > approvedValid && approvedAny >= need ? "changed" : "pending";
  const done = status === "approved" || status === "rejected";
  return {
    status, needed: need, approvedCount: approvedValid, rejection,
    members: rows.map(({ person, vote }) => ({
      person, vote,
      state: vote?.decision === "rejected" ? "rejected" : vote?.decision === "approved" && counts(vote) ? "approved" : done ? "not-needed" : "waiting",
    })),
  };
}

export const statusLabel: Record<ApprovalStatus, string> = {
  none: "Not requested", pending: "Pending", approved: "Approved", rejected: "Rejected", changed: "Changed after approval",
};

/** Can this person still vote on the request? */
export function canVote(ev: Evaluation, me: Person): boolean {
  if (ev.status !== "pending" && ev.status !== "changed") return false;
  const m = ev.members.find(x => samePerson(x.person, me));
  return !!m && m.state === "waiting";
}

/**
 * Whether saving a state change must be stopped, and the message to show. Only a real move into the rule's state counts
 * (a work item already in that state can be edited freely).
 */
export function checkMove(s: ApprovalSettings, type: string, fromState: string, toState: string, statusOf: (rule: ApprovalRule) => ApprovalStatus):
  { rule: ApprovalRule; block: boolean; message: string } | null {
  if (!toState || lc(fromState) === lc(toState)) return null;
  const rule = ruleFor(s, type, toState);
  if (!rule) return null;
  const st = statusOf(rule);
  if (st === "approved") return null;
  const why = st === "rejected" ? " It was rejected; fix it and request approval again." : st === "changed" ? " Title or Description changed after the approval; request approval again." : st === "pending" ? " Approval was requested and is still pending." : " Use Request approval in the Approvals section.";
  return { rule, block: rule.block, message: `Moving this ${type} to ${rule.toState} needs approval from ${modeText(rule)} ${approverNames(rule.approvers)}.${why}` };
}

/** The work item's tags with the "Approval: …" tag replaced (or removed when status is none/null). */
export function withApprovalTag(tags: unknown, status: ApprovalStatus | null): string {
  const kept = String(tags ?? "").split(";").map(t => t.trim()).filter(t => t && !/^approval\s*:/i.test(t));
  if (status && status !== "none") kept.push(`Approval: ${status === "changed" ? "Pending" : statusLabel[status]}`);
  return kept.join("; ");
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

/** An @mention in a Discussion comment: Azure DevOps emails the person when the comment is saved. */
export const mention = (p: Person, on: boolean): string =>
  on && p.id ? `<a href="#" data-vss-mention="version:2.0,${esc(p.id)}">@${esc(p.name)}</a>` : esc(p.name);

const SIGN = "<p><i>Work Item Approvals</i></p>";

export function requestComment(rule: ApprovalRule, members: Person[], mentionOn: boolean): string {
  const who = members.length ? members.map(m => mention(m, mentionOn)).join(", ") : esc(approverNames(rule.approvers));
  return `<p>${who}: please approve moving this ${esc(rule.workItemType)} to <b>${esc(rule.toState)}</b> (${esc(modeText(rule))} ${esc(approverNames(rule.approvers))} must approve).</p>${SIGN}`;
}

export function decisionComment(rule: ApprovalRule, decision: "approved" | "rejected", note: string, requester: Person, mentionOn: boolean, status: ApprovalStatus): string {
  const what = decision === "approved" ? "Approved" : "Rejected";
  const tail = decision === "approved" && status === "approved" ? ` It can now move to <b>${esc(rule.toState)}</b>.` : decision === "approved" ? " More approvals are needed." : "";
  return `<p>${mention(requester, mentionOn)}: <b>${what}</b> moving to ${esc(rule.toState)}.${note.trim() ? ` “${esc(note.trim())}”` : ""}${tail}</p>${SIGN}`;
}

export function cancelComment(rule: ApprovalRule): string {
  return `<p>Approval request for moving to <b>${esc(rule.toState)}</b> was cancelled.</p>${SIGN}`;
}

/** What is wrong with a rule before it can be saved (empty = fine). */
export function ruleErrors(rule: ApprovalRule, all: ApprovalRule[]): string[] {
  const e: string[] = [];
  if (!rule.workItemType.trim()) e.push("Pick a work item type.");
  if (!rule.toState.trim()) e.push("Pick the state that needs approval.");
  if (!rule.approvers.length) e.push("Add at least one approver.");
  if (rule.mode === "atLeast" && !(rule.atLeast >= 1)) e.push("“At least” needs a number of 1 or more.");
  if (all.some(r => r.id !== rule.id && r.on && rule.on && lc(r.workItemType) === lc(rule.workItemType) && lc(r.toState) === lc(rule.toState)))
    e.push(`There is already a rule that is on for ${rule.workItemType} → ${rule.toState}.`);
  return e;
}

export const newRuleId = (rules: ApprovalRule[]): string => {
  let n = rules.length + 1;
  while (rules.some(r => r.id === `r${n}`)) n++;
  return `r${n}`;
};

/** Settings as stored, repaired: unknown or missing values get their defaults. */
export function normalizeSettings(raw: unknown): ApprovalSettings {
  const o = (raw ?? {}) as Partial<ApprovalSettings>;
  const rules = Array.isArray(o.rules) ? o.rules : [];
  return {
    version: 1, mention: o.mention !== false, tag: o.tag !== false,
    rules: rules.filter(r => r && typeof r === "object").map((r, i) => ({
      id: String(r.id || `r${i + 1}`), on: r.on !== false, workItemType: String(r.workItemType ?? ""), toState: String(r.toState ?? ""),
      approvers: (Array.isArray(r.approvers) ? r.approvers : []).filter(a => a && a.name).map(a => ({ kind: a.kind === "team" ? "team" : "user", id: String(a.id ?? ""), name: String(a.name), ...(a.unique ? { unique: String(a.unique) } : {}) })),
      mode: r.mode === "all" || r.mode === "atLeast" ? r.mode : "any", atLeast: Math.max(1, Math.floor(Number(r.atLeast)) || 2),
      block: r.block !== false, resetOnEdit: r.resetOnEdit !== false,
    })),
  };
}
