# Settings file tracking

**Status**: Accepted.

## Problem

Each settings policy decides which party writes the native `data.json` of a plugin. Whether the Git repository of the consumer tracks that file follows from the same decision, yet no command checked it. A consumer could then contradict the policy without a report, in two ways:

- A tracked file of a `losslessly-projected` plugin copies its source into the history, together with the keys that the plugin writes when the adapter owns only some keys. Each rewrite by `apply` or by the plugin then appears as a change of the repository. A tracked `machine-local` file carries the state of one machine to every other machine.
- An untracked file of a `native-portable` plugin holds the only copy of its settings, which is lost with the machine that holds it.

## Decision

The settings policy of a plugin fixes the Git tracking of its native `data.json`, as the role of the file requires:

| Policy | Role of the native file | Required tracking |
| --- | --- | --- |
| `native-portable` | the source of the settings | tracked, once the file exists |
| `machine-local` | the state of one machine | untracked |
| `project-owned` | absent, as the step `settings/native` checks | no rule |
| `losslessly-projected` | generated from a source of the consumer, in whole or in part | untracked |

The module `src/domain/settingsTracking.ts` states this rule. The command `check` applies it in the step `settings/tracking` to each plugin of the receipt whose policy sets a tracking rule, after the settings steps of the plugin. A contradiction is a drift of that step.

The check reads the tracking through the port `TrackingInspector`. Its Git adapter runs each command in the root folder, through the option `-C`, on a path relative to the root. Therefore, the answer does not depend on the current folder, and a root below the top of a larger repository resolves in that repository. The adapter reads the index and never changes it.

The check skips the step for every plugin when Git cannot answer at the root, when the vault lies outside the root, or when the caller supplies no inspector. It then runs its other steps, and reports the skip through one notice with its reason.

## Alternatives

The criteria follow: a contradiction of the policy is reported; the check still runs on a vault outside Git; and the tool never changes the index of the consumer.

| Strategy | Advantage | Limitation | Verdict |
| --- | --- | --- | --- |
| state the rule in the documentation only | needs no Git | a contradiction stays unseen until the settings diverge or are lost | rejected |
| have `apply` add or remove the file in the index | repairs the contradiction | changes an index that may hold unrelated staged work, and decides a commit for the consumer | rejected |
| compare the ignore rules of the consumer with the policy, through `git check-ignore` | also covers a `native-portable` file that does not exist yet | an ignored file that the index already holds stays tracked, so the rules do not decide the tracking | rejected |
| fail the check when Git cannot answer | leaves no step unchecked | a vault outside Git, such as a fresh copy or a test fixture, can never pass | rejected |
| report the contradiction from `check`, through a port, and skip the step when Git cannot answer | reports every contradiction that the index shows; keeps the index unchanged | a vault outside Git is not checked for tracking | selected |

## Consequences

The selected route fixes these properties:

- The domain module `src/domain/settingsTracking.ts` and the policy table of the README state the tracking of each policy, so a new policy adds its tracking to both.
- A file leaves the tracking of the consumer only when the index drops it, for instance through `git rm --cached`; an ignore rule alone leaves a tracked file tracked.
- A skipped step leaves the run complete in the [findings output](findings-output.md), and the log holds no result for it.
- A disabled optional plugin that `apply` omitted is absent from the receipt, so it takes no step.
