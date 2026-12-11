# Projected settings ownership

**Status**: Accepted.

## Problem

The policy `losslessly-projected` generates the native `data.json` of a plugin through an adapter. The check compared the native file byte for byte with the projection and with the digest of the receipt. Some plugins also write their own `data.json`. Ekphrasis rewrites the file at each start with every setting, at its default when the source omits it, together with the settings of one machine and the state of its interface. The check then reported a drift that no source change caused, and `apply` deleted keys that the plugin writes again at its next start.

## Decision

An adapter owns either the whole native file or a set of its keys. An adapter of the second kind implements the method `drift` of the settings port:

- `apply` passes the native file of the vault to the adapter, which replaces the keys that it owns and keeps every other key;
- `check` asks the adapter which owned keys differ from the projection of the source, and compares no byte of the native file;
- the receipt still records the adapter, the source mode and the source digest, and `check` still compares them, so a change of the source remains a drift.

The plugin that defines the source format also defines the owned keys, their defaults and the comparison. For Ekphrasis, the package `@ekphrasis/configuration` exports them, and a setting that the native file holds at its default equals an omitted setting. An adapter of the first kind keeps the byte comparison.

## Alternatives

The criteria follow: a plugin start must not produce a drift; a source change must still produce one; and the knowledge of the settings of a plugin stays with that plugin.

| Strategy | Advantage | Limitation | Verdict |
| --- | --- | --- | --- |
| compare the whole file byte for byte | needs no knowledge of the plugin | reports each start of a plugin that rewrites its file, and deletes its keys | rejected |
| write the defaults of the plugin into each settings source | keeps the byte comparison | copies the defaults of the plugin into every consumer, and the settings of one machine still drift | rejected |
| list the owned keys and their defaults in Kataskeue | needs no change to the plugin | copies the settings of the plugin into Kataskeue, which drifts at each release of the plugin | rejected |
| let the package of the plugin own the keys, the defaults and the comparison | each fact has one owner, and the port stays generic | requires a release of the plugin package before the adapter uses it | selected |
| keep an owned key that the source omits at the value that the native file holds | lets the settings tab of the plugin set it | gives the setting a second source, which a consumer that leaves the native file untracked never sees, so the value of one machine diverges from the source without a report | rejected |

## Consequences

The selected route fixes these properties:

- A start of the plugin leaves `check` clean, and `apply` keeps the keys that the plugin writes.
- A change of an owned key in the native file, or of the source, is reported as a drift that names the key or the source.
- An owned key that the source omits and that the native file holds away from its default is a drift, which `apply` corrects by removing the key.
- The receipt digest of a native file whose adapter owns a set of keys records what `apply` wrote, and `check` does not compare it.
