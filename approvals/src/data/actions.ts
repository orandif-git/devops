import { ApprovalDoc, ApprovalRule, Person, Vote } from "../core/types";
import { updateRequests } from "./stores";

export interface WorkItemInfo { id: number; title: string; type: string; hash: string }

/** Start (or restart) a request: earlier votes for this rule are dropped. */
export const startRequest = (projectId: string, wi: WorkItemInfo, rule: ApprovalRule, requester: Person): Promise<ApprovalDoc> =>
  updateRequests(projectId, wi.id, doc => {
    doc.requests[rule.id] = { ruleId: rule.id, toState: rule.toState, requester, at: new Date().toISOString(), hash: wi.hash, votes: [], title: wi.title, workItemType: wi.type };
    return doc;
  });

export const cancelRequest = (projectId: string, workItemId: number, ruleId: string): Promise<ApprovalDoc> =>
  updateRequests(projectId, workItemId, doc => { delete doc.requests[ruleId]; return doc; });

/** Record a vote. Fails when the request is gone (cancelled meanwhile). A person's newer vote replaces their older one. */
export const castVote = (projectId: string, wi: WorkItemInfo, ruleId: string, voter: Person, decision: Vote["decision"], comment: string): Promise<ApprovalDoc> =>
  updateRequests(projectId, wi.id, doc => {
    const req = doc.requests[ruleId];
    if (!req) throw new Error("This approval request was cancelled. Reload to see the current state.");
    req.votes = req.votes.filter(v => v.userId !== voter.id);
    req.votes.push({ userId: voter.id, name: voter.name, unique: voter.unique, decision, at: new Date().toISOString(), hash: wi.hash, ...(comment.trim() ? { comment: comment.trim() } : {}) });
    req.title = wi.title;
    return doc;
  });
