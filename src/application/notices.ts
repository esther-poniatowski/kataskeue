/**
 * Reports that a command makes beside its result, each about one plugin or one step.
 *
 * A notice states what the command did or did not do, and never a failure: a failure ends the
 * command with an error. The command line prints each notice as one line, worded by
 * `describeNotice`.
 */
export type MaterializerNotice =
  /** `apply` reset the owned settings `keys`, which differed from the projection of the source. */
  | {
      readonly kind: "owned-settings-reset";
      readonly plugin: string;
      readonly keys: readonly string[];
    }
  /** `apply` rewrote the native settings file `file`, relative to the vault, whose bytes differed. */
  | {
      readonly kind: "settings-file-reset";
      readonly plugin: string;
      readonly file: string;
    }
  /** `check` skipped the step `settings/tracking` of every plugin, for `reason`. */
  | { readonly kind: "tracking-skipped"; readonly reason: string };

/** Receives each notice of a command, in the order of the plugins of the profile. */
export type NoticeReporter = (notice: MaterializerNotice) => void;

/** Return the line that states `notice`. */
export function describeNotice(notice: MaterializerNotice): string {
  switch (notice.kind) {
    case "owned-settings-reset":
      return `projected settings reset for ${notice.plugin}: ${notice.keys.join(", ")}`;
    case "settings-file-reset":
      return `projected settings reset for ${notice.plugin}: ${notice.file}`;
    case "tracking-skipped":
      return `native settings tracking skipped: ${notice.reason}`;
  }
}
