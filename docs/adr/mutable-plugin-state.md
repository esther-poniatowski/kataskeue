# Mutable plugin state

**Status**: Accepted. The key `mutable_state` replaces the key `mutable_json_files` of the format `kataskeue:obsidian-plugins@1` in place. No release of Kataskeue has published that format, so no published record breaks.

## Problem

A plugin can write state into its own folder while it runs. For example, Full Calendar Remastered 0.13.7 creates the folder `agent/` at each start, even when its settings turn the agent off. The plugin keeps three records in that folder:

- its sessions;
- its history;
- an audit log in JSON Lines.

Until this record, a plugin entry declared its state through the key `mutable_json_files`. That key admitted only JSON files directly inside the plugin folder, so the record could not declare a folder or a file in another format. `apply` replaces the plugin folder with a staged copy that holds only declared entries, so it deleted that state. `check` reported the folder as undeclared after each start of the plugin.

## Decision

Each plugin entry of the record declares its state under the key `mutable_state`. Each item of `mutable_state` names one `path` directly inside the plugin folder and one `kind`:

| Kind | Kept by `apply` | Required by `check` |
| --- | --- | --- |
| `json-file` | the file, copied into the staged folder | a regular file whose content parses as JSON |
| `directory` | the folder and its whole subtree, copied into the staged folder | a real folder that holds only regular files and folders, at every depth |

Because the plugin owns the content of a declared folder, neither command reads the files of that folder. Only the kind changes how the commands treat an item. When a plugin writes state that no kind covers, Kataskeue adds one value to `mutableStateKinds` and no new key.

The schema in `src/domain/profile.ts` enforces four rules on the items of `mutable_state`:

1. The paths are unique and sorted, so that two records declaring the same state hold identical text.
2. A path is one lowercase name, because a declared folder already covers every path below it.
3. A path differs from the release files, the settings file and the development marker, because other keys of the record govern them.
4. The path of a `json-file` item ends in `.json`.

A symbolic link at a declared path, or at any depth inside a declared folder, stops the command. A copy through such a link could read or write outside the plugin folder. Kataskeue writes each copied file with the mode `0o600`, as the former key did for a JSON file. Kataskeue creates each copied folder with the mode `0o700`. The receipt records no state item: the bytes of the state are not release bytes, and they change after each `apply`.

## Alternatives

Six criteria decide the comparison, in order of weight:

1. no key ties the state to one file format;
2. each form of state has one place in the record;
3. `apply` keeps declared state, and `check` still reports every other entry;
4. a new form of state needs no new key;
5. the rules on paths exist once;
6. the record names each entry that survives `apply`.

| Strategy | Advantage | Limitation | Verdict |
| --- | --- | --- | --- |
| keep `mutable_json_files` and its rule | no change | `apply` deletes the state of a plugin that writes a folder, and `check` fails after each start of that plugin | rejected |
| admit nested paths in `mutable_json_files` | additive | `apply` still deletes a folder that holds a file in another format, such as `audit.jsonl` | rejected |
| add a sibling key `mutable_directories` | additive to the format | encodes the kind in the key name, repeats the rules on paths in two keys, and needs a third key for a third kind | rejected |
| declare glob patterns of entries to keep | covers entries with varying names | a pattern can keep an unintended entry, and every observed plugin writes its state at fixed names | rejected |
| let one switch per plugin keep every undeclared entry | no item to maintain | drops the guarantee for the whole folder of that plugin | rejected |
| let the settings adapter of a plugin declare its state | the adapter already knows one release of the plugin | gives the state a second place, since a plugin without an adapter, such as Sieve, still declares it in the record | rejected |
| one typed key `mutable_state` | one place, one set of rules on paths, a new kind as a new value | replaces a key of the format, so each record that used the former key changes | selected |

## Consequences

- Each name under `mutable_json_files` becomes an item of kind `json-file` under `mutable_state`.
- When a plugin writes state that no kind covers, such as a plain file that is not JSON, a new kind enters `mutableStateKinds` with its rules for `apply` and `check`.
- The step `plugin/mutable-directory` of the [findings output](findings-output.md) reports a declared folder that holds a symbolic link or another special entry.
