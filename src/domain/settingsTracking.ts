import type { PluginRecord } from "./profile.js";

/** Settings policy of a plugin record. */
export type SettingsPolicy = PluginRecord["settings"]["policy"];

/** Git tracking that a settings policy requires of the native `data.json` of its plugin. */
export type RequiredTracking = "tracked" | "untracked";

/**
 * Return the Git tracking that `policy` requires of the native `data.json`, or `undefined` when
 * the policy sets no tracking rule.
 *
 * Under `native-portable`, the native file is the canonical source of the settings, so the
 * consumer repository tracks it. Under `losslessly-projected`, the file is generated from a
 * tracked source; under `machine-local`, it holds the state of one machine. In both cases a
 * tracked copy would be a second source that diverges from the first, so the file stays
 * untracked. Under `project-owned`, the vault holds no native file, which the step
 * `settings/native` checks, so no tracking rule applies.
 */
export function requiredTracking(
  policy: SettingsPolicy,
): RequiredTracking | undefined {
  switch (policy) {
    case "native-portable":
      return "tracked";
    case "losslessly-projected":
    case "machine-local":
      return "untracked";
    case "project-owned":
      return undefined;
  }
}

/** State of the native `data.json` of a plugin in the vault and in the Git index. */
export interface NativeFileTracking {
  /** Whether the file exists in the vault. */
  readonly present: boolean;
  /** Whether the Git index holds the file. */
  readonly tracked: boolean;
}

/**
 * Return the tracking that `policy` requires and `file` contradicts, or `undefined` when the file
 * satisfies the policy.
 *
 * A required tracking binds only a file that exists, since an absent file holds no settings to
 * track. A required absence of tracking binds an index entry whether or not the file exists.
 */
export function trackingContradiction(
  policy: SettingsPolicy,
  file: NativeFileTracking,
): RequiredTracking | undefined {
  const required = requiredTracking(policy);
  if (required === "tracked" && file.present && !file.tracked) return required;
  if (required === "untracked" && file.tracked) return required;
  return undefined;
}
