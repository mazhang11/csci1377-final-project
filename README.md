# ICIF

Obsidian plugin for creating and storing memories. Desktop only.

## Dev setup

```sh
npm install
npm run dev   # rebuilds main.js on every change (watch mode)
```

Link the built files into your vault (replace `VAULT` with your vault path):

```sh
P="VAULT/.obsidian/plugins/icif"
mkdir -p "$P"
for f in main.js manifest.json styles.css; do ln -sf "$PWD/$f" "$P/$f"; done
```

Run this from the repo root. Only the three files are linked, so `node_modules` stays out of the vault.

In Obsidian: **Settings → Community plugins → refresh → enable ICIF**. After each rebuild, toggle ICIF off/on to reload.

Run `npm run build` before committing: it type-checks, which `dev` doesn't.
