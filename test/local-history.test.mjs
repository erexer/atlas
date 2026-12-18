import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHistory, parseChanges } from "../skills/atlas/local-history.mjs";

test("history preserves null-delimited paths, renames, and root commits", () => {
  const header = "\x1e0123456789abcdef\x1f01234567\x1fAuthor\x1f2020-01-01T00:00:00Z\x1fSubject\0\n";
  const raw = header
    + ":100644 100644 a b R100\0old name.sql\0new name.sql\0"
    + ":000000 100644 0 b A\0unicode \u00e9.sql\0"
    + "0\t0\t\0old name.sql\0new name.sql\0"
    + "2\t0\tunicode \u00e9.sql\0";
  const [commit] = parseHistory(raw, () => "group");
  assert.equal(commit.files.length, 2);
  assert.deepEqual(commit.files[0], {
    p: "new name.sql", n: "group", add: 0, del: 0, st: "R", from: "old name.sql"
  });
  assert.equal(commit.files[1].p, "unicode \u00e9.sql");
  assert.equal(commit.files[1].st, "A");
});

test("worktree changes preserve binary counts and unmapped totals", () => {
  const raw = ":100644 000000 a 0 D\0old.sql\0"
    + ":100644 100644 a b M\0image.bin\0"
    + "3\t0\told.sql\0-\t-\timage.bin\0";
  const result = parseChanges(raw, (p) => p === "old.sql" ? "group" : null);
  assert.equal(result.out, 1);
  assert.deepEqual(result.files, [{ p: "old.sql", n: "group", add: 3, del: 0, st: "D" }]);
});
