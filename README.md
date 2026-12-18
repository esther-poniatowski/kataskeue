# Kataskeue

Kataskeue reads one canonical profile. The materializer makes the community-plugin state of an Obsidian vault match that profile.

## Overview

The canonical file `obsidian-plugins.yml` selects exact plugin bundles, enabled identifiers, and settings policies. First, `apply` prepares a complete candidate. The command verifies every canonical bundle before changing the vault. A local override remains noncanonical, so `apply` records its bytes and Git state instead. Subsequently, `check` compares the current state with the profile. The same command checks the receipt written by `apply`.

The contract covers community plugins. All other Obsidian resources remain outside the contract. The [materializer boundary](docs/adr/materializer-boundary.md) defines this scope.

## Prerequisites

The source checkout requires Node.js 22.14 or a newer release. The checkout also requires pnpm 12.16.1. Install and build the checkout with the following commands:

```sh
pnpm install --frozen-lockfile
pnpm build
```

The examples below call the executable by its installed name. From the source checkout, replace `kataskeue` with `node dist/cli.js`. Before running `apply`, close the target vault in Obsidian.

## Run at a pinned commit

A consumer can run Kataskeue at an exact commit without a checkout. The command below lets npm perform three steps:

1. fetch the commit;
2. build `dist/` through the `prepare` script;
3. run the executable.

```sh
npx --yes npm@12.2.1 exec --yes --allow-git=root --allow-remote=all \
  --package=github:esther-poniatowski/kataskeue#<commit> \
  -- kataskeue check
```

The command pins npm 12.2.1 for two reasons. npm 10 cannot build a Git package with a `prepare` script during `exec`. npm 12 refuses Git sources by default. The option `--allow-git=root` admits only the named package.

npm 12 also refuses, by default, a dependency fetched from a URL. Three dependencies of Kataskeue are release archives on GitHub, so the command passes `--allow-remote=all`. The value `root` does not suffice: `npm exec` installs Kataskeue as a dependency of a temporary project, so the archives that Kataskeue declares are not dependencies of the root. Without the option, the command exits with status 1 and prints no message, and the npm debug log names the error `EALLOWREMOTE`.

npm 12.2.1 requires Node.js 22.22.2 or a later 22 release, 24.15.0 or a later 24 release, or 26.0.0 or later. This route therefore requires a newer Node.js than the source checkout. On an earlier release, the command exits with status 1 and prints no message.

## Profile

The [generated schema](schemas/obsidian-plugins.schema.json) defines the record structure. The executable parser additionally requires unique, sorted plugin identifiers. This minimal profile selects one required public release:

```yaml
_schema: kataskeue:obsidian-plugins@1
runtime:
  minimum_obsidian: 1.0.0
  checked_obsidian: 1.14.5
  checked_installer: 1.14.5
plugins:
  - id: sample-plugin
    repository: https://github.com/example/sample-plugin
    requirement: required
    enabled: true
    bundle:
      kind: release
      tag: 1.0.0
    files:
      manifest.json: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
      main.js: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
    settings:
      policy: machine-local
```

The first key `_schema` declares the format of the record, and the [file formats](docs/architecture.md#file-formats) state what a reader does with it. Replace the example values with 64-character lowercase hexadecimal digests. Compute each digest with the 256-bit Secure Hash Algorithm. Plugin identifiers must be unique and sorted. An optional plugin must remain disabled.

Three fields identify the Obsidian releases checked against the profile:

| Field               | Meaning                                                               |
| ------------------- | --------------------------------------------------------------------- |
| `minimum_obsidian`  | profile requires this Obsidian application release or a newer release |
| `checked_obsidian`  | maintainers tested the profile with this Obsidian application release |
| `checked_installer` | maintainers tested the profile with this Obsidian installer release   |

The receipt repeats these values. The materializer does not inspect the Obsidian runtime installed on the target machine.

Each plugin selects one settings policy:

| Policy                 | Materializer behavior                                                                                                                                 | Git tracking of the native `data.json` |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `native-portable`      | preserves the existing native `data.json`                                                                                                             | tracked, once the file exists          |
| `machine-local`        | preserves the existing native `data.json`                                                                                                             | untracked                              |
| `project-owned`        | requires a declared project file and removes native `data.json`                                                                                       | no rule, since the file is absent      |
| `losslessly-projected` | generates native `data.json`, or the keys of it that a named adapter owns, through that adapter; the CLI supplies the supported adapters listed below | untracked                              |

The last column states whether the Git repository of the consumer must track the native settings file of the plugin. The [settings file tracking](docs/adr/settings-file-tracking.md) record gives the reason for each policy.

A `project-owned` or `losslessly-projected` record names its source through `settings.source`, a path relative to the root. The command reads that file and searches no other place. A record without `settings.source`, or a source that is missing or cannot be read, stops the command with an error that names the plugin and the field.

A plugin entry may also list under `mutable_state` the run-time state of the plugin inside its own folder. Each item names one lowercase `path` directly inside the plugin folder and a `kind`:

| Kind        | `apply` keeps                       | `check` requires                                                                              |
| ----------- | ----------------------------------- | --------------------------------------------------------------------------------------------- |
| `json-file` | the file, whose name ends in `.json` | a regular file with valid JSON content                                                        |
| `directory` | the folder with its whole subtree   | a real folder holding only regular files and folders, at any depth; the contents are not read |

```yaml
mutable_state:
  - path: agent
    kind: directory
  - path: data.previous.json
    kind: json-file
```

A declared item may be absent. Paths must be unique, sorted and distinct from the bundle files, the settings file and the development marker. A symbolic link at or inside a declared path stops the command. Every undeclared entry of the plugin folder counts as drift: `apply` deletes it, and `check` reports it. The [mutable plugin state](docs/adr/mutable-plugin-state.md) record gives the reasons.

The command-line interface supplies these settings adapters:

| Adapter                           | Source            | Source contract                                                     |
| --------------------------------- | ----------------- | ------------------------------------------------------------------- |
| `ekphrasis@1`                     | `settings.source` | `ekphrasis:configuration@1`, checked and projected by Ekphrasis     |
| `full-calendar-remastered@0.13.7` | `settings.source` | Tasks calendar, Tasks integration and portable interface choices    |
| `full-calendar-remastered@0.13.8` | `settings.source` | Tasks calendar, Tasks integration and portable interface choices    |
| `sieve@1.0.2`                     | `settings.source` | project inventory structure and selected stable project identifiers |
| `sieve@1.0.5`                     | `settings.source` | project inventory structure and selected stable project identifiers |

The [settings-adapter guide](docs/settings-adapters.md) defines the required keys and admitted values of the sources of Full Calendar and Sieve, and names the owner that defines the configuration of Ekphrasis.

## Commands

The `apply` command builds and verifies a candidate before it changes the target vault:

```sh
kataskeue apply
```

When the projected settings of a plugin differ from the projection of its source, `apply` resets them. It resets the owned keys for an adapter that owns a set of keys, and the whole file for an adapter that owns it. Before its final line, the command prints one line on standard output for each plugin whose settings it reset. For a plugin whose adapter owns a set of keys, the line names the owned keys that differed, separated by commas. For a plugin whose adapter owns the whole file, the line names that file, relative to the vault. A native file that already matches its projection yields no line, and neither does an absent one. The command prints these lines only after the replacement succeeds, so a failed `apply` prints none. The following lines report a reset commit delay of Ekphrasis and a rewritten settings file of Sieve:

```text
projected settings reset for ekphrasis: commitDelay
projected settings reset for sieve: .obsidian/plugins/sieve/data.json
```

The `check` command compares the current native state with the canonical profile and installation receipt:

```sh
kataskeue check
```

The `check` command also compares the Git tracking of each native settings file with the [tracking column](#profile) of its policy. The comparison covers each plugin of the receipt whose policy sets a tracking rule. A file counts as tracked when the Git index holds it, so a staged addition or removal counts before its commit. An index entry counts even when the file is absent. The command never changes the index. A contradiction is a drift, which stops the check as any drift does. The following message reports a projected settings file that the repository tracks, with its path relative to the root:

```text
Git tracking of .obsidian/plugins/sieve/data.json contradicts the policy losslessly-projected of sieve: expected untracked; found tracked
```

Git cannot answer at the root when the root lies outside a Git work tree, when Git is missing, or when Git fails there. In these cases, and when the vault lies outside the root, `check` skips the comparison and runs its other steps. Before its first step, the command prints one line that states the reason, on standard output, or on standard error under the option `--format sarif`:

```text
native settings tracking skipped: the root /path/to/root is not inside a Git work tree
```

Both commands work on the root of a consumer repository. [Hodegos](https://github.com/esther-poniatowski/hodegos) resolves the root as the first of these answers:

1. the option `-r`, `--root PATH`;
2. the environment variable `KATASKEUE_ROOT`;
3. the nearest folder, from the current folder upward, that holds `kataskeue.yml` in a place that Hodegos accepts: the folder itself, its `.config/` or its `config/`;
4. the current folder.

Kataskeue has no configuration file of its own and reads no file named `kataskeue.yml`. Such a file only makes its folder a root, for a command run in that folder or below it. Commits before the discovery through Hodegos searched no parent folder, and took the current folder when neither the option nor the variable named the root. The canonical record is `obsidian-plugins.yml` at the root, and the vault is the root, unless the options `--record PATH` and `--vault PATH` name others. A path given on the command line is relative to the current folder. A path written in the record or in a local record is relative to the root.

`apply` regenerates the managed plugin state of the vault, `.obsidian/plugins/` and `community-plugins.json`, from the record, so it overwrites that state without `--force`. The option `-v`, `--version` prints the version of the tool. The exit status is 0 on success and 1 when `check` finds a drift or a command fails. It is 2 on a usage error or an invalid input: an unknown option, a missing or invalid record, a root that holds `kataskeue.yml` in two places, an unusable settings source, or an unusable [state folder](#state-folder). It is 3 when the lock of the vault is held, by a running command or by one that an interruption left behind.

An untracked override file may select a local build. The selected plugin must also occur in the profile.

```yaml
sample-plugin:
  path: ../../plugins/sample-plugin
```

Relative override paths resolve from the root. The `source` paths used by `project-owned` and `losslessly-projected` settings follow the same rule.

```sh
kataskeue apply --local-override obsidian-plugins.local.yml
```

Pass the same override to `check` when checking the local build. The delivery flag `--delivery` rejects every local override.

An untracked local-settings record may replace a complete projected settings source for one plugin. The following record selects a local Sieve source:

```yaml
sieve:
  source: config/obsidian/sieve.local.yml
```

Local settings paths resolve from the root, as source paths do. The following command selects the local record:

```sh
kataskeue apply --local-settings obsidian-plugin-settings.local.yml
```

Pass the same local-settings record to `check`. The materializer reads exactly one source. A local source replaces the canonical source in full. The delivery flag `--delivery` rejects local builds and local settings sources.

## State folder

Kataskeue keeps the files that only it reads in one state folder, `.kataskeue/` at the root of the vault. The option `--state-dir PATH` names another folder, relative to the current folder. Every command on one vault must name the same folder, since the lock in that folder keeps two commands apart. The folder holds three kinds of file:

| File                    | Role                                                                              |
| ----------------------- | --------------------------------------------------------------------------------- |
| `vault.lock`            | held by each command for the complete check or change                             |
| `transaction.json`      | journal of a replacement, from which the next command restores an interrupted one |
| `transaction-<suffix>/` | staging vault, fetched bundles and backup of one `apply`                          |

A normal exit removes the lock, the journal and the transaction folder, and leaves the state folder empty. After an abnormal process exit, confirm that no materializer command is running before removing `vault.lock` manually. The tool never deletes a lock by itself.

A replacement renames the managed paths between a transaction folder and `.obsidian/`, and a rename is atomic only within one file system. Therefore, a command stops with status 2 when the state folder lies on another file system than `.obsidian/`, lies inside `.obsidian/`, or is the vault itself. A consumer repository excludes the state folder from version control with the ignore rule `.kataskeue/`.

Releases before the state folder wrote `.kataskeue.lock`, `.kataskeue-transaction.json` and `.kataskeue-*/` at the root of the vault. A lock left there blocks every command, as a current lock does. A journal left there is recovered before any other step, together with its transaction folder. A folder `.kataskeue-*/` without a journal holds no backup, and can be deleted.

## Findings log

The `check` command can write its result as a SARIF 2.1.0 log, in the findings profile of the gate [Elenchos](https://github.com/esther-poniatowski/elenchos):

```sh
kataskeue check --format sarif --output build/kataskeue/check.sarif
```

The log states every path relative to the root, and the vault must lie under the root. A drift yields one result, located at the file or folder that drifted. The check stops at its first drift, so the run declares itself incomplete. The [findings output](docs/adr/findings-output.md) lists the rules and their locations.

## Recovery from drift

`check` reports drift when an installed runtime file no longer matches its declared digest. Each installed file is a private copy, so the drift stays within the vault. Run `apply` again: it restores the file from the verified bundle.

`apply` refuses to install a bundle that no longer matches its declared digest, and reports:

```text
dataview/main.js digest differs: expected <declared>; found <actual>
```

In that case, the launcher cache holds a damaged copy of the release. Earlier releases of Kataskeue linked installed files into that cache. Therefore, an edit inside a vault could damage the cached copy. To recover, delete the cached release. Then, run `apply` again to download the release afresh:

```sh
rm -rf "${OBSIDIAN_CACHE:-$HOME/.obsidian-cache}/obsidian-plugins/<owner>/<repository>/<tag>"
kataskeue apply
```

A vault materialized before the private copies may still share files with the cache. Run `apply` once to replace them by private copies.

## Source support

Remote releases and retained artifacts enter through a provider. Local builds enter through the separate override record. The available routes have the following status:

| Source                | Current route                                                 |
| --------------------- | ------------------------------------------------------------- |
| public GitHub release | built-in provider through `obsidian-launcher`                 |
| private release       | provider interface; authenticated implementation pending      |
| retained artifact     | provider interface; immutable artifact implementation pending |
| local build           | untracked override mapped to a declared plugin identifier     |

## Schema registry

The [schema registry](specs/schema-registry.yml) maps each format whose schema Kataskeue ships to that schema file. Kleisis generates the registry from its [configuration](config/kleisis.yml): run `kleisis materialize --root .` after a schema changes, and `kleisis check --root .` to confirm that the registry is current. Kleisis is a development dependency written in Python, which `package.json` cannot declare. Install it in a dedicated Python environment, at this commit: `pip install git+https://github.com/esther-poniatowski/kleisis.git@e69a5ecdbd41560177803e71a724712abb62adfb`. The configuration also declares the keyword `x-executable-constraints`, to which Kataskeue gives a meaning, and Kleisis writes that declaration into the registry. A repository whose files declare a Kataskeue format names Kataskeue as a dependency in its own configuration of Kleisis, at a pinned commit, so that Ekphrasis validates those files in Obsidian.

## Documentation

The following notes define the package boundary and its implementation route:

- [Architecture](docs/architecture.md): shows how the modules cooperate to materialize a profile
- [Accepted boundaries](docs/adr/_index.md): delimits the package and its launcher dependency

## License

Read the [license terms](LICENSE).
