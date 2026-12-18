import { spawnSync } from "node:child_process";

export function gitOutput(repo, args, allowed = [0]) {
  const result = spawnSync("git", ["-C", repo, "-c", "core.quotepath=false",
    "-c", "diff.external=", ...args], { maxBuffer: Infinity });
  if (!allowed.includes(result.status)) {
    throw new Error(`git ${args[0]} failed: ${result.error?.message || result.stderr.toString().trim()}`);
  }
  return result.stdout.toString("utf8");
}

export function parseChanges(raw, place) {
  const tokens = raw.split("\0");
  const meta = new Map();
  const files = [];
  let out = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i].replace(/^\n/, "");
    if (!token) continue;
    if (token.startsWith(":")) {
      const match = token.match(/^:\d+ \d+ \S+ \S+ ([A-Z])\d*$/);
      if (!match) throw new Error("Unsupported Git raw change record");
      const from = tokens[++i];
      const renamed = match[1] === "R" || match[1] === "C";
      const p = renamed ? tokens[++i] : from;
      meta.set(p, { st: match[1], ...(renamed ? { from } : {}) });
      continue;
    }
    const match = token.match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/);
    if (!match) throw new Error("Unsupported Git numstat record");
    let p = match[3];
    if (!p) { i++; p = tokens[++i]; }
    const info = meta.get(p);
    if (!info) throw new Error("Git status and numstat records disagree");
    const n = place(p) || (info.from && place(info.from));
    if (!n) { out++; continue; }
    files.push({ p, n, add: +match[1] || 0, del: +match[2] || 0, ...info });
  }
  return { files, out };
}

export function parseHistory(raw, place) {
  const tokens = raw.split("\0");
  const records = [];
  let header = null;
  let body = [];
  let pathTokens = 0;
  for (const token of tokens) {
    if (pathTokens) {
      body.push(token);
      pathTokens--;
      continue;
    }
    if (token.startsWith("\x1e")) {
      if (header) records.push({ header, body });
      header = token.slice(1).split("\x1f");
      body = [];
      continue;
    }
    if (!header || !token) continue;
    body.push(token);
    const clean = token.replace(/^\n/, "");
    const status = clean.match(/^:\d+ \d+ \S+ \S+ ([A-Z])\d*$/);
    if (status) pathTokens = /[RC]/.test(status[1]) ? 2 : 1;
    else if (/^(?:\d+|-)\t(?:\d+|-)\t$/.test(clean)) pathTokens = 2;
  }
  if (header) records.push({ header, body });
  return records.map(({ header: [h, sh, a, d, s], body: parts }) => ({
    h, sh, a, d, s, ...parseChanges(parts.join("\0"), place), edges: { add: [], del: [] }
  }));
}
