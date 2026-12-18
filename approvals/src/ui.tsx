import * as React from "react";
import { ApprovalStatus } from "./core/types";
import { MemberState, statusLabel } from "./core/logic";

const COLORS = ["#0078d4", "#8764b8", "#ca5010", "#038387", "#498205", "#c239b3", "#986f0b", "#4f6bed"];
const colorOf = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; };
const initials = (n: string) => n.split(/[\s.]+/).filter(Boolean).slice(0, 2).map(x => x[0]!.toUpperCase()).join("");

export const Avatar = ({ name }: { name: string }) =>
  <span className="avatar" style={{ background: colorOf(name) }} aria-hidden="true">{initials(name)}</span>;

export const StatusChip = ({ status }: { status: ApprovalStatus }) =>
  <span className={`chip ${status}`}>{statusLabel[status]}</span>;

const MEMBER: Record<MemberState, string> = { "not-requested": "Not requested", waiting: "Waiting", approved: "Approved", rejected: "Rejected", "not-needed": "Not needed" };
export const MemberChip = ({ state }: { state: MemberState }) =>
  <span className={`chip ${state}`}>{MEMBER[state]}</span>;

export const errText = (e: unknown) => String((e as Error)?.message ?? e);

export function ago(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!(ms >= 0)) return "";
  const m = Math.round(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "1 day ago" : `${d} days ago`;
}
