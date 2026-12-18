#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { gitOutput } from "./local-history.mjs";
import { redact } from "./redact.mjs";
import { createLiveServer } from "./live-server.mjs";

export function createLocalServer({ repo, html, history, snapshots, token, compareSql, getStatus }) {
  const entries = new Map([...history.commits, ...history.turns].map((c) => [c.h, c]));
  const sqlCache = new Map();
  return http.createServer(async (req, res) => {
    const port = res.socket.localPort;
    const origin = `http://127.0.0.1:${port}`;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.headers.host !== `127.0.0.1:${port}` || (req.headers.origin && req.headers.origin !== origin)
      || (req.headers["sec-fetch-site"] && !["same-origin", "none"].includes(req.headers["sec-fetch-site"]))) {
      res.writeHead(403).end("Forbidden");
      return;
    }
    if (req.method !== "GET") { res.writeHead(405).end("Method not allowed"); return; }
    const url = new URL(req.url, origin);
    if (url.pathname === `/${token}/`) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
      return;
    }
    if (url.pathname === `/${token}/status` && getStatus) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(getStatus()));
      return;
    }
    const generation = url.searchParams.get("generation");
    if (generation && generation !== history.localBuildId) {
      res.writeHead(409).end("Map generation changed; refresh the page"); return;
    }
    if (url.pathname === `/${token}/sql-history`) {
      if (!compareSql) { res.writeHead(404).end("SQL history is not configured"); return; }
      const first = url.searchParams.get("first"), last = url.searchParams.get("last");
      const a = history.commits.findIndex((item) => item.h === first);
      const b = history.commits.findIndex((item) => item.h === last);
      if (a < 0 || b < a) { res.writeHead(400).end("Invalid timeline selection"); return; }
      const key = `${first}:${last}`;
      try {
        if (!sqlCache.has(key)) {
          if (sqlCache.size >= 16) sqlCache.delete(sqlCache.keys().next().value);
          sqlCache.set(key, compareSql(first, last));
        }
        const result = await sqlCache.get(key);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(result));
      } catch (error) {
        sqlCache.delete(key);
        console.error(`SQL history failed: ${error.message}`);
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" })
          .end(JSON.stringify({ error: "SQL history failed. Check the server output." }));
      }
      return;
    }
    if (url.pathname !== `/${token}/diff`) { res.writeHead(404).end("Not found"); return; }
    const c = entries.get(url.searchParams.get("h"));
    const f = c?.files.find((item) => item.p === url.searchParams.get("p"));
    if (!f) { res.writeHead(404).end("Not found"); return; }
    try {
      let patch;
      if (c.local) {
        patch = snapshots[c.h]?.[f.p];
        if (typeof patch !== "string") throw new Error("Local snapshot is missing; rebuild the map");
      } else {
        const paths = [...new Set([...(f.from ? [f.from] : []), f.p])];
        const common = ["--no-ext-diff", "--no-textconv", "--no-color", "-U3", "-M"];
        let command;
        if (c.ra && c.rb) {
          if (!/^refs\/atlas\/turns\/[a-zA-Z0-9._-]+\/[ab]$/.test(c.ra)
            || !/^refs\/atlas\/turns\/[a-zA-Z0-9._-]+\/[ab]$/.test(c.rb)) throw new Error("Invalid turn reference");
          command = ["diff", ...common, c.ra, c.rb];
        } else {
          if (!/^[0-9a-f]{40,64}$/.test(c.h)) throw new Error("Invalid commit");
          command = ["show", "--format=", "--diff-merges=first-parent", "--root", ...common, c.h];
        }
        patch = redact(gitOutput(repo, ["--literal-pathspecs", ...command, "--", ...paths]));
      }
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ patch }));
    } catch (error) {
      console.error(`Diff failed: ${error.message}`);
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" })
        .end(JSON.stringify({ error: "Diff failed. Check the server output." }));
    }
  });
}

function loadGeneration({ htmlPath, repo, token, python, analyzer, getStatus }) {
  const html = fs.readFileSync(htmlPath, "utf8");
  const match = html.match(/<script>const DATA=([\s\S]*?)<\/script>/);
  if (!match) throw new Error("Atlas page data is missing");
  const data = JSON.parse(match[1]);
  if (!data.history?.localDiffs) throw new Error("Rebuild the map with --local-diffs");
  const snapshotFile = JSON.parse(fs.readFileSync(path.join(path.dirname(htmlPath), "local-diff-snapshots.json"), "utf8"));
  if (snapshotFile.id !== data.history.localBuildId) throw new Error("Map and local snapshots do not match; rebuild the map");
  const snapshots = snapshotFile.snapshots;
  let sqlSnapshot;
  if (python) {
    if (!data.history.sqlHistory) throw new Error("Rebuild the map with --sql-history");
    sqlSnapshot = fs.readFileSync(path.join(path.dirname(htmlPath), "sql-history-snapshots.json"), "utf8");
    if (JSON.parse(sqlSnapshot).id !== data.history.localBuildId) throw new Error("Map and SQL snapshots do not match; rebuild the map");
  }
  const compareSql = python ? (first, last) => new Promise((resolve, reject) => {
    const child = execFile(python, [analyzer, repo, first, last, "-"], { maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) { reject(new Error(`${error.message}: ${stderr.trim()}`)); return; }
        try { resolve(JSON.parse(stdout)); } catch (parseError) { reject(parseError); }
      });
    child.stdin.on("error", reject);
    child.stdin.end(sqlSnapshot);
  }) : undefined;
  return createLocalServer({ repo, html, history: data.history, snapshots, token, compareSql, getStatus });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [htmlArg, repoArg, ...flags] = process.argv.slice(2);
  if (!htmlArg || !repoArg) throw new Error("Usage: node local-server.mjs <atlas.html> <repository> [--sql-history <python> <analyzer.py>] [--watch <status.json>]");
  let python, analyzer, watch;
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] === "--sql-history" && flags[i + 1] && flags[i + 2]) {
      python = flags[++i]; analyzer = flags[++i];
    } else if (flags[i] === "--watch" && flags[i + 1]) watch = path.resolve(flags[++i]);
    else throw new Error(`Unknown or incomplete option: ${flags[i]}`);
  }
  const htmlPath = path.resolve(htmlArg), repo = path.resolve(repoArg);
  const root = gitOutput(repo, ["rev-parse", "--show-toplevel"]).trim();
  if (fs.realpathSync(root) !== fs.realpathSync(repo)) throw new Error("Repository must be its Git worktree root");
  const token = randomBytes(24).toString("hex");
  const server = watch ? createLiveServer({
    readStatus: () => JSON.parse(fs.readFileSync(watch, "utf8")),
    load: (generation, getStatus) => {
      if (!/^[0-9a-f]{32}$/.test(generation)) throw new Error("Invalid Atlas generation");
      const current = path.join(path.dirname(watch), "generations", generation, "atlas.html");
      return loadGeneration({ htmlPath: current, repo, token, python, analyzer, getStatus });
    }
  }) : loadGeneration({ htmlPath, repo, token, python, analyzer });
  server.listen(0, "127.0.0.1", () => console.log(`Atlas: http://127.0.0.1:${server.address().port}/${token}/`));
}
