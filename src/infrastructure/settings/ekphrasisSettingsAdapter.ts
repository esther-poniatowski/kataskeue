import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import {
  ConfigurationError,
  configurationIssues,
  driftedSettings,
  mergeProjection,
  projectConfiguration,
} from "@ekphrasis/configuration";

import type { PluginRecord } from "../../domain/profile.js";
import { ProfileError } from "../../errors.js";
import type {
  SettingsAdapter,
  SettingsProjectionContext,
} from "../../ports.js";
import { parseSettingsSource } from "./parseSettingsSource.js";

type Json = Record<string, unknown>;

/**
 * Delivers the configuration file of Ekphrasis as the native settings of the plugin.
 *
 * Ekphrasis owns the format of the file, its check, its projection onto the settings keys, and the
 * rule that compares a data file with a projection, and publishes them in
 * `@ekphrasis/configuration`. The projection owns some keys of the data file; the plugin writes
 * the others, such as the settings of one machine and the state of its interface. The adapter
 * therefore replaces only the owned keys, and compares only them.
 */
export class EkphrasisSettingsAdapter implements SettingsAdapter {
  supports(plugin: PluginRecord): boolean {
    return plugin.id === "ekphrasis";
  }

  async project(
    source: string,
    destination: string,
    context: SettingsProjectionContext,
  ): Promise<void> {
    const settings = await projectSource(source, context);
    let stored: Json = {};
    if (context.current !== undefined) {
      const current = await readDataFile(context.current);
      if (current === undefined) {
        throw new ProfileError(
          `cannot keep the settings of ${context.current}: the file holds no JSON object`,
        );
      }
      stored = current;
    }
    await writeFile(
      destination,
      `${JSON.stringify(mergeProjection(stored, settings), null, 2)}\n`,
    );
  }

  async drift(
    source: string,
    native: string,
    context: SettingsProjectionContext,
  ): Promise<readonly string[]> {
    const settings = await projectSource(source, context);
    const stored = await readDataFile(native);
    if (stored === undefined) {
      return [`${native} holds no JSON object`];
    }
    return driftedSettings(stored, settings);
  }
}

/** Read the configuration file, have the package check it, and return its projection. */
async function projectSource(
  source: string,
  context: SettingsProjectionContext,
): Promise<Json> {
  const label = `Ekphrasis configuration file ${source}`;
  const content = parseSettingsSource(await readFile(source, "utf8"), label);
  const issues = configurationIssues(content);
  if (issues.length > 0) {
    throw new ProfileError(
      `invalid ${label}: ${issues
        .map((issue) => `${issue.pointer || "/"}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  try {
    return projectConfiguration(content as Json, rootInVault(context));
  } catch (error) {
    if (error instanceof ConfigurationError) {
      throw new ProfileError(
        `cannot project ${label} into the vault ${resolve(context.consumerRoot)}: ${error.message}`,
      );
    }
    throw error;
  }
}

/**
 * Return the JSON object of a data file of the plugin: empty when the file is missing, since the
 * plugin then takes every default, and `undefined` when the file holds no JSON object.
 */
async function readDataFile(path: string): Promise<Json | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Json)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Return the folder of the root in the vault, written with `/` and empty for the vault itself.
 *
 * The projection of Ekphrasis rejects a root outside the vault. A root on another volume than the
 * vault has no relative path at all, so it is rejected here.
 */
function rootInVault(context: SettingsProjectionContext): string {
  const vault = resolve(context.consumerRoot);
  const root = resolve(context.root);
  const offset = relative(vault, root);
  if (isAbsolute(offset)) {
    throw new ProfileError(
      `the root ${root} and the vault ${vault} lie on different volumes`,
    );
  }
  return offset.split(sep).join("/");
}
