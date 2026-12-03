/**
 * One-time local development link for an Obsidian vault.
 * Usage: npm run link:vault -- "/absolute/path/to/my/vault"
 * Also accepts the .obsidian directory itself, which can be dragged from Finder.
 */
import { existsSync, lstatSync, mkdirSync, readlinkSync, renameSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rawArg = process.argv.slice(2).join(' ').trim();
if (!rawArg) {
  console.error('Please provide your vault folder, e.g. npm run link:vault -- "/Users/you/Documents/cs1377"');
  process.exit(1);
}
const arg = rawArg.startsWith('~/') ? path.join(os.homedir(), rawArg.slice(2)) : rawArg;
const selected = path.resolve(arg);
const obsidianDir = path.basename(selected) === '.obsidian' ? selected : path.join(selected, '.obsidian');
if (!existsSync(obsidianDir)) {
  console.error(`Cannot find the .obsidian folder at: ${obsidianDir}`);
  console.error('Drag the .obsidian folder from Finder into the terminal after: npm run link:vault -- ');
  process.exit(1);
}
const destination = path.join(obsidianDir, 'plugins', 'icif');
mkdirSync(destination, { recursive: true });
const files = ['main.js', 'styles.css', 'manifest.json'];
for (const name of files) {
  const src = path.join(project, name);
  const dest = path.join(destination, name);
  if (!existsSync(src)) {
    console.error(`Missing ${src}. Run npm run build first.`);
    process.exit(1);
  }
  if (existsSync(dest)) {
    const stat = lstatSync(dest);
    if (stat.isSymbolicLink() && path.resolve(path.dirname(dest), readlinkSync(dest)) === src) {
      console.log(`Already linked: ${name}`);
      continue;
    }
    // Never silently destroy the previous installation.
    const backup = `${dest}.backup-${Date.now()}`;
    renameSync(dest, backup);
    console.log(`Backed up existing ${name} as ${path.basename(backup)}`);
  }
  symlinkSync(src, dest, 'file');
  console.log(`Linked ${name}`);
}
console.log('\nYour Obsidian plugin now reads the built files directly from this VS Code project.');
console.log('Keep npm run dev running; after edits, reload the plugin in Obsidian to see the new build.');
