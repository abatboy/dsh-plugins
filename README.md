# dsh-plugins

English | [中文](README.zh-CN.md)

Open-source [DeepSeek Harness (DSH)](https://github.com/deepseek-ai) plugin bundles
built and used by [@abatboy](https://github.com/abatboy). Each plugin is a
self-contained Cordis bundle: zero third-party dependencies, no build step, pure
JavaScript for both the Host and the browser half.

## Plugins

| Plugin | What it does | DSH range |
|---|---|---|
| [`dsh-session-purge`](dsh-session-purge/) | "Permanently delete session" in the session right-click menu, below Archive: purges every trace of a session (log, projection cache, workspace accounting) and confirms associated attachment files before deleting them. Shared and forked data is kept. | `^0.3.0-rc.4` |
| [`dsh-deepseek-balance`](dsh-deepseek-balance/) | Shows the DeepSeek topped-up balance beside the context meter and computes this session's cost on hover, from official prices and real token usage. | any (no `engines.dsh` declaration) |

## Install on a machine

Every plugin here is a local-directory bundle. Two equivalent ways:

1. **GUI**: clone this repository, open DSH → **Plugins → Add plugin**, and pick
   the plugin's directory.
2. **Agent**: ask the DSH agent to run `plugin_manager install_bundle` with the
   plugin directory's absolute path as `target`.

Reinstall after moving or cloning: the profile stores a local link to the source
directory, so a moved checkout needs `install_bundle` (or Add plugin) again to
re-link. Nothing else is machine-specific; paths resolve at runtime.

## Verify

`dsh-session-purge` ships a dependency-free functional test for its Host half:

```sh
ELECTRON_RUN_AS_NODE=1 <dsh-node> dsh-session-purge/test/purge.test.mjs
```

It fabricates a temporary DSH home and asserts the scan and purge sequences
without touching real data.

## License

MIT — see [LICENSE](LICENSE).