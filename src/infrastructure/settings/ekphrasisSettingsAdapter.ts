import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import {
  ConfigurationError,
  configurationIssues,
  projectConfiguration,
} from "@ekphrasis/configuration";

import type { PluginRecord } from "../../domain/profile.js";
import { ProfileError } from "../../errors.js";
import type {
  SettingsAdapter,
  SettingsProjectionContext,
} from "../../ports.js";
import { parseSettingsSource } from "./parseSettingsSource.js";

/**
 * Delivers the configuration file of Ekphrasis as the native settings of the plugin.
 *
 * Ekphrasis owns the format of the file, its check and its projection onto the settings keys, and
 * publishes them in `@ekphrasis/configuration`. The adapter reads the file, has the package check
 * and project it, and writes the result unchanged.
 */
export class EkphrasisSettingsAdapter implements SettingsAdapter {
  readonly toolSettingsFile = "ekphrasis.yml";

  supports(plugin: PluginRecord): boolean {
    return plugin.id === "ekphrasis";
  }

  async project(
    source: string,
    destination: string,
    context: SettingsProjectionContext,
  ): Promise<void> {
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
    let settings: Record<string, unknown>;
    try {
      settings = projectConfiguration(
        content as Record<string, unknown>,
        rootInVault(context),
      );
    } catch (error) {
      if (error instanceof ConfigurationError) {
        throw new ProfileError(
          `cannot project ${label} into the vault ${resolve(context.consumerRoot)}: ${error.message}`,
        );
      }
      throw error;
    }
    await writeFile(destination, `${JSON.stringify(settings, null, 2)}\n`);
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
