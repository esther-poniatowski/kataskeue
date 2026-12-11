import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { GitTrackingInspector } from "../src/infrastructure/gitTrackingInspector.js";

/**
 * Return a Git work tree whose root folder `vault` lies one folder below the top of the
 * repository, as a vault inside a larger repository does, with one tracked and one untracked file.
 */
async function nestedVault(): Promise<{ top: string; vault: string }> {
  const top = await mkdtemp(join(tmpdir(), "kataskeue-git-"));
  execFileSync("git", ["init", "-q"], { cwd: top });
  const vault = join(top, "vault");
  await mkdir(join(vault, ".obsidian", "plugins", "a"), { recursive: true });
  await mkdir(join(vault, ".obsidian", "plugins", "b"), { recursive: true });
  await writeFile(
    join(vault, ".obsidian", "plugins", "a", "data.json"),
    "{}\n",
  );
  await writeFile(
    join(vault, ".obsidian", "plugins", "b", "data.json"),
    "{}\n",
  );
  execFileSync("git", ["add", "vault/.obsidian/plugins/a/data.json"], {
    cwd: top,
  });
  return { top, vault };
}

test("answers tracking from the index for paths relative to the root", async () => {
  const { top, vault } = await nestedVault();
  const inspector = new GitTrackingInspector();
  const index = await readFile(join(top, ".git", "index"));
  assert.deepEqual(await inspector.availability(vault), { available: true });
  assert.equal(
    await inspector.tracks(vault, ".obsidian/plugins/a/data.json"),
    true,
  );
  assert.equal(
    await inspector.tracks(vault, ".obsidian/plugins/b/data.json"),
    false,
  );
  assert.equal(
    await inspector.tracks(vault, ".obsidian/plugins/c/data.json"),
    false,
  );
  assert.deepEqual(await readFile(join(top, ".git", "index")), index);
});

test("reads a pathspec character of a path literally", async () => {
  const { vault } = await nestedVault();
  const inspector = new GitTrackingInspector();
  assert.equal(
    await inspector.tracks(vault, ".obsidian/plugins/*/data.json"),
    false,
  );
});

test("says why tracking is unavailable outside a work tree", async () => {
  const outside = await mkdtemp(join(tmpdir(), "kataskeue-no-git-"));
  const answer = await new GitTrackingInspector().availability(outside);
  assert.equal(answer.available, false);
  assert.match(
    answer.available ? "" : answer.reason,
    /is not inside a Git work tree/,
  );
});

test("says why tracking is unavailable without Git", async () => {
  const { vault } = await nestedVault();
  const answer = await new GitTrackingInspector(
    "kataskeue-absent-git-executable",
  ).availability(vault);
  assert.equal(answer.available, false);
  assert.match(answer.available ? "" : answer.reason, /Git is unavailable/);
});
