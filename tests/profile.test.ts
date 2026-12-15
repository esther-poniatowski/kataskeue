import assert from "node:assert/strict";
import test from "node:test";

import { parseLocalOverrides, parseProfile } from "../src/domain/profile.js";
import { parseLocalSettingsSources } from "../src/domain/localSettingsSources.js";
import { ProfileError } from "../src/errors.js";

const digest = "a".repeat(64);

test("parses a canonical profile", () => {
  const profile = parseProfile({
    _schema: "kataskeue:obsidian-plugins@1",
    runtime: {
      minimum_obsidian: "1.0.0",
      checked_obsidian: "1.14.5",
      checked_installer: "1.14.5",
    },
    plugins: [
      {
        id: "sample-plugin",
        repository: "https://github.com/example/sample-plugin",
        requirement: "required",
        enabled: true,
        bundle: { kind: "release", tag: "1.0.0" },
        files: { "manifest.json": digest, "main.js": digest },
        settings: { policy: "machine-local" },
      },
    ],
  });
  assert.equal(profile.plugins[0]?.id, "sample-plugin");
});

test("rejects an enabled optional plugin", () => {
  assert.throws(
    () =>
      parseProfile({
        _schema: "kataskeue:obsidian-plugins@1",
        runtime: {
          minimum_obsidian: "1.0.0",
          checked_obsidian: "1.14.5",
          checked_installer: "1.14.5",
        },
        plugins: [
          {
            id: "sample-plugin",
            repository: "https://github.com/example/sample-plugin",
            requirement: "optional",
            enabled: true,
            bundle: { kind: "release", tag: "1.0.0" },
            files: { "manifest.json": digest, "main.js": digest },
            settings: { policy: "machine-local" },
          },
        ],
      }),
    ProfileError,
  );
});

test("rejects non-HTTPS repositories, duplicate identifiers, and identifier disorder", () => {
  const base = {
    repository: "https://github.com/example/sample-plugin",
    requirement: "required",
    enabled: true,
    bundle: { kind: "release", tag: "1.0.0" },
    files: { "manifest.json": digest, "main.js": digest },
    settings: { policy: "machine-local" },
  };
  for (const plugins of [
    [{ ...base, id: "sample-plugin", repository: "http://example.com/plugin" }],
    [
      { ...base, id: "sample-plugin" },
      { ...base, id: "sample-plugin" },
    ],
    [
      { ...base, id: "z-plugin" },
      { ...base, id: "a-plugin" },
    ],
  ]) {
    assert.throws(
      () =>
        parseProfile({
          _schema: "kataskeue:obsidian-plugins@1",
          runtime: {
            minimum_obsidian: "1.0.0",
            checked_obsidian: "1.14.5",
            checked_installer: "1.14.5",
          },
          plugins,
        }),
      ProfileError,
    );
  }
});

test("rejects identifiers and settings paths that can escape their roots", () => {
  for (const candidate of [
    { id: "../../target", settings: { policy: "machine-local" } },
    {
      id: "sample-plugin",
      settings: { policy: "project-owned", source: "../outside.yml" },
    },
  ]) {
    assert.throws(
      () =>
        parseProfile({
          _schema: "kataskeue:obsidian-plugins@1",
          runtime: {
            minimum_obsidian: "1.0.0",
            checked_obsidian: "1.14.5",
            checked_installer: "1.14.5",
          },
          plugins: [
            {
              ...candidate,
              repository: "https://github.com/example/sample-plugin",
              requirement: "required",
              enabled: true,
              bundle: { kind: "release", tag: "1.0.0" },
              files: { "manifest.json": digest, "main.js": digest },
            },
          ],
        }),
      ProfileError,
    );
  }
});

test("accepts only sorted, unique, unreserved, typed mutable state entries", () => {
  const base = {
    id: "sample-plugin",
    repository: "https://github.com/example/sample-plugin",
    requirement: "required",
    enabled: true,
    bundle: { kind: "release", tag: "1.0.0" },
    files: { "manifest.json": digest, "main.js": digest },
    settings: { policy: "machine-local" },
  };
  const json = (path: string) => ({ path, kind: "json-file" });
  const directory = (path: string) => ({ path, kind: "directory" });
  const valid = [directory("agent"), json("state.previous.json")];
  const profileOf = (mutable_state: unknown) => ({
    _schema: "kataskeue:obsidian-plugins@1",
    runtime: {
      minimum_obsidian: "1.0.0",
      checked_obsidian: "1.14.5",
      checked_installer: "1.14.5",
    },
    plugins: [{ ...base, mutable_state }],
  });
  assert.deepEqual(
    parseProfile(profileOf(valid)).plugins[0]?.mutable_state,
    valid,
  );
  for (const mutable_state of [
    [json("second.json"), json("first.json")],
    [json("state.json"), json("state.json")],
    [json("state.json"), directory("state.json")],
    [json("data.json")],
    [directory("main.js")],
    [json("nested/state.json")],
    [directory("agent/logs")],
    [json("payload.js")],
    [json("State.json")],
    [{ path: "agent", kind: "symlink" }],
    [{ path: "agent" }],
    ["state.json"],
  ]) {
    assert.throws(() => parseProfile(profileOf(mutable_state)), ProfileError);
  }
});

test("rejects an override absent from the canonical profile", () => {
  const profile = parseProfile({
    _schema: "kataskeue:obsidian-plugins@1",
    runtime: {
      minimum_obsidian: "1.0.0",
      checked_obsidian: "1.14.5",
      checked_installer: "1.14.5",
    },
    plugins: [],
  });
  assert.throws(
    () => parseLocalOverrides({ undeclared: { path: "/tmp/plugin" } }, profile),
    ProfileError,
  );
});

test("accepts local sources only for projected settings", () => {
  const projected = parseProfile({
    _schema: "kataskeue:obsidian-plugins@1",
    runtime: {
      minimum_obsidian: "1.0.0",
      checked_obsidian: "1.14.5",
      checked_installer: "1.14.5",
    },
    plugins: [
      {
        id: "sample-plugin",
        repository: "https://github.com/example/sample-plugin",
        requirement: "required",
        enabled: true,
        bundle: { kind: "release", tag: "1.0.0" },
        files: { "manifest.json": digest, "main.js": digest },
        settings: {
          policy: "losslessly-projected",
          source: "settings/sample.yml",
          adapter: "sample@1",
        },
      },
    ],
  });
  assert.deepEqual(
    parseLocalSettingsSources(
      { "sample-plugin": { source: "settings/sample.local.yml" } },
      projected,
    ),
    { "sample-plugin": { source: "settings/sample.local.yml" } },
  );

  const native = parseProfile({
    ...projected,
    plugins: [
      {
        ...projected.plugins[0]!,
        settings: { policy: "native-portable" },
      },
    ],
  });
  for (const [sources, profile] of [
    [{ undeclared: { source: "settings/local.yml" } }, projected],
    [{ "sample-plugin": { source: "settings/sample.local.yml" } }, native],
    [{ "sample-plugin": { source: "../outside.yml" } }, projected],
  ] as const) {
    assert.throws(
      () => parseLocalSettingsSources(sources, profile),
      ProfileError,
    );
  }
});

test("refuses a settings policy without settings.source, naming the plugin", () => {
  for (const settings of [
    { policy: "project-owned" },
    { policy: "losslessly-projected", adapter: "ekphrasis@1" },
  ]) {
    assert.throws(
      () =>
        parseProfile({
          _schema: "kataskeue:obsidian-plugins@1",
          runtime: {
            minimum_obsidian: "1.0.0",
            checked_obsidian: "1.14.5",
            checked_installer: "1.14.5",
          },
          plugins: [
            {
              id: "ekphrasis",
              repository: "https://github.com/example/ekphrasis",
              requirement: "required",
              enabled: true,
              bundle: { kind: "release", tag: "1.0.0" },
              files: { "manifest.json": digest, "main.js": digest },
              settings,
            },
          ],
        }),
      {
        name: "ProfileError",
        message: /plugin ekphrasis, settings\.source: /,
      },
    );
  }
});
