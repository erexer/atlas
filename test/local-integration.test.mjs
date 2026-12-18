import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createLocalServer } from "../skills/atlas/local-server.mjs";

const build = fileURLToPath(new URL("../skills/atlas/build.mjs", import.meta.url));

test("local snapshots must be ignored and cannot be shared", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-local-guard-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["-C", repo, "init", "-q"]);
  fs.mkdirSync(path.join(repo, ".atlas"));
  const modelPath = path.join(repo, ".atlas", "model.json");
  fs.writeFileSync(modelPath, JSON.stringify({ name: "Guard", root: { id: "w", name: "World" } }));
  const ignored = spawnSync(process.execPath, [build, modelPath, "--local-diffs"], { encoding: "utf8" });
  assert.notEqual(ignored.status, 0);
  assert.match(ignored.stderr, /Ignore local-diff-snapshots/);
  const shared = spawnSync(process.execPath, [build, modelPath, "--local-diffs", "--share"], { encoding: "utf8" });
  assert.notEqual(shared.status, 0);
  assert.match(shared.stderr, /cannot be combined/);
});

test("SQL snapshot capture is associated with its local build", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-sql-capture-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "Atlas test");
  git("config", "user.email", "atlas-test@example.invalid");
  fs.writeFileSync(path.join(repo, "main.sql"), "SELECT 1;\n");
  git("add", "main.sql");
  git("commit", "-qm", "root");
  fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), "\n.atlas/\n");
  fs.mkdirSync(path.join(repo, ".atlas"));
  const modelPath = path.join(repo, ".atlas", "model.json");
  fs.writeFileSync(modelPath, JSON.stringify({ name: "SQL", extensions: [".sql"],
    root: { id: "w", name: "World", children: [{ id: "g", name: "Group", paths: ["**"] }] } }));
  const analyzer = path.join(repo, ".atlas", "capture.cjs");
  const head = git("rev-parse", "HEAD").trim();
  fs.writeFileSync(analyzer, `process.stdout.write(JSON.stringify({head:${JSON.stringify(head)},states:{index:{},tracked:{},working:{}}}));`);
  execFileSync(process.execPath, [build, modelPath, "--local-diffs", "--sql-history", process.execPath, analyzer], { stdio: "pipe" });
  const html = fs.readFileSync(path.join(repo, ".atlas", "atlas.html"), "utf8");
  const data = JSON.parse(html.match(/<script>const DATA=([\s\S]*?)<\/script>/)[1]);
  const sqlSnapshot = JSON.parse(fs.readFileSync(path.join(repo, ".atlas", "sql-history-snapshots.json"), "utf8"));
  assert.equal(sqlSnapshot.id, data.history.localBuildId);
  assert.equal(sqlSnapshot.head, head);
  assert.equal(data.history.sqlHistory, true);
});

test("full history and local snapshots serve complete mapped diffs", async (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-local-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: "pipe" });
  const write = (name, value) => fs.writeFileSync(path.join(repo, name), value);
  git("init", "-q");
  git("config", "user.name", "Atlas test");
  git("config", "user.email", "atlas-test@example.invalid");
  fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), "\n.atlas/\n");
  write("old name.sql", "old\n");
  write("large.sql", "before\n");
  write("image.bin", Buffer.from([0, 1, 2]));
  git("add", ".");
  git("commit", "-qm", "root");
  git("mv", "old name.sql", "new name.sql");
  write("large.sql", "new line\n".repeat(15000));
  write("image.bin", Buffer.from([0, 1, 3]));
  git("add", ".");
  git("commit", "-qm", "rename and large patch");
  const latest = git("rev-parse", "HEAD").trim();
  const root = git("rev-parse", "HEAD^").trim();
  git("rm", "new name.sql");
  write("large.sql", "staged change\n");
  git("add", "large.sql");
  write("large.sql", "unstaged change\n");
  write("new file.sql", "untracked change\n++increment\n");
  write("secret.sql", "password='example-fake-value'\n");
  fs.mkdirSync(path.join(repo, ".atlas"));
  const model = { name: "Local", extensions: [".sql", ".bin"], root: { id: "w", name: "World", children: [{ id: "g", name: "Group", paths: ["**"] }] } };
  const modelPath = path.join(repo, ".atlas", "model.json");
  fs.writeFileSync(modelPath, JSON.stringify(model));
  execFileSync(process.execPath, [build, modelPath, "--local-diffs"], { stdio: "pipe" });
  const html = fs.readFileSync(path.join(repo, ".atlas", "atlas.html"), "utf8");
  const data = JSON.parse(html.match(/<script>const DATA=([\s\S]*?)<\/script>/)[1]);
  const snapshotFile = JSON.parse(fs.readFileSync(path.join(repo, ".atlas", "local-diff-snapshots.json"), "utf8"));
  assert.equal(snapshotFile.id, data.history.localBuildId);
  const snapshots = snapshotFile.snapshots;
  assert.deepEqual(data.history.commits.filter((c) => !c.local).map((c) => c.h), [root, latest]);
  assert.deepEqual(data.history.commits.filter((c) => c.local).map((c) => c.h), ["local-staged", "local-unstaged", "local-untracked"]);
  const rename = data.history.commits.find((c) => c.h === latest).files.find((f) => f.p === "new name.sql");
  assert.equal(rename.from, "old name.sql");
  assert.equal(rename.st, "R");
  assert.ok(snapshots["local-staged"]["large.sql"].includes("+staged change"));
  assert.ok(snapshots["local-unstaged"]["large.sql"].includes("+unstaged change"));
  assert.ok(snapshots["local-untracked"]["new file.sql"].includes("+untracked change"));
  const untracked = data.history.commits.find((c) => c.h === "local-untracked");
  assert.equal(untracked.files.find((f) => f.p === "new file.sql").add, 2);
  assert.ok(snapshots["local-untracked"]["secret.sql"].includes("[secret removed]"));
  assert.ok(!snapshots["local-untracked"]["secret.sql"].includes("example-fake-value"));

  const server = createLocalServer({ repo, html, history: data.history, snapshots, token: "test" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}/test/diff`;
  for (const [hash, name] of [[root, "old name.sql"], [latest, "new name.sql"], [latest, "large.sql"], [latest, "image.bin"]]) {
    const url = new URL(origin); url.searchParams.set("h", hash); url.searchParams.set("p", name);
    const response = await fetch(url);
    assert.equal(response.status, 200);
    const patch = (await response.json()).patch;
    const f = data.history.commits.find((c) => c.h === hash).files.find((item) => item.p === name);
    const expected = git("--literal-pathspecs", "show", "--format=", "--diff-merges=first-parent", "--root",
      "--no-ext-diff", "--no-textconv", "--no-color", "-U3", "-M", hash, "--", ...(f.from ? [f.from] : []), f.p);
    assert.equal(patch, expected);
    if (name === "large.sql") assert.ok(patch.length > 100000);
    if (name === "image.bin") assert.match(patch, /Binary files .* differ/);
  }
});
