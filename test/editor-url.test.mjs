import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const build = fileURLToPath(new URL("../skills/atlas/build.mjs", import.meta.url));

function buildWith(t, extra, args = []) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-editor-url-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "Atlas test");
  git("config", "user.email", "atlas-test@example.invalid");
  fs.writeFileSync(path.join(repo, "main.js"), "export const value = 1;\n");
  git("add", "main.js");
  git("commit", "-qm", "Add fixture file");
  fs.mkdirSync(path.join(repo, ".atlas"));
  fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), "\n.atlas/\n");
  const model = { name: "Editor URL", root: { id: "world", name: "World", children: [{ id: "group", name: "Group", paths: ["**"] }] }, ...extra };
  const modelPath = path.join(repo, ".atlas", "model.json");
  const output = path.join(repo, ".atlas", "atlas.html");
  fs.writeFileSync(modelPath, JSON.stringify(model));
  execFileSync(process.execPath, [build, modelPath, "--out", output, ...args], { stdio: "pipe" });
  const html = fs.readFileSync(output, "utf8");
  const data = JSON.parse(html.match(/const DATA=(.*?)<\/script>/s)[1].trim().replace(/;$/, ""));
  return { repo, html, data };
}

test("local editor opt-in overrides a disabled editor without changing the model", (t) => {
  const { data } = buildWith(t, { editorUrl: "" }, ["--local-diffs", "--local-editor"]);
  assert.equal(data.history.editorUrl, "vscode://file/{path}:{line}");
  assert.ok(data.history.repoPath);
});

test("the editor link defaults to VS Code with the repo path", (t) => {
  const { repo, data } = buildWith(t, {});
  assert.equal(data.history.editorUrl, "vscode://file/{path}:{line}");
  assert.ok([repo, fs.realpathSync(repo)].includes(data.history.repoPath));
});

test('"editorUrl": "" keeps the absolute repo path out of the page', (t) => {
  const { repo, html, data } = buildWith(t, { editorUrl: "" });
  assert.equal(data.history.editorUrl, "");
  assert.ok(!("repoPath" in data.history));
  for (const p of [repo, fs.realpathSync(repo)]) assert.ok(!html.includes(p), `page contains ${p}`);
});

test('"editorUrl": false hides the link like ""', (t) => {
  const { data } = buildWith(t, { editorUrl: false });
  assert.equal(data.history.editorUrl, "");
  assert.ok(!("repoPath" in data.history));
});

test("a custom editor template is passed through", (t) => {
  const { repo, data } = buildWith(t, { editorUrl: "idea://open?file={path}&line={line}" });
  assert.equal(data.history.editorUrl, "idea://open?file={path}&line={line}");
  assert.ok([repo, fs.realpathSync(repo)].includes(data.history.repoPath));
});

test("--share leaves the local path out even with the default editor link", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-share-"));
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  git("init", "-q"); git("config", "user.name", "t"); git("config", "user.email", "t@example.invalid");
  fs.writeFileSync(path.join(repo, "main.js"), "export const v = 1;\n"); git("add", "main.js"); git("commit", "-qm", "one");
  fs.mkdirSync(path.join(repo, ".atlas"));
  const modelPath = path.join(repo, ".atlas", "model.json"), out = path.join(repo, ".atlas", "share", "atlas.html");
  fs.writeFileSync(modelPath, JSON.stringify({ name: "S", root: { id: "w", name: "W", children: [{ id: "g", name: "G", paths: ["**"] }] } }));
  execFileSync(process.execPath, [build, modelPath, "--share", "--out", out], { stdio: "pipe" });
  const html = fs.readFileSync(out, "utf8");
  for (const p of [repo, fs.realpathSync(repo)]) assert.ok(!html.includes(p), `page contains ${p}`);
  assert.equal(JSON.parse(html.match(/const DATA=(.*?)<\/script>/s)[1].trim()).history.editorUrl, "");
  fs.rmSync(repo, { recursive: true, force: true });
});
