import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { TrackingAvailability, TrackingInspector } from "../ports.js";

const execute = promisify(execFile);

/**
 * Answers tracking questions with Git, run in the root folder on paths relative to it.
 *
 * Each command names the root with `-C`, so the answer does not depend on the current folder of
 * the process, and a root below the top of a larger repository resolves in that repository. The
 * commands read the index and never write it.
 */
export class GitTrackingInspector implements TrackingInspector {
  /** @param executable Git executable, `git` from the search path by default. */
  constructor(private readonly executable = "git") {}

  async availability(root: string): Promise<TrackingAvailability> {
    try {
      const { stdout } = await execute(this.executable, [
        "-C",
        root,
        "rev-parse",
        "--is-inside-work-tree",
      ]);
      if (stdout.trim() === "true") return { available: true };
      return {
        available: false,
        reason: `the root ${root} is not inside a Git work tree`,
      };
    } catch (error) {
      const failure = error as NodeJS.ErrnoException & { stderr?: string };
      if (failure.code === "ENOENT") {
        return {
          available: false,
          reason: `Git is unavailable: ${failure.message}`,
        };
      }
      const detail = (failure.stderr ?? "").trim().split("\n")[0] ?? "";
      if (/not a git repository/i.test(detail)) {
        return {
          available: false,
          reason: `the root ${root} is not inside a Git work tree`,
        };
      }
      return {
        available: false,
        reason: `Git cannot read the repository at the root ${root}: ${detail || failure.message}`,
      };
    }
  }

  async tracks(root: string, path: string): Promise<boolean> {
    // A literal pathspec keeps a character such as `*` of the path from matching other files.
    const { stdout } = await execute(this.executable, [
      "-C",
      root,
      "--literal-pathspecs",
      "ls-files",
      "-z",
      "--",
      path,
    ]);
    return stdout.length > 0;
  }
}
