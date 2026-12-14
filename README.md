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

### Jide font

`assets/jide-merged.otf` is the font used for "Jide": the original `assets/jide.otf` (lowercase and punctuation) with the capitals, digits and `% & + - @` of `assets/Jide2-Regular.otf`. To rebuild it after changing either: `python3 -m pip install fonttools`, then `python3 scripts/merge-jide.py`.

## Network use

Everything is stored in your vault. The **places** and **songs** features use the internet:

- **Map tiles** come from OpenFreeMap (`tiles.openfreemap.org`), which serves OpenStreetMap data; if that can't load, OpenStreetMap's own tiles (`tile.openstreetmap.org`) are used instead. Only the map area being viewed is requested; no memory data is sent.
- **Address search** in the "where is …?" picker sends the typed text to OpenStreetMap's Nominatim service, and clicking the map sends that point to get its address. These run only when you press *find* or drop the pin.
- **Google Maps links** are read locally. A short share link (`maps.app.goo.gl/…`) is expanded with one request that only reads where it redirects.

Place locations are saved once per label in `icif/places.json`.

## Songs

Each memory can have a song. In the memory form, type a song and press *find*: the plugin runs `yt-dlp` to search YouTube (sending only the typed text) and shows the top five results. After the memory is saved, the chosen video's audio is downloaded with `yt-dlp` and converted to MP3 with `ffmpeg`, into the memory's folder (`icif/db/icif000003/icif000003-song.mp3`). On the memory's page, *choose the 30 seconds* picks the part that plays (looping) when the page opens; a bound book, and a scrapbook open in the editor, play the whole songs of the memories whose photos are on the current page, shuffled. Both have a mute button, remembered between pages.

Install both tools yourself (on a Mac: `brew install yt-dlp ffmpeg`). If Obsidian can't find them, set their paths in the plugin's settings. Songs need the desktop app; they don't work on mobile. The MP3s are for your own vault: don't share or publish them.

Frontmatter: `icif_song` ("Title — Channel"), `icif_song_url` (the YouTube link), `icif_song_file` (a link to the MP3, set once it's downloaded) and `icif_song_start` (seconds).
