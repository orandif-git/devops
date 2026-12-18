import * as SDK from "azure-devops-extension-sdk";
import { IdentityServiceIds, IVssIdentityService } from "azure-devops-extension-api/Identities";
import { getTeamMembersCompat, getTeamsCompat, TeamLite, withTimeout } from "../../../src/shared/ado";
import { samePerson } from "../core/logic";
import { Approver, Person } from "../core/types";

/** The signed-in user. */
export function me(): Person {
  const u = SDK.getUser();
  return { id: u.id, name: u.displayName || u.name, unique: u.name };
}

const teamCache = new Map<string, Promise<Person[]>>();
function teamMembers(projectId: string, teamId: string): Promise<Person[]> {
  const key = `${projectId}/${teamId}`;
  if (!teamCache.has(key)) {
    const p = withTimeout(getTeamMembersCompat(projectId, teamId, 1000), "Loading team members")
      .then(ms => ms.map(m => m.identity).filter(i => !!i?.displayName).map(i => ({ id: i!.id ?? "", name: i!.displayName, unique: i!.uniqueName })))
      .catch(e => { teamCache.delete(key); throw e; });
    teamCache.set(key, p);
  }
  return teamCache.get(key)!;
}

/** Everyone who can approve under these approvers: the people named and the members of the teams named, each once. */
export async function expandApprovers(projectId: string, approvers: Approver[]): Promise<{ people: Person[]; failed: string[] }> {
  const people: Person[] = [];
  const failed: string[] = [];
  const add = (p: Person) => { if (!people.some(x => samePerson(x, p))) people.push(p); };
  for (const a of approvers) {
    if (a.kind === "user") { add({ id: a.id, name: a.name, unique: a.unique }); continue; }
    try { (await teamMembers(projectId, a.id)).forEach(add); } catch { failed.push(a.name); }
  }
  return { people, failed };
}

export async function listTeams(projectId: string): Promise<TeamLite[]> {
  return (await withTimeout(getTeamsCompat(projectId, 300), "Loading teams")).sort((a, b) => a.name.localeCompare(b.name));
}

interface RawIdentity { localId?: string; displayName?: string; signInAddress?: string; mail?: string; principalName?: string; samAccountName?: string; entityType?: string }

/** People search through the same people picker the work item form uses; falls back to the project's team members. */
export async function searchPeople(projectId: string, query: string): Promise<Approver[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  try {
    const svc = await SDK.getService<IVssIdentityService>(IdentityServiceIds.IdentityService);
    const raw = (await withTimeout(svc.searchIdentitiesAsync(q, ["user"], ["ims", "source"], "General", { MinResults: 5, MaxResults: 25 }), "Searching people")) as unknown as RawIdentity[];
    const hits = raw.filter(r => r.displayName && !/group/i.test(r.entityType ?? "")).map(r => ({
      kind: "user" as const, id: r.localId ?? "", name: r.displayName!, unique: r.signInAddress || r.mail || r.principalName || r.samAccountName || undefined,
    }));
    if (hits.length) return hits;
  } catch (e) { console.warn("[Approvals] people search failed, searching team members instead", e); }
  const lq = q.toLowerCase();
  const found: Approver[] = [];
  for (const t of await listTeams(projectId).catch(() => [])) {
    for (const p of await teamMembers(projectId, t.id).catch(() => [] as Person[])) {
      if ((p.name + " " + (p.unique ?? "")).toLowerCase().includes(lq) && !found.some(f => samePerson(f, p))) found.push({ kind: "user", id: p.id, name: p.name, unique: p.unique });
    }
    if (found.length >= 20) break;
  }
  return found;
}
