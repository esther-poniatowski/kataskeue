import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import { splitLocationName, violations } from "@elenchos/profile";

import {
  CHECK_RULES,
  fileStep,
  folderStep,
  type CheckOutcome,
} from "../src/application/checkSteps.js";
import {
  artifactUri,
  logicalName,
  pathWithin,
  sarifLog,
} from "../src/infrastructure/sarifLog.js";

const root = "/consumer";
const options = { root, version: "0.1.0" };
const receipt = join(root, "vault", ".obsidian", "plugin-installation.json");

interface Result {
  readonly ruleId: string;
  readonly level: string;
  readonly message: { readonly text: string };
  readonly locations: readonly {
    readonly physicalLocation: {
      readonly artifactLocation: { readonly uri: string };
    };
    readonly logicalLocations: readonly { readonly name: string }[];
  }[];
}

interface Run {
  readonly tool: {
    readonly driver: {
      readonly name: string;
      readonly version: string;
      readonly rules: readonly { readonly id: string }[];
    };
  };
  readonly invocations: readonly {
    readonly executionSuccessful: boolean;
    readonly toolExecutionNotifications?: readonly {
      readonly level: string;
    }[];
  }[];
  readonly results?: readonly Result[];
  readonly columnKind: string;
}

function onlyRun(outcome: CheckOutcome): Run {
  const log = sarifLog(outcome, options) as { runs: readonly Run[] };
  assert.equal(log.runs.length, 1);
  return log.runs[0]!;
}

/** Return the content of `result`: its rule, its message and its location. */
function content(result: Result | undefined) {
  assert.ok(result !== undefined);
  assert.equal(result.locations.length, 1);
  const location = result.locations[0]!;
  return {
    ruleId: result.ruleId,
    level: result.level,
    message: result.message.text,
    uri: location.physicalLocation.artifactLocation.uri,
    ...splitLocationName(location.logicalLocations[0]!.name),
  };
}

const outcomes: Record<string, CheckOutcome> = {
  "complete check": { kind: "complete" },
  "drift at a locus of a file": {
    kind: "drift",
    step: fileStep("receipt/profile", receipt, "/profile_digest"),
    message: "installation receipt belongs to another canonical profile",
  },
  "drift at a folder": {
    kind: "drift",
    step: folderStep("plugin/files", join(root, "plugins", "sample")),
    message: "runtime files differ",
  },
  "drift at the root": {
    kind: "drift",
    step: folderStep("plugins/directories", root),
    message: "plugin folders differ",
  },
  "drift at a path holding #, %, a space, : and @": {
    kind: "drift",
    step: fileStep("plugin/mutable-json", join(root, "a#b%c d:e@f.json")),
    message: "not a regular JSON file",
  },
  "failure after the first step": {
    kind: "failed",
    started: true,
    message: "EACCES",
  },
  "failure before the first step": {
    kind: "failed",
    started: false,
    message: "lock",
  },
};

for (const [name, outcome] of Object.entries(outcomes)) {
  test(`the log of a ${name} conforms to the findings profile`, () => {
    assert.deepEqual(violations(sarifLog(outcome, options)), []);
  });
}

test("a complete check writes a successful run without results", () => {
  const run = onlyRun(outcomes["complete check"]!);
  assert.equal(run.tool.driver.name, "kataskeue");
  assert.equal(run.tool.driver.version, "0.1.0");
  assert.deepEqual(
    run.tool.driver.rules.map((rule) => rule.id),
    Object.keys(CHECK_RULES),
  );
  assert.deepEqual(run.invocations, [{ executionSuccessful: true }]);
  assert.deepEqual(run.results, []);
  assert.equal(run.columnKind, "utf16CodeUnits");
});

test("a drift writes one located result in an incomplete run", () => {
  const run = onlyRun(outcomes["drift at a locus of a file"]!);
  assert.equal(run.invocations[0]?.executionSuccessful, false);
  assert.equal(
    run.invocations[0]?.toolExecutionNotifications?.[0]?.level,
    "error",
  );
  assert.equal(run.results?.length, 1);
  assert.deepEqual(content(run.results?.[0]), {
    ruleId: "receipt/profile",
    level: "error",
    message: "installation receipt belongs to another canonical profile",
    uri: "vault/.obsidian/plugin-installation.json",
    resource: "path:vault/.obsidian/plugin-installation.json",
    locus: "/profile_digest",
  });
});

test("a failed check omits its results only when no step began", () => {
  const before = onlyRun(outcomes["failure before the first step"]!);
  assert.equal("results" in before, false);
  assert.equal(before.invocations[0]?.executionSuccessful, false);
  const during = onlyRun(outcomes["failure after the first step"]!);
  assert.deepEqual(during.results, []);
});

test("a folder ends with a slash, and the root is written ./", () => {
  const plugin = folderStep("plugin/files", join(root, "plugins", "sample"));
  assert.deepEqual(splitLocationName(logicalName(plugin, root)), {
    resource: "path:plugins/sample/",
    locus: "",
  });
  assert.equal(artifactUri(plugin, root), "plugins/sample/");
  assert.equal(
    splitLocationName(logicalName(folderStep("plugin/files", root), root))
      .resource,
    "path:./",
  );
});

test("the resource keeps the path, and the URI encodes each segment", () => {
  const step = fileStep("plugin/mutable-json", join(root, "a#b%c d:e@f.json"));
  assert.equal(
    splitLocationName(logicalName(step, root)).resource,
    "path:a#b%c d:e@f.json",
  );
  assert.equal(artifactUri(step, root), "a%23b%25c%20d%3Ae@f.json");
});

test("a path outside the root is rejected", () => {
  assert.equal(pathWithin(root, "/elsewhere/vault"), undefined);
  assert.equal(pathWithin(root, join(root, "..vault")), "..vault");
  assert.throws(
    () => logicalName(fileStep("receipt/absent", "/elsewhere/r.json"), root),
    /outside the root/,
  );
});
