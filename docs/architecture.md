# Architecture

This note assigns each part of the materializer to one module layer. The package turns one canonical profile into verified native state.

| Layer          | Responsibility                                                                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain         | validates profiles, local build overrides and local settings sources; defines accepted records; fixes the Git tracking that each settings policy requires |
| application    | prepares the declared profile; compares file digests; reconciles installed state; checks receipts                                                         |
| ports          | defines bundle, installer, settings, Git tracking and replacement interfaces                                                                              |
| infrastructure | adapts `obsidian-launcher` and future authenticated or artifact providers; reads the Git index; writes findings logs                                      |

Each plugin adapter belongs to the infrastructure layer. The adapter converts its versioned portable source into a native file, of which it owns either the whole or a set of keys, as the [projected settings ownership](adr/projected-settings-ownership.md) decides. Its context supplies the consumer vault root when the adapter must inspect declared repository inputs. The context also supplies the root of the consumer repository, from which a source resolves the paths that it writes, and the native file of the vault, whose other keys an adapter of the second kind keeps.

The application layer receives every external collaborator through a port. Therefore, local inputs suffice to validate and reconcile a profile. Providers contain the network code, and an installer port contains the concrete launcher.

The apply operation proceeds through one ordered route:

1. validate the canonical profile, local build overrides and local settings sources;
2. acquire the vault lock and recover an interrupted change;
3. obtain every selected bundle and verify its declared files;
4. install prepared local bundles into a staging vault;
5. reconcile enabled identifiers, plugin directories, release files, declared mutable state and governed settings;
6. verify the staged state;
7. record the preceding state on disk and replace the managed native state;
8. verify the resulting state, retain its receipt, and delete the recovery record;
9. report each projected settings file whose owned keys or whole content the replacement of step 7 reset;
10. release the vault lock.

The tool never deletes a stale lock automatically. This constraint prevents two commands from reclaiming the same stale lock and then changing one vault concurrently. After an abnormal process exit, an operator removes the lock only after confirming that no materializer command remains active.

The lock, the recovery record and each transaction folder lie in one state folder, `.kataskeue/` in the vault by default; the [state folder](../README.md#state-folder) section lists its files. The state module checks the folder before the lock is acquired. The folder must lie on the file system of `.obsidian/`, since step 7 renames each managed path between a transaction folder and `.obsidian/`. The check runs on the nearest existing ancestor of the folder, so that a rejected folder is never created.

Recovery reads two journals: the journal of the state folder, and a journal that an earlier release left at the root of the vault. Each journal must name a transaction folder inside its own state folder. A run of the current release recovers the former journal before it writes its own journal. Therefore, when both journals exist, the former journal records the later transaction, and recovery rolls it back first.

When a provider confirms a missing bundle, it may omit the corresponding disabled optional plugin. An unsupported provider, a failed login, and another fetch failure leave the bundle status unresolved. Such errors reject the candidate. Required plugins must be present. Differing digests and missing settings adapters also reject the candidate before the vault changes.

The canonical profile determines which plugins must exist. A receipt identifies each bundle source and the canonical or local mode of each projected settings source. The receipt also records the installed digests. These fields permit checks of the installed bytes and governed configuration. The receipt cannot remove a required plugin from the expected set.

The check route uses the same authority boundary:

1. validate the canonical profile, local build overrides and local settings sources;
2. acquire the vault lock, recover an interrupted change, and decide whether Git can read the tracking of the vault at the root, reporting the reason when it cannot;
3. parse the installation receipt and compare its profile digest;
4. derive expected plugin membership from the profile and valid optional omissions;
5. compare canonical installs with their declared digests;
6. compare local installs with the override path, Git state, and recorded bytes;
7. rerun each adapter and compare the regenerated file with native state, or only the keys that the adapter owns;
8. compare the Git tracking of each native settings file with the tracking that its policy requires, when step 2 found that Git can read it;
9. report changes to governed configuration;
10. release the vault lock.

Each comparison of the check runs as a step. A step applies one rule to one file or folder of the vault. An injected cursor records the step in progress. Therefore, the command line locates the first drift, and the error classes stay unchanged. The [findings output](adr/findings-output.md) fixes the rules and the location of each.

Release files and mutable plugin state remain separate. Release files have canonical digests. A declared entry of mutable state may change after `apply` installs the plugin. Its kind fixes its rule in `check`: a JSON file must remain valid JSON, and a folder must hold only regular files and folders. `check` reports every undeclared entry and every symbolic link. The [mutable plugin state](adr/mutable-plugin-state.md) record fixes these rules.

## File formats

Each versioned file declares its format in the key `_schema`, as its first key:

| File                                    | Written by     | `_schema`                       |
| --------------------------------------- | -------------- | ------------------------------- |
| canonical record `obsidian-plugins.yml` | the researcher | `kataskeue:obsidian-plugins@1`  |
| installation receipt                    | `apply`        | `kataskeue:receipt@2`           |
| transaction journal                     | `apply`        | `kataskeue:transaction@1`       |
| source of the `sieve@1.0.2` adapter     | the researcher | `sieve:configuration@1`         |
| source of the Full Calendar adapter     | the researcher | `full-calendar:configuration@1` |

The configuration file `ekphrasis.yml` of Ekphrasis is absent from the table: Ekphrasis owns its format, `_schema` included, and the [Ekphrasis adapter](settings-adapters.md#ekphrasis) has the package of Ekphrasis check it. A file that the package rejects stops a command with status 2, as an unusable input.

The canonical record is not a configuration file of Kataskeue, because the command reads it from `--record` or from the root, and no configuration lookup finds it. Therefore, its type is `obsidian-plugins`.

The reader compares the whole value with the one identifier that it supports. A command stops with status 2 when the key is absent, when the key holds another value, or when the file keeps the retired key `format_version`, in the text output and in the findings log alike. The message names the expected value. Such a file is an unusable input and not a drift of the vault, so the findings log records a failed run and no result.

The receipt and the journal record what a past run of `apply` did, so no command reconstructs them from the current state. Therefore, `check` rejects a receipt that keeps the retired key. The command `apply` replaces the whole managed state and writes a new receipt without reading the previous one. The receipt holds digests of the record and of the source files, so editing its key by hand does not make it valid once those files declare `_schema`: `apply` is the route to a current receipt.
