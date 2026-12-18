import { describe, expect, it } from "vitest";
import { canVote, checkMove, contentHash, decisionComment, evaluate, needed, normalizeSettings, requestComment, ruleErrors, rulesFor, samePerson, sentence, withApprovalTag } from "../approvals/src/core/logic";
import { ApprovalRequest, ApprovalRule, ApprovalSettings, Person, Vote } from "../approvals/src/core/types";

const rule = (o: Partial<ApprovalRule> = {}): ApprovalRule => ({
  id: "r1", on: true, workItemType: "Feature", toState: "Active", approvers: [{ kind: "team", id: "t1", name: "Architects" }],
  mode: "any", atLeast: 2, block: true, resetOnEdit: true, ...o,
});
const priya: Person = { id: "p", name: "Priya Nair", unique: "priya@x.com" };
const omar: Person = { id: "o", name: "Omar Haddad", unique: "omar@x.com" };
const aman: Person = { id: "a", name: "Aman K", unique: "aman@x.com" };
const H = contentHash("Payment retry", "<p>Retry soft declines</p>");
const vote = (p: Person, decision: Vote["decision"], hash = H, comment?: string): Vote => ({ userId: p.id, name: p.name, decision, at: "2026-12-18T10:00:00Z", hash, comment });
const req = (votes: Vote[] = []): ApprovalRequest => ({ ruleId: "r1", toState: "Active", requester: aman, at: "2026-12-18T09:00:00Z", hash: H, votes, title: "Payment retry", workItemType: "Feature" });

describe("approval status", () => {
  it("is 'none' until requested, then pending", () => {
    expect(evaluate(rule(), [priya, omar], undefined, H).status).toBe("none");
    const ev = evaluate(rule(), [priya, omar], req(), H);
    expect(ev.status).toBe("pending");
    expect(ev.members.map(m => m.state)).toEqual(["waiting", "waiting"]);
  });
  it("any 1: one approval is enough, the other approver is no longer needed", () => {
    const ev = evaluate(rule(), [priya, omar], req([vote(priya, "approved")]), H);
    expect(ev.status).toBe("approved");
    expect(ev.members.map(m => m.state)).toEqual(["approved", "not-needed"]);
  });
  it("all: needs every approver", () => {
    expect(evaluate(rule({ mode: "all" }), [priya, omar], req([vote(priya, "approved")]), H).status).toBe("pending");
    expect(evaluate(rule({ mode: "all" }), [priya, omar], req([vote(priya, "approved"), vote(omar, "approved")]), H).status).toBe("approved");
  });
  it("at least N is capped at the number of approvers", () => {
    expect(needed(rule({ mode: "atLeast", atLeast: 3 }), 2)).toBe(2);
    expect(needed(rule({ mode: "atLeast", atLeast: 2 }), 5)).toBe(2);
    expect(needed(rule({ mode: "all" }), 0)).toBe(1);
  });
  it("one rejection rejects, with the reason", () => {
    const ev = evaluate(rule({ mode: "all" }), [priya, omar], req([vote(priya, "approved"), vote(omar, "rejected", H, "No rollback plan")]), H);
    expect(ev.status).toBe("rejected");
    expect(ev.rejection?.comment).toBe("No rollback plan");
  });
  it("votes of people who are not approvers do not count", () => {
    expect(evaluate(rule(), [priya, omar], req([vote(aman, "approved")]), H).status).toBe("pending");
  });
  it("an edit of Title or Description after approval asks again, unless the rule says not to", () => {
    const edited = contentHash("Payment retry v2", "<p>Retry soft declines</p>");
    expect(evaluate(rule(), [priya], req([vote(priya, "approved")]), edited).status).toBe("changed");
    expect(evaluate(rule({ resetOnEdit: false }), [priya], req([vote(priya, "approved")]), edited).status).toBe("approved");
  });
  it("the hash ignores HTML tags and spacing", () => {
    expect(contentHash("A", "<div>hello   world</div>")).toBe(contentHash("A", "hello world"));
    expect(contentHash("A", "x")).not.toBe(contentHash("B", "x"));
  });
  it("only approvers who have not voted can vote, and only while pending", () => {
    const ev = evaluate(rule({ mode: "all" }), [priya, omar], req([vote(priya, "approved")]), H);
    expect(canVote(ev, priya)).toBe(false);
    expect(canVote(ev, omar)).toBe(true);
    expect(canVote(ev, aman)).toBe(false);
    expect(canVote(evaluate(rule(), [priya, omar], undefined, H), priya)).toBe(false);
  });
  it("people match by id, or by sign-in name when an id is missing", () => {
    expect(samePerson({ id: "P" }, { id: "p" })).toBe(true);
    expect(samePerson({ id: "", unique: "Priya@X.com" }, { id: "zzz", unique: "priya@x.com" })).toBe(true);
    expect(samePerson({ id: "" }, { id: "" })).toBe(false);
  });
});

describe("blocking the move", () => {
  const s: ApprovalSettings = { version: 1, mention: true, tag: true, rules: [rule(), rule({ id: "r2", on: false, workItemType: "Bug", toState: "Closed" })] };
  it("blocks moving into the state until approved", () => {
    const hit = checkMove(s, "Feature", "New", "Active", () => "pending");
    expect(hit?.block).toBe(true);
    expect(hit?.message).toMatch(/needs approval from any 1 of Architects/);
    expect(checkMove(s, "Feature", "New", "Active", () => "approved")).toBeNull();
  });
  it("does not block other moves, other types, items already in the state, or rules that are off", () => {
    expect(checkMove(s, "Feature", "New", "Resolved", () => "none")).toBeNull();
    expect(checkMove(s, "Epic", "New", "Active", () => "none")).toBeNull();
    expect(checkMove(s, "Feature", "Active", "Active", () => "none")).toBeNull();
    expect(checkMove(s, "Bug", "Active", "Closed", () => "none")).toBeNull();
  });
  it("type and state compare without case", () => {
    expect(checkMove(s, "feature", "new", "ACTIVE", () => "none")).not.toBeNull();
    expect(rulesFor(s, "FEATURE")).toHaveLength(1);
  });
  it("a warn-only rule reports but does not block", () => {
    expect(checkMove({ ...s, rules: [rule({ block: false })] }, "Feature", "New", "Active", () => "none")?.block).toBe(false);
  });
});

describe("tags, comments and settings", () => {
  it("replaces the Approval tag and keeps the others", () => {
    expect(withApprovalTag("payments; Approval: Pending", "approved")).toBe("payments; Approval: Approved");
    expect(withApprovalTag("payments; approval: Rejected", null)).toBe("payments");
    expect(withApprovalTag("", "changed")).toBe("Approval: Pending");
    expect(withApprovalTag(undefined, "none")).toBe("");
  });
  it("mentions approvers so Azure DevOps emails them, and escapes names", () => {
    const html = requestComment(rule(), [priya, { id: "x", name: "<Bob & Co>" }], true);
    expect(html).toContain('data-vss-mention="version:2.0,p"');
    expect(html).toContain("@&lt;Bob &amp; Co&gt;");
    expect(requestComment(rule(), [priya], false)).not.toContain("data-vss-mention");
  });
  it("a decision tells the requester and quotes the reason", () => {
    const html = decisionComment(rule(), "rejected", "No <tests>", aman, true, "rejected");
    expect(html).toContain('data-vss-mention="version:2.0,a"');
    expect(html).toContain("Rejected");
    expect(html).toContain("No &lt;tests&gt;");
  });
  it("explains the rule in plain words", () => {
    expect(sentence(rule())).toBe("When a Feature moves to Active, any 1 of Architects must approve. Saving is blocked until then. Changing Title or Description afterwards asks for approval again.");
  });
  it("finds what is missing in a rule, and duplicate rules", () => {
    expect(ruleErrors(rule({ approvers: [], toState: "" }), [])).toEqual(["Pick the state that needs approval.", "Add at least one approver."]);
    expect(ruleErrors(rule({ id: "r9" }), [rule()])[0]).toMatch(/already a rule/);
    expect(ruleErrors(rule({ id: "r9", on: false }), [rule()])).toEqual([]);
  });
  it("repairs stored settings", () => {
    const s = normalizeSettings({ rules: [{ workItemType: "Bug", toState: "Closed", approvers: [{ name: "QA", kind: "team", id: "q" }, {}], mode: "weird" }] });
    expect(s.mention).toBe(true);
    expect(s.rules[0]).toMatchObject({ id: "r1", on: true, mode: "any", block: true, resetOnEdit: true, atLeast: 2 });
    expect(s.rules[0].approvers).toHaveLength(1);
    expect(normalizeSettings(undefined).rules).toEqual([]);
  });
});
