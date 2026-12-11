import type { PluginRecord } from "./domain/profile.js";

export interface BundleAcquisition {
  readonly directory: string;
  readonly source: "release" | "artifact";
  readonly artifact?: {
    readonly locator: string;
    readonly source_commit: string;
    readonly sha256: string;
  };
}

/** Obtains one immutable bundle without mutating a vault. */
export interface BundleProvider {
  obtain(plugin: PluginRecord, destination: string): Promise<BundleAcquisition>;
}

export interface InstallablePlugin {
  readonly path: string;
  readonly enabled: boolean;
}

/** Delegates selected bundle installation to obsidian-launcher. */
export interface PluginInstaller {
  install(vault: string, plugins: readonly InstallablePlugin[]): Promise<void>;
}

export interface SettingsProjectionContext {
  /** Folder of the vault that receives the native settings. */
  readonly consumerRoot: string;
  /** Root of the consumer repository, from which the source resolves the paths that it writes. */
  readonly root: string;
  /**
   * Native settings file now in the vault, absent when the vault holds none. An adapter that owns
   * only some keys of the file keeps every other key from it.
   */
  readonly current?: string;
}

/**
 * Generates the native settings file from the source that the record names.
 *
 * An adapter either owns the whole file, or owns some of its keys and leaves the others to the
 * plugin. The second kind implements `drift`, through which the check compares only the keys that
 * the adapter owns; the native file of the first kind must equal its projection byte for byte.
 */
export interface SettingsAdapter {
  supports(plugin: PluginRecord): boolean;
  project(
    source: string,
    destination: string,
    context: SettingsProjectionContext,
  ): Promise<void>;
  /**
   * Return each owned setting whose value in the native file `native` differs from the projection
   * of `source`, empty when the two agree.
   */
  drift?(
    source: string,
    native: string,
    context: SettingsProjectionContext,
  ): Promise<readonly string[]>;
}

export interface OverrideState {
  readonly commit: string | null;
  readonly dirty: boolean | null;
}

/** Reports the source state behind one active local override. */
export interface OverrideInspector {
  inspect(path: string): Promise<OverrideState>;
}

/** Whether Git can answer tracking questions at a root, and why not when it cannot. */
export type TrackingAvailability =
  | { readonly available: true }
  | { readonly available: false; readonly reason: string };

/** Reads, without changing the index, whether Git tracks a file of the consumer repository. */
export interface TrackingInspector {
  availability(root: string): Promise<TrackingAvailability>;
  /** Return whether the Git index holds `path`, a path relative to `root`. */
  tracks(root: string, path: string): Promise<boolean>;
}

export interface ReplaceOperations {
  move(source: string, destination: string): Promise<void>;
}
