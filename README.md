# team-omp marketplace

omp plugins for the team. Nothing here contains credentials, account identifiers or
machine-specific paths — every plugin reads the installing user's own credentials at
runtime.

## Install

```bash
# one-time: register the marketplace
omp plugin marketplace add YOUR-ORG/omp-plugins

# install a plugin
omp plugin install quota-bars@team-omp
```

From the TUI the same two steps are `/marketplace add YOUR-ORG/omp-plugins` and
`/marketplace install quota-bars@team-omp`.

Add `--scope project` to install into the current repo's `.omp/` instead of your user
profile, if the whole team should share one pinned set per project.

## Update

```bash
omp plugin upgrade quota-bars@team-omp
```

Upgrades compare the catalog `version`; a plugin without one is reinstalled when its
source changes. Both `plugin.json`-style versions and this catalog's `metadata.version`
are read.

## Plugins

| Plugin        | What it does                                                                 |
| ------------- | ---------------------------------------------------------------------------- |
| `quota-bars`  | Animated quota bars for the active provider in the status line.             |
|               | See [`plugins/quota-bars/README.md`](plugins/quota-bars/README.md).          |

## Adding a plugin

1. Create `plugins/<name>/` with a `package.json` declaring `omp.extensions`:

   ```json
   { "name": "<name>", "version": "0.1.0", "omp": { "extensions": ["./index.ts"] } }
   ```

2. Add an entry to `.omp-plugin/marketplace.json`:

   ```json
   { "name": "<name>", "description": "...", "source": "./plugins/<name>" }
   ```

3. Bump `metadata.version`, commit, push.

Validate a plugin before publishing:

```bash
omp plugin install --dry-run <name>@team-omp
omp plugin doctor
```

## Layout

```
.omp-plugin/marketplace.json   catalog (omp reads this; Claude Code uses .claude-plugin/)
plugins/quota-bars/
  package.json                 name/version + omp.extensions
  usage-bar.ts                 the extension module
  README.md                    install, tuning, known limits
```
