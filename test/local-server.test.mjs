import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createLocalServer } from "../skills/atlas/local-server.mjs";
import { createLiveServer } from "../skills/atlas/live-server.mjs";

test("local diff server only exposes allowed snapshot paths to its own origin", async (t) => {
  const history = { commits: [{ h: "local-staged", files: [{ p: "a.sql" }], local: true }], turns: [] };
  const server = createLocalServer({ repo: ".", html: "<html></html>", history,
    snapshots: { "local-staged": { "a.sql": "+sample\n" } }, token: "test-token" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const url = `${origin}/test-token/diff?h=local-staged&p=a.sql`;
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).patch, "+sample\n");
  assert.equal((await fetch(`${origin}/wrong/diff?h=local-staged&p=a.sql`)).status, 404);
  assert.equal((await fetch(`${origin}/test-token/diff?h=local-staged&p=other.sql`)).status, 404);
  assert.equal((await fetch(url, { headers: { Origin: "https://example.invalid" } })).status, 403);
  const status = await new Promise((resolve, reject) => {
    http.get(url, { headers: { Host: "attacker.invalid" } }, (res) => { res.resume(); resolve(res.statusCode); }).on("error", reject);
  });

  assert.equal(status, 403);
});

test("SQL history compares only authorized ordered timeline selections", async (t) => {
  const first = "a".repeat(40), last = "b".repeat(40), calls = [];
  const history = { commits: [{ h: first }, { h: last }], turns: [] };
  const server = createLocalServer({ repo: ".", html: "<html></html>", history, snapshots: {}, token: "test",
    compareSql: async (a, b) => { calls.push([a, b]); return { added: [], removed: [] }; } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}/test/sql-history`;
  const valid = `${origin}?first=${first}&last=${last}`;
  assert.equal((await fetch(valid)).status, 200);
  assert.equal((await fetch(valid)).status, 200);
  assert.deepEqual(calls, [[first, last]]);
  assert.equal((await fetch(`${origin}?first=${last}&last=${first}`)).status, 400);
  assert.equal((await fetch(`${origin}?first=${first}&last=${"c".repeat(40)}`)).status, 400);
  assert.equal((await fetch(valid, { headers: { Origin: "https://example.invalid" } })).status, 403);
});

test("live server switches complete generations on one URL", async (t) => {
  let state = { generation: "one", status: "ready", built: "now" };
  const load = (generation, getStatus) => createLocalServer({
    repo: ".", html: generation, history: { commits: [], turns: [], localBuildId: generation },
    snapshots: {}, token: "test", getStatus
  });
  const server = createLiveServer({ readStatus: () => state, load });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/test/`;
  assert.equal(await (await fetch(base)).text(), "one");
  state = { generation: "two", status: "ready", built: "later" };
  assert.equal(await (await fetch(base)).text(), "two");
  assert.equal((await (await fetch(`${base}status`)).json()).generation, "two");
});

test("live server keeps the last generation when a new one cannot load", async (t) => {
  let state = { generation: "one", status: "ready" };
  const error = t.mock.method(console, "error", () => {});
  const load = (generation, getStatus) => {
    if (generation === "broken") throw new Error("incomplete generation");
    return createLocalServer({ repo: ".", html: generation,
      history: { commits: [], turns: [], localBuildId: generation }, snapshots: {}, token: "test", getStatus });
  };
  const server = createLiveServer({ readStatus: () => state, load });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/test/`;
  assert.equal(await (await fetch(base)).text(), "one");
  state = { generation: "broken", status: "ready" };
  assert.equal(await (await fetch(base)).text(), "one");
  const status = await (await fetch(`${base}status`)).json();
  assert.equal(status.status, "error");
  assert.equal(status.generation, "one");
  assert.ok(error.mock.calls.length);
  assert.equal((await fetch(`${base}diff?generation=broken`)).status, 409);
});
