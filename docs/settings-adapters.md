# Settings adapters

The settings adapters generate complete native plugin settings from portable YAML sources. A profile selects an adapter through `settings.adapter`, and names the canonical source of the adapter through `settings.source`, a path relative to the root. The materializer reads that file and searches no other place. When the profile names no source, or the named file is missing or cannot be read, the command stops with an error that names the plugin and the field.

The local-settings flag `--local-settings` may select a complete local source. The local record maps a plugin identifier to one source path. The adapter reads either that source or the canonical source. Both paths resolve from the root of the consumer repository. Delivery mode rejects every active local source.

Each source declares its format in the key `_schema`, as its first key, and the [file formats](architecture.md#file-formats) state what the adapter does with it. The adapter reads this key and does not copy it into the native `data.json`.

During `check`, each adapter regenerates its expected native file. Therefore, the check detects changes in inputs read beside the source file.

An adapter owns either the whole native file or a set of its keys, as the [projected settings ownership](adr/projected-settings-ownership.md) decides. The native file of an adapter of the first kind must equal its projection byte for byte. An adapter of the second kind writes only the keys that it owns and keeps the others, and the check compares only those keys.

## Ekphrasis

The adapter identifier `ekphrasis@1` reads the configuration file `ekphrasis.yml` of Ekphrasis at the path that `settings.source` names. Ekphrasis owns the format of that file, its check and its projection onto the settings keys of the plugin, and publishes them in the package `@ekphrasis/configuration`. The [configuration page of Ekphrasis](https://github.com/esther-poniatowski/ekphrasis/blob/main/docs/features/configuration.md) states the keys of the file and the setting of each key.

The adapter has the package check the file. When the file breaks a rule of the format, the command stops with an error that names the file, and the node and the rule of each failure. The package rewrites each path of the file into the vault, from the folder of the root inside the vault, and rejects a root outside the vault.

The adapter owns the keys of the native file that the package projects onto, and no other. The plugin writes the other keys, such as the Python interpreter of one machine and the state of its interface, and writes each owned setting at its default when the file omits it. The adapter writes the projection with the package, which replaces the owned keys of the native file and keeps every other key; an owned key that the file omits is removed. When the native file holds no JSON object, `apply` stops with an error that names it, since its keys cannot be kept. During `check`, the package names each owned key whose value differs from the projection, a key that one side omits counting at its default, and the drift names those keys.

## Full Calendar Remastered

The adapters `full-calendar-remastered@0.13.7` and `full-calendar-remastered@0.13.8` accept the source below:

```yaml
_schema: full-calendar:configuration@1
calendar_source:
  id: tasks_1
  name: Obsidian Tasks
  color: "#3b82f6"
interface:
  first_day: 1
  time_format_24h: true
  weather_hidden: true
  display_timezone: Europe/Paris
tasks:
  backlog_date_target: scheduledDate
  calendar_display_date_target: scheduledDate
  open_edit_modal_after_backlog_drop: false
  task_display_format: dayPlanner
  include_global_query_in_backlog: true
  backlog_query: ""
```

The calendar identifier and name are nonempty strings. Its colour is a number sign followed by six hexadecimal digits. Each date target is one of `scheduledDate`, `startDate` and `dueDate`. The task display format is `standard` or `dayPlanner`. The first day is an integer from zero for Sunday through six for Saturday. The display time zone is an Internet Assigned Numbers Authority time-zone identifier.

Each adapter writes the complete settings file for its release. The Tasks workflow runs with external accounts, access tokens, the local server, ActivityWatch and the agent disabled. The 0.13.8 adapter selects BYOK mode with an empty API key.

## Sieve

The adapters `sieve@1.0.2` and `sieve@1.0.5` accept this source shape:

```yaml
_schema: sieve:configuration@1
projects_root: projects
specification_file: project.yml
selected_project_ids:
  - project-alpha
  - project-beta
```

The projects root is relative to the consumer vault root. The adapter treats each immediate child containing the declared project file as an integrated project. The adapter reads its stable identifier from the field `identity.id`. Source identifiers must be unique and sorted. Every selected identifier must occur exactly once in the inventory.

The adapter writes one root-anchored exclusion rule for each unselected project directory. The adapter leaves files and directories without the declared project file indexed. Three values must contain portable literal paths:

- the projects root;
- the project filename;
- each discovered project directory name.

These paths admit lowercase alphanumeric characters, dots, underscores and hyphens. The projects root also admits forward slashes between its components. Absolute paths, parent components, backslashes and glob syntax are invalid.

The adapter sets the field `schemaVersion` to 1 and writes an empty display name. Therefore, Sieve retains the vault's default name. The adapter writes no rule when the source selects every integrated project.
