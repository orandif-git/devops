import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";

const read = (p: string) => JSON.parse(readFileSync(resolve(__dirname, "..", p), "utf8"));

describe("extension manifests", () => {
  for (const [name, path] of [["Grid & Rules", "vss-extension.json"], ["Resource Planner", "planner/vss-extension.json"], ["Work Item Approvals", "approvals/vss-extension.json"]] as const) {
    it(`${name}: description fits the Marketplace limit and files exist`, () => {
      const m = read(path);
      expect(m.description.length).toBeLessThan(200);
      expect(m.name.length).toBeGreaterThan(3);
      const base = resolve(__dirname, "..", path.includes("/") ? path.split("/")[0] : ".");
      for (const f of [m.icons?.default, m.content?.details?.path, m.content?.license?.path].filter(Boolean)) expect(existsSync(resolve(base, f)), f).toBe(true);
    });
  }
  it("Resource Planner is read-only and its page matches the build output", () => {
    const m = read("planner/vss-extension.json");
    expect(m.id).toBe("resource-planner");
    expect(m.name).toBe("Resource Planner & Heatmap");
    expect(m.scopes.sort()).toEqual(["vso.project", "vso.work"]);                  // no write scope
    const hub = m.contributions.find((c: { id: string }) => c.id === "planner-hub");
    expect(hub.targets).toEqual(["ms.vss-work-web.work-hub-group"]);
    expect(hub.properties.uri).toBe("dist/hub/index.html");
    expect(m.files.find((f: { path: string }) => f.path === "dist").packagePath).toBe("dist");
    expect(m.contributions.some((c: { id: string }) => c.id === "exec-hub")).toBe(false);            // the Executive Dashboard is a tab inside the planner, shown only when enabled in Settings
  });
  it("the extensions have different ids", () => {
    const ids = ["vss-extension.json", "planner/vss-extension.json", "approvals/vss-extension.json"].map(p => read(p).id);
    expect(new Set(ids).size).toBe(3);
  });
  it("Work Item Approvals: every page points at a page the build makes", () => {
    const m = read("approvals/vss-extension.json");
    const pages = m.contributions.map((c: { properties: { uri: string } }) => c.properties.uri).sort();
    expect(pages).toEqual(["dist/group/index.html", "dist/hub/index.html", "dist/observer/index.html", "dist/settings/index.html"]);
    expect(m.contributions.find((c: { id: string }) => c.id === "approvals-group").type).toBe("ms.vss-work-web.work-item-form-group");
    expect(m.contributions.find((c: { id: string }) => c.id === "approvals-settings").targets).toEqual(["ms.vss-web.project-admin-hub-group"]);
    expect(read("approvals/vss-extension.dev.json").public).toBe(false);
  });
});
