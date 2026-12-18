// The page data is pasted into viewer.html as is: "$`", "$'", "$&" and "$$" in it must not act as replace() patterns.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const build = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "atlas", "build.mjs");

test("dollar patterns in names and notes reach the page unchanged", () => {
  const text = "pid $$, match $&, before $`, after $'";
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-dollar-"));
  fs.writeFileSync(path.join(repo, "run.js"), "export const run = () => 1;\n");
  fs.mkdirSync(path.join(repo, ".atlas"));
  const model = { name: `Shop ${text}`, root: { id: "w", kind: "world", name: "Shop", children: [{ id: "app", name: "App", summary: text, paths: ["**"] }] }, notes: { "run.js": text } };
  fs.writeFileSync(path.join(repo, ".atlas", "model.json"), JSON.stringify(model));
  const out = path.join(repo, "out.html");
  const r = spawnSync(process.execPath, [build, path.join(repo, ".atlas", "model.json"), "--no-history", "--out", out], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const html = fs.readFileSync(out, "utf8");
  fs.rmSync(repo, { recursive: true, force: true });

  assert.equal(html.match(/<!DOCTYPE html>/gi).length, 1);
  assert.ok(html.includes(`<title>Shop ${text} atlas</title>`));
  const data = JSON.parse(html.match(/const DATA=(.*?)<\/script>/s)[1].trim().replace(/;$/, ""));
  assert.equal(data.name, `Shop ${text}`);
  assert.ok(JSON.stringify(data).split(JSON.stringify(text).slice(1, -1)).length >= 3, "summary and note keep the text");
});

test("SQL evidence reaches the map for local navigation", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-evidence-"));
  try {
    fs.writeFileSync(path.join(repo, "reader.sql"), "SELECT 1;\n");
    fs.mkdirSync(path.join(repo, ".atlas"));
    const sqlEvidence = [{ category: "unresolved reference", source: "reader.sql",
      name: "Core.missing", reason: "no definition", candidates: [] }];
    const sqlObjects = [{ name: "core.unreferenced", path: "reader.sql", kind: "definition" }];
    const model = { name: "Evidence", extensions: [".sql"], sqlEvidence, sqlObjects,
      root: { id: "w", name: "World", children: [{ id: "g", name: "Group", paths: ["**"] }] } };
    const modelPath = path.join(repo, ".atlas", "model.json");
    fs.writeFileSync(modelPath, JSON.stringify(model));
    const out = path.join(repo, "out.html");
    const result = spawnSync(process.execPath, [build, modelPath, "--no-history", "--out", out], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const html = fs.readFileSync(out, "utf8");
    const data = JSON.parse(html.match(/const DATA=(.*?)<\/script>/s)[1].trim().replace(/;$/, ""));
    assert.deepEqual(data.sqlEvidence, sqlEvidence);
    assert.deepEqual(data.sqlObjects, sqlObjects);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("the built page does not load layout or fonts from the network", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-offline-"));
  try {
    fs.mkdirSync(path.join(repo, ".atlas"));
    const model = { name: "Offline", root: { id: "w", name: "World" } };
    const modelPath = path.join(repo, ".atlas", "model.json");
    const output = path.join(repo, ".atlas", "atlas.html");
    fs.writeFileSync(modelPath, JSON.stringify(model));
    const result = spawnSync(process.execPath, [build, modelPath, "--no-history", "--out", output], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const html = fs.readFileSync(output, "utf8");
    assert.doesNotMatch(html, /<script[^>]+src="https?:|<link[^>]+href="https?:/i);
    assert.match(html, /elk\.layout/);
    assert.match(html, /Eclipse Public License - v 2\.0/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
