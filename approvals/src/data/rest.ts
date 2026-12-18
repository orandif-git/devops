import * as SDK from "azure-devops-extension-sdk";
import { CommonServiceIds, ILocationService } from "azure-devops-extension-api";
import { withTimeout } from "../../../src/shared/timeout";

/**
 * REST calls with an explicit api-version 5.0, the way the other extensions in this repository do it,
 * so the same code runs on Azure DevOps Services and on Azure DevOps Server 2020.
 */
async function baseUrl(): Promise<string> {
  try { const h = SDK.getHost(); if (h.isHosted && h.name) return `https://dev.azure.com/${h.name}`; } catch { /* Server: ask the host */ }
  return (await withTimeout((await SDK.getService<ILocationService>(CommonServiceIds.LocationService)).getServiceLocation(), "Finding the server address")).replace(/\/+$/, "");
}

export async function rest<T>(method: "GET" | "POST" | "PATCH", path: string, opts: { project?: string; body?: unknown; contentType?: string; query?: Record<string, string> } = {}): Promise<T> {
  const token = await SDK.getAccessToken();
  const qs = new URLSearchParams({ ...(opts.query ?? {}), "api-version": "5.0" });
  const scope = opts.project ? `${encodeURIComponent(opts.project)}/` : "";
  const res = await withTimeout(fetch(`${await baseUrl()}/${scope}_apis/${path}?${qs}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(opts.body !== undefined ? { "Content-Type": opts.contentType ?? "application/json" } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  }), `Calling ${path}`);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let msg = "";
    try { msg = (JSON.parse(text) as { message?: string }).message ?? ""; } catch { /* not JSON */ }
    throw new Error(`HTTP ${res.status} for ${path}${msg ? `: ${msg}` : ""}`);
  }
  return (await res.json()) as T;
}

export interface WorkItemLite { id: number; fields: Record<string, unknown> }

/** Read some fields of many work items (up to 200 per call). Missing or unreadable ones are left out. */
export async function getWorkItems(ids: number[], fields: string[]): Promise<WorkItemLite[]> {
  const out: WorkItemLite[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const r = await rest<{ value: WorkItemLite[] }>("POST", "wit/workitemsbatch", { body: { ids: ids.slice(i, i + 200), fields, errorPolicy: "omit" } });
    out.push(...(r.value ?? []).filter(Boolean));
  }
  return out;
}

/** Change fields of a saved work item (used from My Approvals, where no form is open). */
export async function patchWorkItem(id: number, set: Record<string, string>): Promise<void> {
  const ops = Object.entries(set).map(([f, v]) => ({ op: "add", path: `/fields/${f}`, value: v }));
  await rest("PATCH", `wit/workitems/${id}`, { body: ops, contentType: "application/json-patch+json" });
}
