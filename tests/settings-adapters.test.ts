import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  CONFIGURATION_FORMAT,
  SETTINGS_KEYS,
  projectConfiguration,
} from "@ekphrasis/configuration";

import { ProfileError } from "../src/errors.js";
import { EkphrasisSettingsAdapter } from "../src/infrastructure/settings/ekphrasisSettingsAdapter.js";
import { FullCalendarRemasteredSettingsAdapter } from "../src/infrastructure/settings/fullCalendarRemasteredSettingsAdapter.js";
import { createSettingsAdapters } from "../src/infrastructure/settings/settingsAdapters.js";
import { SieveSettingsAdapter } from "../src/infrastructure/settings/sieveSettingsAdapter.js";

/** Write a configuration of Ekphrasis below `root`, declaring the format that the package names. */
async function writeEkphrasisConfiguration(
  root: string,
  fields: Record<string, unknown>,
): Promise<{
  readonly source: string;
  readonly document: Record<string, unknown>;
}> {
  const source = join(root, "ekphrasis.yml");
  const document = { _schema: CONFIGURATION_FORMAT, ...fields };
  await writeFile(source, JSON.stringify(document));
  return { source, document };
}

test("passes on every setting that Ekphrasis projects", async () => {
  const root = await mkdtemp(join(tmpdir(), "ekphrasis-settings-"));
  const destination = join(root, "data.json");
  const { source, document } = await writeEkphrasisConfiguration(root, {
    schema_registry: "specs/schema-registry.yml",
    anagraphe_configuration: "anagraphe.yml",
    path_rules: [
      {
        pattern: "units/**/unit.yml",
        schema: "schemas/unit.schema.yaml",
      },
    ],
    commit_delay: 1000,
  });
  await new EkphrasisSettingsAdapter().project(source, destination, {
    consumerRoot: root,
    root,
  });
  const native = JSON.parse(await readFile(destination, "utf8")) as Record<
    string,
    unknown
  >;
  assert.deepEqual(native, projectConfiguration(document, ""));
  const anagraphe = SETTINGS_KEYS["anagraphe_configuration"];
  assert.ok(anagraphe !== undefined);
  assert.equal(native[anagraphe], "anagraphe.yml");
});

test("passes on the Ekphrasis paths rewritten into the vault", async () => {
  const vault = await mkdtemp(join(tmpdir(), "ekphrasis-vault-"));
  const root = join(vault, "units", "sample");
  await mkdir(root, { recursive: true });
  const destination = join(vault, "data.json");
  const { source, document } = await writeEkphrasisConfiguration(root, {
    schema_registry: "specs/schema-registry.yml",
    path_rules: [
      {
        pattern: "**/{lexicon,*.lexicon}.yml",
        schema: "schemas/lexicon.schema.yaml",
      },
    ],
    excluded_paths: ["drafts/**"],
    commit_delay: 250,
  });
  const adapter = new EkphrasisSettingsAdapter();
  await adapter.project(source, destination, { consumerRoot: vault, root });
  assert.deepEqual(
    JSON.parse(await readFile(destination, "utf8")),
    projectConfiguration(document, "units/sample"),
  );
  await assert.rejects(
    adapter.project(source, destination, { consumerRoot: root, root: vault }),
    (error: Error) => {
      assert.ok(error instanceof ProfileError);
      assert.ok(error.message.includes(source));
      return true;
    },
  );
});

test("refuses an Ekphrasis configuration that its package rejects", async () => {
  const root = await mkdtemp(join(tmpdir(), "invalid-settings-"));
  const destination = join(root, "data.json");
  const adapter = new EkphrasisSettingsAdapter();
  const context = { consumerRoot: root, root };

  const malformed = join(root, "malformed.yml");
  await writeFile(malformed, "field: [\n");
  await assert.rejects(adapter.project(malformed, destination, context), {
    name: "ProfileError",
    message: new RegExp(`${malformed}.*not valid YAML`),
  });

  for (const [fields, cause] of [
    [{ commit_delay: 0 }, /\/commit_delay: must be >= 250/],
    [{ schema_registry: "../outside.yml" }, /\/schema_registry: /],
    [{ commit_dely: 1000 }, /additional properties/],
  ] as const) {
    const { source } = await writeEkphrasisConfiguration(root, fields);
    await assert.rejects(
      adapter.project(source, destination, context),
      (error: Error) => {
        assert.ok(error instanceof ProfileError);
        assert.ok(error.message.includes(source));
        assert.match(error.message, cause);
        return true;
      },
    );
  }

  const unbound = join(root, "unbound.yml");
  await writeFile(unbound, "commit_delay: 1000\n");
  await assert.rejects(adapter.project(unbound, destination, context), {
    name: "ProfileError",
    message: /required property '_schema'/,
  });
});

test("projects the Full Calendar Tasks workflow without credentials", async () => {
  const root = await mkdtemp(join(tmpdir(), "full-calendar-settings-"));
  const source = join(root, "full-calendar.yml");
  const destination = join(root, "data.json");
  await writeFile(
    source,
    [
      "_schema: full-calendar:configuration@1",
      "calendar_source:",
      "  id: tasks_1",
      "  name: Obsidian Tasks",
      '  color: "#3b82f6"',
      "interface:",
      "  first_day: 1",
      "  time_format_24h: true",
      "  weather_hidden: true",
      "  display_timezone: Pacific/Auckland",
      "tasks:",
      "  backlog_date_target: scheduledDate",
      "  calendar_display_date_target: scheduledDate",
      "  open_edit_modal_after_backlog_drop: false",
      "  task_display_format: dayPlanner",
      "  include_global_query_in_backlog: true",
      '  backlog_query: ""',
      "",
    ].join("\n"),
  );
  const adapter = new FullCalendarRemasteredSettingsAdapter();
  await adapter.project(source, destination);
  const outputText = await readFile(destination, "utf8");
  const output = JSON.parse(outputText) as Record<string, unknown>;
  assert.deepEqual(
    output,
    JSON.parse(
      await readFile(
        join(
          import.meta.dirname,
          "fixtures",
          "full-calendar-remastered-0.13.7.json",
        ),
        "utf8",
      ),
    ),
  );
  assert.deepEqual(output.calendarSources, [
    {
      type: "tasks",
      name: "Obsidian Tasks",
      color: "#3b82f6",
      id: "tasks_1",
    },
  ]);
  assert.deepEqual(output.tasksIntegration, {
    backlogDateTarget: "scheduledDate",
    calendarDisplayDateTarget: "scheduledDate",
    openEditModalAfterBacklogDrop: false,
    taskDisplayFormat: "dayPlanner",
    includeGlobalQueryInBacklog: true,
    backlogQuery: "",
  });
  assert.equal(output.displayTimezone, "Pacific/Auckland");
  assert.equal(output.lastSystemTimezone, "Pacific/Auckland");
  assert.deepEqual(output.googleAccounts, []);
  assert.deepEqual(output.microsoftAccounts, []);
  assert.deepEqual(output.apiTokens, {});
  assert.equal(
    (output.agent as { enabled: boolean; apiKey: string }).enabled,
    false,
  );
  assert.equal(
    (output.agent as { enabled: boolean; apiKey: string }).apiKey,
    "",
  );

  const updatedAdapter =
    createSettingsAdapters()["full-calendar-remastered@0.13.8"];
  assert.ok(updatedAdapter);
  await updatedAdapter.project(source, destination, {
    consumerRoot: root,
    root,
  });
  assert.deepEqual(JSON.parse(await readFile(destination, "utf8")), {
    ...output,
    currentVersion: "0.13.8",
    agent: {
      enabled: false,
      endpointUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKey: "",
      mode: "byok",
      specUrl:
        "https://fcr-cdn.plugin-fcr.workers.dev/assets/agent/agent-spec.md",
      maxRetries: 3,
      timeoutMs: 60000,
    },
  });
});

test("rejects a settings adapter assigned to an incompatible plugin bundle", () => {
  const fullCalendar = new FullCalendarRemasteredSettingsAdapter();
  const base = {
    repository: "https://github.com/example/plugin",
    requirement: "required" as const,
    enabled: true,
    files: {
      "manifest.json": "a".repeat(64),
      "main.js": "b".repeat(64),
    },
    settings: { policy: "machine-local" as const },
  };
  assert.equal(
    fullCalendar.supports({
      ...base,
      id: "another-plugin",
      bundle: { kind: "release", tag: "0.13.7" },
    }),
    false,
  );
  assert.equal(
    fullCalendar.supports({
      ...base,
      id: "full-calendar-remastered",
      bundle: { kind: "release", tag: "0.13.8" },
    }),
    false,
  );
  const updatedAdapter =
    createSettingsAdapters()["full-calendar-remastered@0.13.8"];
  assert.ok(updatedAdapter);
  for (const [tag, supported] of [
    ["0.13.7", false],
    ["0.13.8", true],
    ["0.13.9", false],
  ] as const) {
    assert.equal(
      updatedAdapter.supports({
        ...base,
        id: "full-calendar-remastered",
        bundle: { kind: "release", tag },
      }),
      supported,
    );
  }
});

test("rejects an invalid Full Calendar display time zone", async () => {
  const root = await mkdtemp(join(tmpdir(), "invalid-time-zone-"));
  const source = join(root, "full-calendar.yml");
  const destination = join(root, "data.json");
  await writeFile(
    source,
    [
      "_schema: full-calendar:configuration@1",
      "calendar_source:",
      "  id: tasks_1",
      "  name: Obsidian Tasks",
      '  color: "#3b82f6"',
      "interface:",
      "  first_day: 1",
      "  time_format_24h: true",
      "  weather_hidden: true",
      "  display_timezone: Not/AZone",
      "tasks:",
      "  backlog_date_target: scheduledDate",
      "  calendar_display_date_target: scheduledDate",
      "  open_edit_modal_after_backlog_drop: false",
      "  task_display_format: dayPlanner",
      "  include_global_query_in_backlog: true",
      '  backlog_query: ""',
      "",
    ].join("\n"),
  );
  await assert.rejects(
    new FullCalendarRemasteredSettingsAdapter().project(source, destination),
    ProfileError,
  );
});

test("projects exact Sieve rules for unselected project directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "sieve-settings-"));
  await writeProject(root, "selected-directory", "selected-project");
  await writeProject(root, "unselected-directory", "unselected-project");
  await mkdir(join(root, "units", "unbound"), { recursive: true });
  await writeFile(join(root, "units", "overview.txt"), "overview\n");
  const source = join(root, "sieve.yml");
  const destination = join(root, "data.json");
  await writeFile(
    source,
    [
      "_schema: sieve:configuration@1",
      "projects_root: units",
      "specification_file: unit.yml",
      "selected_project_ids:",
      "  - selected-project",
      "",
    ].join("\n"),
  );

  const adapters = createSettingsAdapters();
  for (const key of ["sieve@1.0.2", "sieve@1.0.5"]) {
    const adapter = adapters[key];
    assert.ok(adapter, key);
    await adapter.project(source, destination, { consumerRoot: root, root });
    assert.deepEqual(JSON.parse(await readFile(destination, "utf8")), {
      schemaVersion: 1,
      rules: "/units/unselected-directory\n",
      displayName: "",
    });
  }
});

test("projects empty Sieve rules when every project is selected", async () => {
  const root = await mkdtemp(join(tmpdir(), "sieve-settings-"));
  await writeProject(root, "selected-directory", "selected-project");
  const source = join(root, "sieve.yml");
  const destination = join(root, "data.json");
  await writeFile(
    source,
    [
      "_schema: sieve:configuration@1",
      "projects_root: units",
      "specification_file: unit.yml",
      "selected_project_ids:",
      "  - selected-project",
      "",
    ].join("\n"),
  );

  await new SieveSettingsAdapter().project(source, destination, {
    consumerRoot: root,
    root,
  });
  assert.equal(
    (JSON.parse(await readFile(destination, "utf8")) as { rules: string })
      .rules,
    "",
  );
});

test("rejects duplicate Sieve project identifiers", async () => {
  const root = await mkdtemp(join(tmpdir(), "invalid-sieve-settings-"));
  await writeProject(root, "first", "duplicate-project");
  await writeProject(root, "second", "duplicate-project");
  const source = join(root, "sieve.yml");
  const destination = join(root, "data.json");
  await writeFile(
    source,
    [
      "_schema: sieve:configuration@1",
      "projects_root: units",
      "specification_file: unit.yml",
      "selected_project_ids:",
      "  - absent-project",
      "",
    ].join("\n"),
  );
  await assert.rejects(
    new SieveSettingsAdapter().project(source, destination, {
      consumerRoot: root,
      root,
    }),
    ProfileError,
  );
});

test("rejects a selected identifier absent from the project inventory", async () => {
  const root = await mkdtemp(join(tmpdir(), "invalid-sieve-settings-"));
  await writeProject(root, "present", "present-project");
  const source = join(root, "sieve.yml");
  const destination = join(root, "data.json");
  await writeFile(
    source,
    [
      "_schema: sieve:configuration@1",
      "projects_root: units",
      "specification_file: unit.yml",
      "selected_project_ids:",
      "  - absent-project",
      "",
    ].join("\n"),
  );
  await assert.rejects(
    new SieveSettingsAdapter().project(source, destination, {
      consumerRoot: root,
      root,
    }),
    ProfileError,
  );
});

test("rejects duplicate and unsorted selected project identifiers", async () => {
  const root = await mkdtemp(join(tmpdir(), "invalid-sieve-settings-"));
  await writeProject(root, "alpha", "alpha-project");
  await writeProject(root, "beta", "beta-project");
  const source = join(root, "sieve.yml");
  const destination = join(root, "data.json");
  for (const identifiers of [
    ["alpha-project", "alpha-project"],
    ["beta-project", "alpha-project"],
  ]) {
    await writeFile(
      source,
      [
        "_schema: sieve:configuration@1",
        "projects_root: units",
        "specification_file: unit.yml",
        "selected_project_ids:",
        ...identifiers.map((id) => `  - ${id}`),
        "",
      ].join("\n"),
    );
    await assert.rejects(
      new SieveSettingsAdapter().project(source, destination, {
        consumerRoot: root,
        root,
      }),
      ProfileError,
    );
  }
});

test("rejects unsafe project directories and malformed specifications", async () => {
  for (const [directory, contents] of [
    ["unsafe[project]", "identity:\n  id: unsafe-project\n"],
    ["malformed-project", "scope: {}\n"],
  ] as const) {
    const root = await mkdtemp(join(tmpdir(), "invalid-sieve-settings-"));
    const project = join(root, "units", directory);
    await mkdir(project, { recursive: true });
    await writeFile(join(project, "unit.yml"), contents);
    const source = join(root, "sieve.yml");
    const destination = join(root, "data.json");
    await writeFile(
      source,
      [
        "_schema: sieve:configuration@1",
        "projects_root: units",
        "specification_file: unit.yml",
        "selected_project_ids: []",
        "",
      ].join("\n"),
    );
    await assert.rejects(
      new SieveSettingsAdapter().project(source, destination, {
        consumerRoot: root,
        root,
      }),
      ProfileError,
    );
  }
});

test("supports only the declared Sieve release", () => {
  const adapter = new SieveSettingsAdapter();
  const base = {
    id: "sieve",
    repository: "https://github.com/example/sieve",
    requirement: "required" as const,
    enabled: true,
    files: {
      "manifest.json": "a".repeat(64),
      "main.js": "b".repeat(64),
    },
    settings: { policy: "machine-local" as const },
  };
  assert.equal(
    adapter.supports({
      ...base,
      bundle: { kind: "release", tag: "1.0.2" },
    }),
    true,
  );
  assert.equal(
    adapter.supports({
      ...base,
      bundle: { kind: "release", tag: "1.0.3" },
    }),
    false,
  );
  const updatedAdapter = createSettingsAdapters()["sieve@1.0.5"];
  assert.ok(updatedAdapter);
  for (const [tag, supported] of [
    ["1.0.2", false],
    ["1.0.5", true],
    ["1.0.6", false],
  ] as const) {
    assert.equal(
      updatedAdapter.supports({
        ...base,
        bundle: { kind: "release", tag },
      }),
      supported,
    );
  }
});

async function writeProject(
  root: string,
  directory: string,
  id: string,
): Promise<void> {
  const project = join(root, "units", directory);
  await mkdir(project, { recursive: true });
  await writeFile(join(project, "unit.yml"), `identity:\n  id: ${id}\n`);
}
