/** Someone who can approve: one person, or every member of a team. */
export interface Approver {
  kind: "user" | "team";
  /** identity id (user) or team id */
  id: string;
  name: string;
  /** sign-in name of a user, used when the id is unknown */
  unique?: string;
}

export type ApprovalMode = "any" | "all" | "atLeast";

/** "When a <type> moves to <state>, <approvers> must approve." */
export interface ApprovalRule {
  id: string;
  on: boolean;
  workItemType: string;
  toState: string;
  approvers: Approver[];
  mode: ApprovalMode;
  /** for mode "atLeast" */
  atLeast: number;
  /** block saving the state change until approved (otherwise only a warning on the form) */
  block: boolean;
  /** a change to Title or Description after an approval asks for approval again */
  resetOnEdit: boolean;
}

export interface ApprovalSettings {
  version: 1;
  rules: ApprovalRule[];
  /** @mention the approvers (and the requester) in the Discussion, which emails them */
  mention: boolean;
  /** keep an "Approval: …" tag on the work item, for queries and boards */
  tag: boolean;
}

export const emptySettings = (): ApprovalSettings => ({ version: 1, rules: [], mention: true, tag: true });

export interface Person { id: string; name: string; unique?: string }

export interface Vote {
  userId: string;
  name: string;
  unique?: string;
  decision: "approved" | "rejected";
  at: string;
  comment?: string;
  /** fingerprint of Title + Description when the vote was given */
  hash: string;
}

/** One approval request of a work item for one rule. */
export interface ApprovalRequest {
  ruleId: string;
  toState: string;
  requester: Person;
  at: string;
  hash: string;
  votes: Vote[];
  /** shown in My Approvals without loading the work item */
  title: string;
  workItemType: string;
}

/** Stored once per work item. */
export interface ApprovalDoc {
  id: string;
  workItemId: number;
  requests: Record<string, ApprovalRequest>;
  __etag?: number;
}

export type ApprovalStatus = "none" | "pending" | "approved" | "rejected" | "changed";
