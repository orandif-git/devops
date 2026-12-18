import { dataManager } from "../../../src/shared/ado";
import { normalizeSettings } from "../core/logic";
import { ApprovalDoc, ApprovalSettings, emptySettings } from "../core/types";

/**
 * Storage in the extension data service (no custom fields or process changes needed):
 * the settings are one document per project; approval requests are one document per work item.
 */
const SETTINGS = "wia-settings";
const requestsOf = (projectId: string) => `wia-requests-${projectId}`;

const is404 = (e: unknown) => (e as { status?: number })?.status === 404 || /not exist|404|DocumentDoesNotExist|DocumentCollectionDoesNotExist/i.test(String((e as Error)?.message ?? e));
const isConflict = (e: unknown) => [409, 412].includes((e as { status?: number })?.status ?? 0) || /1660003|etag|conflict|precondition|modified/i.test(String((e as Error)?.message ?? e));

export class ConflictError extends Error {
  constructor() { super("Someone else saved the approval settings after you opened this page. Reload the page and make your change again."); this.name = "ConflictError"; }
}

export async function loadSettings(projectId: string): Promise<{ settings: ApprovalSettings; etag: number }> {
  try {
    const doc = await (await dataManager()).getDocument(SETTINGS, `project-${projectId}`);
    return { settings: normalizeSettings(doc?.settings), etag: typeof doc?.__etag === "number" ? doc.__etag : -1 };
  } catch (e) {
    if (is404(e)) return { settings: emptySettings(), etag: -1 };
    throw e;
  }
}

/** Saves only if nobody saved in between (ConflictError otherwise). Returns the new version. */
export async function saveSettings(projectId: string, settings: ApprovalSettings, etag: number): Promise<number> {
  try {
    const saved = await (await dataManager()).setDocument(SETTINGS, { id: `project-${projectId}`, settings, __etag: etag });
    return typeof saved?.__etag === "number" ? saved.__etag : -1;
  } catch (e) {
    if (etag !== -1 && isConflict(e)) throw new ConflictError();
    throw e;
  }
}

const blank = (workItemId: number): ApprovalDoc => ({ id: `wi-${workItemId}`, workItemId, requests: {} });

export async function loadRequests(projectId: string, workItemId: number): Promise<ApprovalDoc> {
  try {
    const doc = (await (await dataManager()).getDocument(requestsOf(projectId), `wi-${workItemId}`)) as ApprovalDoc | undefined;
    return doc ? { ...blank(workItemId), ...doc, requests: doc.requests ?? {} } : blank(workItemId);
  } catch (e) {
    if (is404(e)) return blank(workItemId);
    throw e;
  }
}

/**
 * Change a work item's approval record safely when several people act at the same time:
 * read, apply the change, save with the version read; on a conflict read again and retry.
 */
export async function updateRequests(projectId: string, workItemId: number, change: (doc: ApprovalDoc) => ApprovalDoc): Promise<ApprovalDoc> {
  const m = await dataManager();
  for (let attempt = 0; ; attempt++) {
    const cur = await loadRequests(projectId, workItemId);
    const next = change(structuredCloneSafe(cur));
    try {
      return (await m.setDocument(requestsOf(projectId), { ...next, __etag: typeof cur.__etag === "number" ? cur.__etag : -1 })) as ApprovalDoc;
    } catch (e) {
      if (attempt < 3 && isConflict(e)) continue;
      throw e;
    }
  }
}

/** Every approval record of the project (for My Approvals). */
export async function listRequests(projectId: string): Promise<ApprovalDoc[]> {
  try {
    return ((await (await dataManager()).getDocuments(requestsOf(projectId))) as ApprovalDoc[]).filter(d => d && typeof d.workItemId === "number");
  } catch (e) {
    if (is404(e)) return [];
    throw e;
  }
}

const structuredCloneSafe = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
