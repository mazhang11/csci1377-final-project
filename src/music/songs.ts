import { App, Notice, TFile } from "obsidian";
import { execFile } from "child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";

/**
 * A song for each memory, found and downloaded from YouTube with yt-dlp
 * (and ffmpeg, to make an MP3). Both are installed by the user, e.g.
 * `brew install yt-dlp ffmpeg`; nothing here works on mobile.
 */

export interface MusicSettings {
  /** Full path to yt-dlp; empty = look in the usual places. */
  ytdlpPath: string;
  /** Full path to ffmpeg; empty = look in the usual places. */
  ffmpegPath: string;
  /** Remembered across memory pages and books. */
  muted: boolean;
}

export const DEFAULT_MUSIC_SETTINGS: MusicSettings = { ytdlpPath: "", ffmpegPath: "", muted: false };

/** A YouTube video picked for a memory. */
export interface SongPick {
  /** "Title — Channel", as shown and saved in icif_song. */
  title: string;
  url: string;
}

export interface SongResult extends SongPick {
  videoTitle: string;
  channel: string;
  /** Seconds, when YouTube gives it. */
  duration?: number;
}

/** Seconds of a memory's song played on its page. */
export const SNIPPET_SECONDS = 30;

// Obsidian launched from the Dock doesn't get the shell's PATH, so Homebrew's
// folders are searched explicitly (and added to PATH for yt-dlp's own helpers).
const SEARCH_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/opt/local/bin"];

export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export class SongService {
  settings: MusicSettings = { ...DEFAULT_MUSIC_SETTINGS };
  /** Called after `muted` changes, to persist it. */
  onSettingsChange: () => void = () => {};
  /** "<note path>\n<url>" for each song downloading now. */
  private downloading = new Set<string>();
  /** Told the note's path when one of its downloads ends, either way. */
  readonly onDownloadEnd = new Set<(path: string) => void>();

  constructor(private app: App) {}

  get muted(): boolean { return this.settings.muted; }
  set muted(value: boolean) {
    this.settings.muted = value;
    this.onSettingsChange();
  }

  isDownloading(note: TFile): boolean {
    return [...this.downloading].some((key) => key.startsWith(`${note.path}\n`));
  }

  /** Where a tool is, or undefined if it can't be found. */
  locate(tool: "yt-dlp" | "ffmpeg"): string | undefined {
    const set = (tool === "yt-dlp" ? this.settings.ytdlpPath : this.settings.ffmpegPath).trim();
    if (set) return existsSync(set) ? set : undefined;
    for (const dir of [...SEARCH_DIRS, ...(process.env.PATH ?? "").split(":")]) {
      if (dir && existsSync(join(dir, tool))) return join(dir, tool);
    }
    return undefined;
  }

  /** The top five YouTube results for a query (no download). */
  async search(query: string): Promise<SongResult[]> {
    const out = await this.run(["--flat-playlist", "--dump-single-json", "--no-warnings", `ytsearch5:${query}`]);
    const data = JSON.parse(out) as { entries?: Array<Record<string, unknown>> };
    const results: SongResult[] = [];
    for (const entry of data.entries ?? []) {
      const id = typeof entry.id === "string" ? entry.id : "";
      const videoTitle = typeof entry.title === "string" ? entry.title : "";
      if (!id || !videoTitle) continue;
      const rawChannel = [entry.channel, entry.uploader].find((v): v is string => typeof v === "string") ?? "";
      const channel = rawChannel.replace(/\s+-\s+Topic$/, "");
      results.push({
        title: channel ? `${videoTitle} — ${channel}` : videoTitle,
        url: `https://www.youtube.com/watch?v=${id}`,
        videoTitle,
        channel,
        duration: typeof entry.duration === "number" ? entry.duration : undefined,
      });
    }
    return results;
  }

  /**
   * Download a memory's song (icif_song_url) to <id>-song.mp3 in its folder
   * and link it in icif_song_file. Runs in the background; says when it's
   * done or why it failed. Does nothing if it's already downloading.
   */
  async download(note: TFile, url: string): Promise<void> {
    const key = `${note.path}\n${url}`;
    if (this.downloading.has(key)) return;
    this.downloading.add(key);
    const work = mkdtempSync(join(tmpdir(), "icif-song-"));
    try {
      const args = ["--no-playlist", "--no-warnings", "-x", "--audio-format", "mp3", "--audio-quality", "5",
        "-o", join(work, "song.%(ext)s")];
      const ffmpeg = this.locate("ffmpeg");
      if (!ffmpeg) throw new Error("ffmpeg wasn't found. Install it (brew install ffmpeg) or set its path in the plugin's settings.");
      args.push("--ffmpeg-location", ffmpeg, url);
      await this.run(args, 15 * 60_000);

      const mp3 = join(work, "song.mp3");
      if (!existsSync(mp3)) throw new Error("yt-dlp finished without making an MP3.");
      const bytes = readFileSync(mp3);
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

      // The memory may have been deleted, or given another song, meanwhile.
      const current = this.app.vault.getAbstractFileByPath(note.path);
      if (!(current instanceof TFile)) return;
      if (this.app.metadataCache.getFileCache(current)?.frontmatter?.icif_song_url !== url) return;
      const name = `${note.basename}-song.mp3`;
      const path = `${note.parent?.path ?? ""}/${name}`;
      const existing = this.app.vault.getAbstractFileByPath(path);
      if (existing instanceof TFile) await this.app.vault.modifyBinary(existing, buffer);
      else await this.app.vault.createBinary(path, buffer);

      let stillWanted = false;
      await this.app.fileManager.processFrontMatter(current, (fm) => {
        // The song was changed while this one downloaded: leave it.
        if (fm.icif_song_url !== url) return;
        stillWanted = true;
        fm.icif_song_file = `[[${name}]]`;
      });
      if (stillWanted) new Notice("Song downloaded ♪");
    } catch (error) {
      console.error("in case i forget: couldn't download song", error);
      new Notice(`Couldn't download the song: ${error instanceof Error ? error.message : String(error)}`, 10_000);
    } finally {
      this.downloading.delete(key);
      for (const listener of this.onDownloadEnd) listener(note.path);
      rmSync(work, { recursive: true, force: true });
    }
  }

  /** Run yt-dlp; resolves with its stdout. */
  private run(args: string[], timeout = 60_000): Promise<string> {
    const ytdlp = this.locate("yt-dlp");
    if (!ytdlp) {
      return Promise.reject(new Error("yt-dlp wasn't found. Install it (brew install yt-dlp ffmpeg) or set its path in the plugin's settings."));
    }
    const env = { ...process.env, PATH: [dirname(ytdlp), ...SEARCH_DIRS, process.env.PATH ?? ""].join(":") };
    return new Promise((resolve, reject) => {
      execFile(ytdlp, args, { env, timeout, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr).split("\n").map((l) => l.trim()).filter((l) => l.startsWith("ERROR")).pop();
          reject(new Error(detail ?? error.message));
        } else {
          resolve(String(stdout));
        }
      });
    });
  }

}
