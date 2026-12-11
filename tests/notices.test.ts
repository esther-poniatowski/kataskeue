import assert from "node:assert/strict";
import test from "node:test";

import { describeNotice } from "../src/application/notices.js";

test("names the plugin and the owned settings that apply resets", () => {
  assert.equal(
    describeNotice({
      kind: "owned-settings-reset",
      plugin: "ekphrasis",
      keys: ["commitDelay", "schemaRegistry"],
    }),
    "projected settings reset for ekphrasis: commitDelay, schemaRegistry",
  );
});

test("states that check skipped the tracking step, and why", () => {
  assert.equal(
    describeNotice({
      kind: "tracking-skipped",
      reason: "the root /vault is not inside a Git work tree",
    }),
    "native settings tracking skipped: the root /vault is not inside a Git work tree",
  );
});

test("names the plugin and the settings file that apply rewrites", () => {
  assert.equal(
    describeNotice({
      kind: "settings-file-reset",
      plugin: "sieve",
      file: ".obsidian/plugins/sieve/data.json",
    }),
    "projected settings reset for sieve: .obsidian/plugins/sieve/data.json",
  );
});
