import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";

import { sha256 } from "../domain/digests.js";
import {
  parseLocalOverrides,
  parseProfile,
  type LocalOverrides,
  type PluginProfile,
  type PluginRecord,
  type RuntimeFileName,
  type RuntimeFiles,
} from "../domain/profile.js";
import {
  parseLocalSettingsSources,
  type LocalSettingsSources,
} from "../domain/localSettingsSources.js";
import {
  BundleNotFoundError,
  DigestMismatchError,
  DriftError,
  ProfileError,
} from "../errors.js";
import type {
  BundleAcquisition,
  BundleProvider,
  OverrideInspector,
  OverrideState,
  PluginInstaller,
  ReplaceOperations,
  SettingsAdapter,
  SettingsProjectionContext,
  TrackingInspector,
} from "../ports.js";
import {
  requiredTracking,
  trackingContradiction,
} from "../domain/settingsTracking.js";
import type {
  InstallationReceipt,
  OmittedPlugin,
  ReceiptPlugin,
  ReceiptSettings,
} from "./receipt.js";
import { parseInstallationReceipt, RECEIPT_FORMAT } from "./receipt.js";
import {
  CheckCursor,
  fileStep,
  folderStep,
  type CheckRuleId,
} from "./checkSteps.js";
import { withVaultLock } from "./lock.js";
import type { MaterializerNotice, NoticeReporter } from "./notices.js";
import {
  prepareStateFolder,
  stateFolderOf,
  type StatePlaces,
} from "./stateFolder.js";
import {
  recoverIncompleteTransaction,
  replaceManagedState,
  type ManagedStateTransaction,
} from "./transaction.js";

export interface MaterializerDependencies {
  readonly bundles: BundleProvider;
  readonly installer: PluginInstaller;
  readonly overrideInspector?: OverrideInspector;
  readonly settingsAdapters?: Readonly<Record<string, SettingsAdapter>>;
  readonly replacements?: ReplaceOperations;
  /** Receives the notices of the command; a command without it reports none. */
  readonly report?: NoticeReporter;
}

export interface ApplyOptions {
  readonly vault: string;
  readonly root?: string;
  /** State folder that holds the lock, the journal and the transaction roots; `.kataskeue/` in the vault by default. */
  readonly stateDir?: string;
  readonly profile: PluginProfile;
  readonly localOverrides?: LocalOverrides;
  readonly localSettingsSources?: LocalSettingsSources;
  readonly delivery?: boolean;
}

export interface CheckOptions {
  readonly vault: string;
  readonly root?: string;
  /** State folder that holds the lock and the journal; `.kataskeue/` in the vault by default. */
  readonly stateDir?: string;
  readonly profile: PluginProfile;
  readonly localOverrides?: LocalOverrides;
  readonly localSettingsSources?: LocalSettingsSources;
  readonly delivery?: boolean;
}

interface SelectedSettingsSource {
  readonly adapter: SettingsAdapter;
  readonly path: string;
  readonly mode: "canonical" | "local";
}

interface PreparedPlugin {
  readonly record: PluginRecord;
  readonly bundlePath: string;
  readonly source: ReceiptPlugin["source"];
  readonly override?: OverrideState & { readonly path: string };
}

/** Build, verify, and recoverably replace the complete native community-plugin state. */
export async function applyProfile(
  options: ApplyOptions,
  dependencies: MaterializerDependencies,
): Promise<InstallationReceipt> {
  const vault = resolve(options.vault);
  const profile = parseProfile(options.profile);
  const localOverrides = parseLocalOverrides(
    options.localOverrides ?? {},
    profile,
  );
  const localSettingsSources = parseLocalSettingsSources(
    options.localSettingsSources ?? {},
    profile,
  );
  rejectLocalSourcesInDelivery(
    options.delivery,
    localOverrides,
    localSettingsSources,
  );
  const places = await prepareStateFolder(
    vault,
    stateFolderOf(vault, options.stateDir),
  );
  return withVaultLock(vault, places, () =>
    applyProfileLocked(
      {
        ...options,
        vault,
        profile,
        localOverrides,
        localSettingsSources,
      },
      places,
      dependencies,
    ),
  );
}

async function applyProfileLocked(
  options: ApplyOptions,
  places: StatePlaces,
  dependencies: MaterializerDependencies,
): Promise<InstallationReceipt> {
  const vault = resolve(options.vault);
  const root = resolve(options.root ?? vault);
  const overrides = options.localOverrides ?? {};
  const localSettingsSources = options.localSettingsSources ?? {};
  await recoverIncompleteTransaction(vault, places.folder);

  const targetObsidian = join(vault, ".obsidian");
  const transactionRoot = await mkdtemp(places.transactionPrefix);
  const stageVault = join(transactionRoot, "vault");
  const stagedObsidian = join(stageVault, ".obsidian");
  const downloadRoot = join(transactionRoot, "bundles");
  const prepared: PreparedPlugin[] = [];
  const omitted: OmittedPlugin[] = [];
  let transaction: ManagedStateTransaction | undefined;

  try {
    await mkdir(downloadRoot, { recursive: true });
    for (const plugin of options.profile.plugins) {
      const override = overrides[plugin.id];
      if (override !== undefined) {
        if (dependencies.overrideInspector === undefined) {
          throw new ProfileError(
            `no override inspector is configured for ${plugin.id}`,
          );
        }
        const overridePath = resolve(root, override.path);
        await verifyBundleIdentity(plugin, overridePath);
        const state =
          await dependencies.overrideInspector.inspect(overridePath);
        prepared.push({
          record: plugin,
          bundlePath: overridePath,
          source: "override",
          override: { path: overridePath, ...state },
        });
        continue;
      }

      try {
        const acquisition = await dependencies.bundles.obtain(
          plugin,
          join(downloadRoot, plugin.id),
        );
        verifyAcquisition(plugin, acquisition);
        await verifyBundleIdentity(plugin, acquisition.directory);
        await verifyDeclaredDigests(plugin, acquisition.directory);
        prepared.push({
          record: plugin,
          bundlePath: acquisition.directory,
          source: acquisition.source,
        });
      } catch (error) {
        if (
          error instanceof BundleNotFoundError &&
          plugin.requirement === "optional"
        ) {
          omitted.push({ id: plugin.id, reason: "optional-unavailable" });
          continue;
        }
        throw error;
      }
    }

    await dependencies.installer.install(
      stageVault,
      prepared.map((plugin) => ({
        path: plugin.bundlePath,
        enabled: plugin.record.enabled,
      })),
    );
    const resets = await reconcileStage(
      stagedObsidian,
      targetObsidian,
      root,
      vault,
      prepared,
      dependencies.settingsAdapters ?? {},
      localSettingsSources,
    );

    const receiptPlugins: ReceiptPlugin[] = [];
    for (const plugin of prepared) {
      const installed = join(stagedObsidian, "plugins", plugin.record.id);
      const files = await collectRuntimeDigests(plugin.record, installed);
      if (plugin.source !== "override") {
        assertDigestMap(plugin.record, files);
      }
      const settings = await collectSettingsReceipt(
        plugin.record,
        root,
        installed,
        dependencies.settingsAdapters ?? {},
        localSettingsSources,
      );
      receiptPlugins.push({
        id: plugin.record.id,
        repository: plugin.record.repository,
        source: plugin.source,
        bundle: plugin.record.bundle,
        files,
        ...(settings === undefined ? {} : { settings }),
        ...(plugin.override === undefined ? {} : { override: plugin.override }),
      });
    }

    const receipt: InstallationReceipt = {
      _schema: RECEIPT_FORMAT,
      profile_digest: profileDigest(options.profile),
      runtime: options.profile.runtime,
      plugins: receiptPlugins,
      omitted,
    };
    await writeFile(
      join(stagedObsidian, "plugin-installation.json"),
      `${JSON.stringify(receipt, null, 2)}\n`,
    );
    await verifyNativeState(
      stagedObsidian,
      root,
      vault,
      options.profile,
      receipt,
      overrides,
      dependencies.overrideInspector,
      dependencies.settingsAdapters ?? {},
      localSettingsSources,
    );

    const activeTransaction = await replaceManagedState(
      stagedObsidian,
      targetObsidian,
      transactionRoot,
      places.journal,
      dependencies.replacements,
    );
    transaction = activeTransaction;
    try {
      await verifyNativeState(
        targetObsidian,
        root,
        vault,
        options.profile,
        receipt,
        overrides,
        dependencies.overrideInspector,
        dependencies.settingsAdapters ?? {},
        localSettingsSources,
      );
    } catch (error) {
      await activeTransaction.rollback();
      transaction = undefined;
      throw error;
    }
    await activeTransaction.finalize();
    transaction = undefined;
    // A reset takes effect with the replacement, so a failed command reports none.
    for (const reset of resets) {
      dependencies.report?.(reset);
    }
    return receipt;
  } finally {
    if (transaction === undefined) {
      await rm(transactionRoot, { recursive: true, force: true });
    }
  }
}

/**
 * Dependencies of the check; the cursor records the step that failed, and the tracking inspector
 * answers the step `settings/tracking`, which the check skips without it.
 */
export type CheckDependencies = Pick<
  MaterializerDependencies,
  "overrideInspector" | "settingsAdapters" | "report"
> & {
  readonly cursor?: CheckCursor;
  readonly tracking?: TrackingInspector;
};

/** Verify native state against the canonical profile and an optional local override record. */
export async function checkProfile(
  options: CheckOptions,
  dependencies: CheckDependencies = {},
): Promise<InstallationReceipt> {
  const vault = resolve(options.vault);
  const profile = parseProfile(options.profile);
  const localOverrides = parseLocalOverrides(
    options.localOverrides ?? {},
    profile,
  );
  const localSettingsSources = parseLocalSettingsSources(
    options.localSettingsSources ?? {},
    profile,
  );
  rejectLocalSourcesInDelivery(
    options.delivery,
    localOverrides,
    localSettingsSources,
  );
  const places = await prepareStateFolder(
    vault,
    stateFolderOf(vault, options.stateDir),
  );
  return withVaultLock(vault, places, () =>
    checkProfileLocked(
      {
        ...options,
        vault,
        profile,
        localOverrides,
        localSettingsSources,
      },
      places,
      dependencies,
    ),
  );
}

async function checkProfileLocked(
  options: CheckOptions,
  places: StatePlaces,
  dependencies: CheckDependencies,
): Promise<InstallationReceipt> {
  const vault = resolve(options.vault);
  const root = resolve(options.root ?? vault);
  const cursor = dependencies.cursor ?? new CheckCursor();
  await recoverIncompleteTransaction(vault, places.folder);
  const tracking = await availableTracking(root, vault, dependencies);
  const obsidian = join(vault, ".obsidian");
  const receiptPath = join(obsidian, "plugin-installation.json");
  const atReceipt = (rule: CheckRuleId, locus = "") =>
    fileStep(rule, receiptPath, locus);
  const receiptText = await cursor.within(atReceipt("receipt/absent"), () =>
    readVaultText(receiptPath, "installation receipt"),
  );
  const receipt = await cursor.within(atReceipt("receipt/invalid"), () =>
    parseInstallationReceipt(
      parseVaultJson(receiptText, "installation receipt"),
    ),
  );
  await cursor.within(atReceipt("receipt/profile", "/profile_digest"), () => {
    if (receipt.profile_digest !== profileDigest(options.profile)) {
      throw new DriftError(
        "installation receipt belongs to another canonical profile",
      );
    }
  });
  await verifyNativeState(
    obsidian,
    root,
    vault,
    options.profile,
    receipt,
    options.localOverrides ?? {},
    dependencies.overrideInspector,
    dependencies.settingsAdapters ?? {},
    options.localSettingsSources ?? {},
    cursor,
    tracking,
  );
  return receipt;
}

/**
 * Return the tracking inspector that the check consults at `root`, or `undefined` after reporting
 * why the check skips the step `settings/tracking`.
 *
 * The inspector answers for paths relative to the root, so a vault outside the root, which only the
 * findings log rejects, is skipped: its files may lie in no repository of the root.
 */
async function availableTracking(
  root: string,
  vault: string,
  dependencies: CheckDependencies,
): Promise<TrackingInspector | undefined> {
  const skip = (reason: string): undefined => {
    dependencies.report?.({ kind: "tracking-skipped", reason });
    return undefined;
  };
  const inspector = dependencies.tracking;
  if (inspector === undefined) {
    return skip("no tracking inspector is configured");
  }
  const offset = relative(root, vault);
  if (offset.startsWith("..") || isAbsolute(offset)) {
    return skip(`the vault ${vault} lies outside the root ${root}`);
  }
  const availability = await inspector.availability(root);
  return availability.available ? inspector : skip(availability.reason);
}

async function reconcileStage(
  stagedObsidian: string,
  targetObsidian: string,
  root: string,
  consumerRoot: string,
  prepared: readonly PreparedPlugin[],
  adapters: Readonly<Record<string, SettingsAdapter>>,
  localSettingsSources: LocalSettingsSources,
): Promise<MaterializerNotice[]> {
  const resets: MaterializerNotice[] = [];
  const pluginsRoot = join(stagedObsidian, "plugins");
  await mkdir(pluginsRoot, { recursive: true });
  const expectedIds = new Set(prepared.map((plugin) => plugin.record.id));
  for (const entry of await safeReadDirectory(pluginsRoot)) {
    if (!expectedIds.has(entry)) {
      await rm(join(pluginsRoot, entry), { recursive: true, force: true });
    }
  }

  for (const plugin of prepared) {
    const pluginRoot = join(pluginsRoot, plugin.record.id);
    if (!(await exists(pluginRoot))) {
      throw new DriftError(`launcher did not install ${plugin.record.id}`);
    }
    await rm(join(pluginRoot, ".hotreload"), { force: true });
    await preserveMutableState(
      plugin.record,
      join(targetObsidian, "plugins", plugin.record.id),
      pluginRoot,
    );
    const reset = await reconcileSettings(
      plugin.record,
      targetObsidian,
      root,
      consumerRoot,
      pluginRoot,
      adapters,
      localSettingsSources,
    );
    if (reset !== undefined) resets.push(reset);
    const allowed = allowedPluginFiles(plugin.record);
    for (const entry of await safeReadDirectory(pluginRoot)) {
      if (!allowed.has(entry)) {
        await rm(join(pluginRoot, entry), { recursive: true, force: true });
      }
    }
  }

  const enabled = prepared
    .filter((plugin) => plugin.record.enabled)
    .map((plugin) => plugin.record.id);
  await writeFile(
    join(stagedObsidian, "community-plugins.json"),
    `${JSON.stringify(enabled, null, 2)}\n`,
  );
  return resets;
}

/**
 * Stage the settings of one plugin, and return the reset that the staged settings make to the
 * native file of the vault, if any.
 */
async function reconcileSettings(
  plugin: PluginRecord,
  targetObsidian: string,
  root: string,
  consumerRoot: string,
  stagedPlugin: string,
  adapters: Readonly<Record<string, SettingsAdapter>>,
  localSettingsSources: LocalSettingsSources,
): Promise<MaterializerNotice | undefined> {
  const destination = join(stagedPlugin, "data.json");
  if (plugin.settings.policy === "project-owned") {
    await resolveSourceFile(
      root,
      plugin.settings.source,
      recordSourceLabel(plugin),
    );
    await rm(destination, { force: true });
    return undefined;
  }
  if (plugin.settings.policy === "losslessly-projected") {
    const source = await selectSettingsSource(
      plugin,
      root,
      adapters,
      localSettingsSources,
    );
    const current = join(targetObsidian, "plugins", plugin.id, "data.json");
    const present = await exists(current);
    await source.adapter.project(source.path, destination, {
      consumerRoot,
      root,
      ...(present ? { current } : {}),
    });
    await requireFile(destination, `${plugin.id} projected settings`);
    // An absent native file holds no setting to reset.
    if (!present) return undefined;
    return settingsReset(plugin, source, current, destination, {
      consumerRoot,
      root,
    });
  }
  const current = join(targetObsidian, "plugins", plugin.id, "data.json");
  if (await exists(current)) {
    await copyFile(current, destination);
  } else {
    await rm(destination, { force: true });
  }
  return undefined;
}

/**
 * Return the reset that the staged projection `staged` makes to the native file `current`.
 *
 * An adapter that owns some keys names the owned keys that differ from the projection, as the
 * check does; the other keys are kept, so they are not reset. The native file of an adapter that
 * owns the whole file is reset when its bytes differ from the projection.
 */
async function settingsReset(
  plugin: PluginRecord,
  source: SelectedSettingsSource,
  current: string,
  staged: string,
  context: SettingsProjectionContext,
): Promise<MaterializerNotice | undefined> {
  if (source.adapter.drift !== undefined) {
    const keys = await source.adapter.drift(source.path, current, context);
    return keys.length === 0
      ? undefined
      : { kind: "owned-settings-reset", plugin: plugin.id, keys };
  }
  const [before, after] = await Promise.all([
    readFile(current),
    readFile(staged),
  ]);
  return before.equals(after)
    ? undefined
    : {
        kind: "settings-file-reset",
        plugin: plugin.id,
        file: relative(context.consumerRoot, current),
      };
}

async function verifyNativeState(
  obsidian: string,
  root: string,
  consumerRoot: string,
  profile: PluginProfile,
  receipt: InstallationReceipt,
  overrides: LocalOverrides,
  overrideInspector?: OverrideInspector,
  settingsAdapters: Readonly<Record<string, SettingsAdapter>> = {},
  localSettingsSources: LocalSettingsSources = {},
  cursor: CheckCursor = new CheckCursor(),
  tracking?: TrackingInspector,
): Promise<void> {
  const receiptPath = join(obsidian, "plugin-installation.json");
  const pluginsRoot = join(obsidian, "plugins");
  const enabledPath = join(obsidian, "community-plugins.json");
  await cursor.within(
    fileStep("receipt/runtime", receiptPath, "/runtime"),
    () => {
      if (JSON.stringify(receipt.runtime) !== JSON.stringify(profile.runtime)) {
        throw new DriftError(
          "installation receipt records another Obsidian runtime",
        );
      }
    },
  );
  const profileById = new Map(
    profile.plugins.map((plugin) => [plugin.id, plugin]),
  );
  const omittedIds = await cursor.within(
    fileStep("receipt/omissions", receiptPath, "/omitted"),
    () => validateOmissions(profileById, receipt.omitted),
  );
  const expectedIds = profile.plugins
    .filter((plugin) => !omittedIds.has(plugin.id))
    .map((plugin) => plugin.id)
    .sort();
  await cursor.within(
    fileStep("receipt/membership", receiptPath, "/plugins"),
    () => {
      const receiptIds = receipt.plugins.map((plugin) => plugin.id).sort();
      if (
        new Set(receiptIds).size !== receiptIds.length ||
        !sameStrings(receiptIds, expectedIds)
      ) {
        throw new DriftError(
          `receipt membership differs: expected ${expectedIds.join(", ")}; found ${receiptIds.join(", ")}`,
        );
      }
    },
  );
  await cursor.within(
    folderStep("plugins/directories", pluginsRoot),
    async () => {
      const directories = (await safeReadDirectory(pluginsRoot)).sort();
      if (!sameStrings(directories, expectedIds)) {
        throw new DriftError(
          `plugin directories differ: expected ${expectedIds.join(", ")}; found ${directories.join(", ")}`,
        );
      }
    },
  );
  await cursor.within(fileStep("plugins/enabled", enabledPath), async () => {
    const enabled = parseVaultJson(
      await readVaultText(enabledPath, "community-plugins.json"),
      "community-plugins.json",
    );
    const expectedEnabled = profile.plugins
      .filter((plugin) => expectedIds.includes(plugin.id) && plugin.enabled)
      .map((plugin) => plugin.id);
    if (!Array.isArray(enabled) || !sameStrings(enabled, expectedEnabled)) {
      throw new DriftError(
        "community-plugins.json differs from the canonical enabled set",
      );
    }
  });

  for (const receiptPlugin of receipt.plugins) {
    const pluginRoot = join(pluginsRoot, receiptPlugin.id);
    const atPlugin = (rule: CheckRuleId) => folderStep(rule, pluginRoot);
    const plugin = await cursor.within(atPlugin("plugin/source"), () => {
      const record = profileById.get(receiptPlugin.id);
      if (record === undefined) {
        throw new DriftError(
          `receipt plugin ${receiptPlugin.id} is absent from the canonical profile`,
        );
      }
      if (
        receiptPlugin.repository !== record.repository ||
        JSON.stringify(receiptPlugin.bundle) !== JSON.stringify(record.bundle)
      ) {
        throw new DriftError(`receipt source differs for ${record.id}`);
      }
      if (
        receiptPlugin.source !== "override" &&
        receiptPlugin.source !== record.bundle.kind
      ) {
        throw new DriftError(`receipt source kind differs for ${record.id}`);
      }
      return record;
    });
    const actual = await cursor.within(atPlugin("plugin/files"), async () => {
      const files = await collectRuntimeDigests(plugin, pluginRoot);
      if (JSON.stringify(files) !== JSON.stringify(receiptPlugin.files)) {
        throw new DriftError(`runtime files drifted for ${plugin.id}`);
      }
      return files;
    });

    const override = overrides[plugin.id];
    if (override === undefined) {
      await cursor.within(atPlugin("override/active"), () => {
        if (receiptPlugin.source === "override") {
          throw new DriftError(`local override is active for ${plugin.id}`);
        }
      });
      await cursor.within(atPlugin("plugin/digest"), () =>
        assertDigestMap(plugin, actual),
      );
    } else {
      const expectedPath = resolve(root, override.path);
      const recorded = await cursor.within(atPlugin("override/state"), () => {
        if (
          receiptPlugin.source !== "override" ||
          receiptPlugin.override?.path !== expectedPath
        ) {
          throw new DriftError(`local override state differs for ${plugin.id}`);
        }
        return receiptPlugin.override;
      });
      if (overrideInspector === undefined) {
        throw new DriftError(
          `no override inspector is configured for ${plugin.id}`,
        );
      }
      await cursor.within(atPlugin("override/source"), async () => {
        const currentOverride = await overrideInspector.inspect(expectedPath);
        if (
          currentOverride.commit !== recorded.commit ||
          currentOverride.dirty !== recorded.dirty
        ) {
          throw new DriftError(
            `local override source state drifted for ${plugin.id}`,
          );
        }
      });
      await cursor.within(atPlugin("override/manifest"), () =>
        verifyBundleIdentity(plugin, expectedPath),
      );
      await cursor.within(atPlugin("override/files"), async () => {
        const currentOverrideFiles = await collectRuntimeDigests(
          plugin,
          expectedPath,
        );
        if (
          JSON.stringify(currentOverrideFiles) !==
          JSON.stringify(receiptPlugin.files)
        ) {
          throw new DriftError(`local override bytes drifted for ${plugin.id}`);
        }
      });
    }

    await cursor.within(atPlugin("plugin/undeclared-files"), async () => {
      const extra = (await safeReadDirectory(pluginRoot)).filter(
        (entry) => !allowedPluginFiles(plugin).has(entry),
      );
      if (extra.length > 0) {
        throw new DriftError(
          `undeclared files remain for ${plugin.id}: ${extra.join(", ")}`,
        );
      }
    });
    for (const entry of plugin.mutable_state ?? []) {
      const path = join(pluginRoot, entry.path);
      const label = `${plugin.id}/${entry.path}`;
      if (entry.kind === "json-file") {
        await cursor.within(fileStep("plugin/mutable-json", path), () =>
          readMutableJsonFile(path, label),
        );
      } else {
        await cursor.within(folderStep("plugin/mutable-directory", path), () =>
          listMutableDirectory(path, label),
        );
      }
    }
    await verifySettings(
      plugin,
      root,
      consumerRoot,
      pluginRoot,
      receiptPlugin.settings,
      settingsAdapters,
      localSettingsSources,
      cursor,
    );
    if (tracking !== undefined) {
      await verifySettingsTracking(plugin, root, pluginRoot, tracking, cursor);
    }
  }
}

/**
 * Compare the Git tracking of the native `data.json` of `plugin` with the tracking that its
 * settings policy requires; a policy without a tracking rule takes no step.
 */
async function verifySettingsTracking(
  plugin: PluginRecord,
  root: string,
  pluginRoot: string,
  tracking: TrackingInspector,
  cursor: CheckCursor,
): Promise<void> {
  const policy = plugin.settings.policy;
  if (requiredTracking(policy) === undefined) return;
  const native = join(pluginRoot, "data.json");
  await cursor.within(fileStep("settings/tracking", native), async () => {
    const path = relative(root, native);
    const contradicted = trackingContradiction(policy, {
      present: await exists(native),
      tracked: await tracking.tracks(root, path),
    });
    if (contradicted !== undefined) {
      const found = contradicted === "tracked" ? "untracked" : "tracked";
      throw new DriftError(
        `Git tracking of ${path} contradicts the policy ${policy} of ${plugin.id}: expected ${contradicted}; found ${found}`,
      );
    }
  });
}

function validateOmissions(
  profileById: ReadonlyMap<string, PluginRecord>,
  omissions: readonly OmittedPlugin[],
): ReadonlySet<string> {
  const ids = omissions.map((omission) => omission.id);
  if (new Set(ids).size !== ids.length) {
    throw new DriftError("installation receipt contains duplicate omissions");
  }
  for (const omission of omissions) {
    const plugin = profileById.get(omission.id);
    if (
      plugin === undefined ||
      plugin.requirement !== "optional" ||
      omission.reason !== "optional-unavailable"
    ) {
      throw new DriftError(`invalid omission for ${omission.id}`);
    }
  }
  return new Set(ids);
}

async function verifySettings(
  plugin: PluginRecord,
  root: string,
  consumerRoot: string,
  pluginRoot: string,
  receipt: ReceiptSettings | undefined,
  adapters: Readonly<Record<string, SettingsAdapter>>,
  localSettingsSources: LocalSettingsSources,
  cursor: CheckCursor,
): Promise<void> {
  const native = join(pluginRoot, "data.json");
  const atSource = folderStep("settings/source", pluginRoot);
  if (plugin.settings.policy === "project-owned") {
    const source = plugin.settings.source;
    await cursor.within(atSource, () =>
      resolveSourceFile(root, source, recordSourceLabel(plugin)),
    );
    await cursor.within(fileStep("settings/native", native), async () => {
      if (await exists(native)) {
        throw new DriftError(
          `project-owned settings produced data.json for ${plugin.id}`,
        );
      }
    });
    return;
  }
  if (plugin.settings.policy === "losslessly-projected") {
    const context = { consumerRoot, root };
    const { source, projectedDigest } = await cursor.within(
      atSource,
      async () => {
        const selected = await selectSettingsSource(
          plugin,
          root,
          adapters,
          localSettingsSources,
        );
        return {
          source: selected,
          projectedDigest:
            selected.adapter.drift === undefined
              ? await projectSettingsDigest(
                  selected.adapter,
                  plugin,
                  selected.path,
                  context,
                )
              : undefined,
        };
      },
    );
    const adapterName = plugin.settings.adapter;
    await cursor.within(fileStep("settings/projected", native), async () => {
      if (
        receipt === undefined ||
        receipt.adapter !== adapterName ||
        receipt.source_mode !== source.mode ||
        receipt.source_sha256 !== (await sha256(source.path))
      ) {
        throw new DriftError(`projected settings drifted for ${plugin.id}`);
      }
      if (source.adapter.drift === undefined) {
        if (
          receipt.native_sha256 !== (await sha256(native)) ||
          projectedDigest !== receipt.native_sha256
        ) {
          throw new DriftError(`projected settings drifted for ${plugin.id}`);
        }
        return;
      }
      // The adapter owns some keys of the file, and the plugin rewrites the file with the others,
      // so the owned keys are compared and the bytes are not.
      const drifted = await source.adapter.drift(source.path, native, context);
      if (drifted.length > 0) {
        throw new DriftError(
          `projected settings drifted for ${plugin.id}: ${drifted.join(", ")}`,
        );
      }
    });
    return;
  }
  await cursor.within(folderStep("settings/receipt", pluginRoot), () => {
    if (receipt !== undefined) {
      throw new DriftError(`unexpected settings receipt for ${plugin.id}`);
    }
  });
}

async function collectSettingsReceipt(
  plugin: PluginRecord,
  root: string,
  installed: string,
  adapters: Readonly<Record<string, SettingsAdapter>>,
  localSettingsSources: LocalSettingsSources,
): Promise<ReceiptSettings | undefined> {
  if (plugin.settings.policy !== "losslessly-projected") {
    return undefined;
  }
  const source = await selectSettingsSource(
    plugin,
    root,
    adapters,
    localSettingsSources,
  );
  return {
    adapter: plugin.settings.adapter,
    source_mode: source.mode,
    source_sha256: await sha256(source.path),
    native_sha256: await sha256(join(installed, "data.json")),
  };
}

function requireSettingsAdapter(
  plugin: PluginRecord,
  adapters: Readonly<Record<string, SettingsAdapter>>,
): SettingsAdapter {
  if (plugin.settings.policy !== "losslessly-projected") {
    throw new ProfileError(`${plugin.id} does not use projected settings`);
  }
  const adapter = adapters[plugin.settings.adapter];
  if (adapter === undefined) {
    throw new ProfileError(
      `settings adapter ${plugin.settings.adapter} is unavailable for ${plugin.id}`,
    );
  }
  if (!adapter.supports(plugin)) {
    throw new ProfileError(
      `settings adapter ${plugin.settings.adapter} does not support ${plugin.id} at the selected bundle`,
    );
  }
  return adapter;
}

/**
 * Select the adapter of a projected plugin and the one source that it reads.
 *
 * The canonical source is the file that `settings.source` of the record names; a local source
 * replaces it in full. No other place is searched, so an unusable source stops the command.
 */
async function selectSettingsSource(
  plugin: PluginRecord,
  root: string,
  adapters: Readonly<Record<string, SettingsAdapter>>,
  localSettingsSources: LocalSettingsSources,
): Promise<SelectedSettingsSource> {
  if (plugin.settings.policy !== "losslessly-projected") {
    throw new ProfileError(`${plugin.id} does not use projected settings`);
  }
  const adapter = requireSettingsAdapter(plugin, adapters);
  const local = localSettingsSources[plugin.id];
  if (local !== undefined) {
    return {
      adapter,
      mode: "local",
      path: await resolveSourceFile(
        root,
        local.source,
        `local settings source of ${plugin.id}`,
      ),
    };
  }
  return {
    adapter,
    mode: "canonical",
    path: await resolveSourceFile(
      root,
      plugin.settings.source,
      recordSourceLabel(plugin),
    ),
  };
}

/** Name the field of the record that declares the source of a plugin, for a message. */
function recordSourceLabel(plugin: PluginRecord): string {
  return `settings.source of ${plugin.id}`;
}

async function projectSettingsDigest(
  adapter: SettingsAdapter,
  plugin: PluginRecord,
  source: string,
  context: SettingsProjectionContext,
): Promise<string> {
  const temporary = await mkdtemp(join(tmpdir(), "kataskeue-settings-"));
  try {
    const destination = join(temporary, "data.json");
    await adapter.project(source, destination, context);
    await requireFile(destination, `${plugin.id} projected settings`);
    return await sha256(destination);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function rejectLocalSourcesInDelivery(
  delivery: boolean | undefined,
  localOverrides: LocalOverrides,
  localSettingsSources: LocalSettingsSources,
): void {
  if (!delivery) return;
  if (Object.keys(localOverrides).length > 0) {
    throw new ProfileError("delivery mode rejects local build overrides");
  }
  if (Object.keys(localSettingsSources).length > 0) {
    throw new ProfileError("delivery mode rejects local settings sources");
  }
}

async function verifyBundleIdentity(
  plugin: PluginRecord,
  directory: string,
): Promise<void> {
  const manifest = JSON.parse(
    await readFile(join(directory, "manifest.json"), "utf8"),
  ) as unknown;
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    !("id" in manifest) ||
    manifest.id !== plugin.id
  ) {
    throw new ProfileError(
      `bundle manifest identifier does not equal ${plugin.id}`,
    );
  }
}

function verifyAcquisition(
  plugin: PluginRecord,
  acquisition: BundleAcquisition,
): void {
  if (plugin.bundle.kind === "release" && acquisition.source !== "release") {
    throw new ProfileError(
      `provider returned an artifact for release ${plugin.id}`,
    );
  }
  if (plugin.bundle.kind === "artifact") {
    if (
      acquisition.source !== "artifact" ||
      acquisition.artifact?.locator !== plugin.bundle.locator ||
      acquisition.artifact.source_commit !== plugin.bundle.source_commit ||
      acquisition.artifact.sha256 !== plugin.bundle.sha256
    ) {
      throw new DigestMismatchError(
        `artifact evidence differs for ${plugin.id}`,
      );
    }
  }
}

async function verifyDeclaredDigests(
  plugin: PluginRecord,
  directory: string,
): Promise<void> {
  const actual = await collectRuntimeDigests(plugin, directory);
  assertDigestMap(plugin, actual);
}

function assertDigestMap(plugin: PluginRecord, actual: RuntimeFiles): void {
  for (const [fileName, expected] of Object.entries(plugin.files)) {
    if (actual[fileName as RuntimeFileName] !== expected) {
      throw new DigestMismatchError(
        `${plugin.id}/${fileName} digest differs: expected ${expected}; found ${String(actual[fileName as RuntimeFileName])}`,
      );
    }
  }
}

async function collectRuntimeDigests(
  plugin: PluginRecord,
  directory: string,
): Promise<RuntimeFiles> {
  const required = {
    "manifest.json": await digestRegularFile(
      join(directory, "manifest.json"),
      `${plugin.id}/manifest.json`,
    ),
    "main.js": await digestRegularFile(
      join(directory, "main.js"),
      `${plugin.id}/main.js`,
    ),
  };
  if (plugin.files["styles.css"] === undefined) {
    return required;
  }
  return {
    ...required,
    "styles.css": await digestRegularFile(
      join(directory, "styles.css"),
      `${plugin.id}/styles.css`,
    ),
  };
}

async function digestRegularFile(path: string, label: string): Promise<string> {
  try {
    if ((await lstat(path)).isFile()) {
      return await sha256(path);
    }
  } catch (error) {
    if (!isMissing(error)) {
      throw error;
    }
  }
  throw new ProfileError(`${label} is missing or is not a regular file`);
}

function allowedPluginFiles(plugin: PluginRecord): ReadonlySet<string> {
  const allowed = new Set<string>(Object.keys(plugin.files));
  for (const entry of plugin.mutable_state ?? []) {
    allowed.add(entry.path);
  }
  if (plugin.settings.policy !== "project-owned") {
    allowed.add("data.json");
  }
  return allowed;
}

/**
 * Copy each declared mutable entry of the installed plugin folder `currentPlugin` into the staged
 * folder `stagedPlugin`, so that the swap of the plugin folders keeps the state of the plugin.
 */
async function preserveMutableState(
  plugin: PluginRecord,
  currentPlugin: string,
  stagedPlugin: string,
): Promise<void> {
  for (const entry of plugin.mutable_state ?? []) {
    const source = join(currentPlugin, entry.path);
    const destination = join(stagedPlugin, entry.path);
    const label = `${plugin.id}/${entry.path}`;
    await rm(destination, { recursive: true, force: true });
    if (entry.kind === "json-file") {
      const contents = await readMutableJsonFile(source, label);
      if (contents === undefined) continue;
      await writeFile(destination, contents, { mode: 0o600 });
      continue;
    }
    const tree = await listMutableDirectory(source, label);
    if (tree === undefined) continue;
    await mkdir(destination, { mode: 0o700 });
    for (const directory of tree.directories) {
      await mkdir(join(destination, directory), { mode: 0o700 });
    }
    for (const file of tree.files) {
      const contents = await readRegularFile(
        join(source, file),
        `${label}/${file} must be a regular file`,
      );
      // A file that the plugin removed since the listing holds no state to keep.
      if (contents === undefined) continue;
      await writeFile(join(destination, file), contents, { mode: 0o600 });
    }
  }
}

/** The subtree of a mutable directory, as paths relative to it, each parent before its children. */
interface MutableDirectoryTree {
  readonly directories: readonly string[];
  readonly files: readonly string[];
}

/**
 * List the mutable directory `root`, or return `undefined` when it is absent.
 *
 * The contents belong to the plugin and are not read. A symbolic link or any other entry that is
 * neither a regular file nor a directory stops the command, since copying it could read or write
 * outside the plugin folder.
 */
async function listMutableDirectory(
  root: string,
  label: string,
): Promise<MutableDirectoryTree | undefined> {
  let rootState;
  try {
    rootState = await lstat(root);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  if (!rootState.isDirectory()) {
    throw new ProfileError(`${label} must be a directory`);
  }
  const directories: string[] = [];
  const files: string[] = [];
  const pending: string[] = [""];
  for (
    let current = pending.shift();
    current !== undefined;
    current = pending.shift()
  ) {
    const names = (await readdir(join(root, current))).sort();
    for (const name of names) {
      const path = current === "" ? name : join(current, name);
      const state = await lstat(join(root, path));
      if (state.isDirectory()) {
        directories.push(path);
        pending.push(path);
      } else if (state.isFile()) {
        files.push(path);
      } else {
        throw new ProfileError(
          `${label}/${path} must be a regular file or a directory`,
        );
      }
    }
  }
  return { directories, files };
}

async function readMutableJsonFile(
  path: string,
  label: string,
): Promise<string | undefined> {
  const contents = await readRegularFile(
    path,
    `${label} must be a regular JSON file`,
  );
  if (contents === undefined) return undefined;
  const text = contents.toString("utf8");
  try {
    JSON.parse(text);
  } catch {
    throw new ProfileError(`${label} must contain valid JSON`);
  }
  return text;
}

/**
 * Read the regular file `path` without following a symbolic link, or return `undefined` when it
 * is absent. The descriptor must denote the file that `lstat` saw, so that a swap between the two
 * calls cannot redirect the read; otherwise the command stops with `requirement`.
 */
async function readRegularFile(
  path: string,
  requirement: string,
): Promise<Buffer | undefined> {
  let pathState;
  try {
    pathState = await lstat(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  if (!pathState.isFile()) {
    throw new ProfileError(requirement);
  }
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  try {
    const handleState = await handle.stat();
    if (
      !handleState.isFile() ||
      pathState.dev !== handleState.dev ||
      pathState.ino !== handleState.ino
    ) {
      throw new ProfileError(requirement);
    }
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

function resolveWithin(root: string, path: string, label: string): string {
  const resolved = resolve(root, path);
  const rel = relative(root, resolved);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new ProfileError(`${label} leaves the root ${root}: ${path}`);
  }
  return resolved;
}

async function resolveSourceFile(
  root: string,
  path: string,
  label: string,
): Promise<string> {
  const lexical = resolveWithin(root, path, label);
  let actualRoot: string;
  let actualSource: string;
  try {
    [actualRoot, actualSource] = await Promise.all([
      realpath(root),
      realpath(lexical),
    ]);
  } catch (error) {
    if (isMissing(error)) {
      throw new ProfileError(`${label} is missing: ${lexical}`);
    }
    throw error;
  }
  const rel = relative(actualRoot, actualSource);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new ProfileError(`${label} resolves outside the consumer root`);
  }
  await requireFile(actualSource, label);
  try {
    await access(actualSource, constants.R_OK);
  } catch {
    throw new ProfileError(`${label} cannot be read: ${lexical}`);
  }
  return actualSource;
}

async function requireFile(path: string, label: string): Promise<void> {
  try {
    if ((await lstat(path)).isFile()) {
      return;
    }
  } catch (error) {
    if (!isMissing(error)) {
      throw error;
    }
  }
  throw new ProfileError(`${label} is missing or is not a file: ${path}`);
}

function sameStrings(
  left: readonly unknown[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function profileDigest(profile: PluginProfile): string {
  return createHash("sha256").update(JSON.stringify(profile)).digest("hex");
}

async function safeReadDirectory(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch (error) {
    if (isMissing(error)) {
      return [];
    }
    throw error;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    return isMissing(error) ? false : Promise.reject(error);
  }
}

/** Read a file of the vault, reporting its absence as drift. */
async function readVaultText(path: string, label: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) {
      throw new DriftError(`${label} is absent`);
    }
    throw error;
  }
}

/** Parse a file of the vault, reporting invalid JSON as drift. */
function parseVaultJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new DriftError(`${label} is not valid JSON`);
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
