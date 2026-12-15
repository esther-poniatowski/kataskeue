# Decisions

These records delimit the tool from its dependencies and consumer repositories.

- [Materializer boundary](materializer-boundary.md): delimits the package and its launcher dependency
- [Local settings sources](local-settings-sources.md): fixes the rule that lets one checkout replace a projected settings source
- [Findings output](findings-output.md): fixes the log of drifts written by `check` for the gate Elenchos
- [Projected settings ownership](projected-settings-ownership.md): fixes which keys of a projected settings file an adapter writes and compares
- [Settings file tracking](settings-file-tracking.md): fixes the Git tracking that each settings policy requires of the native settings file
- [Mutable plugin state](mutable-plugin-state.md): fixes which entries of a plugin folder survive `apply` as state that the plugin writes
