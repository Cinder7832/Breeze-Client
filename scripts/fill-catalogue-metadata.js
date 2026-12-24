#!/usr/bin/env node
"use strict";

// Fills the optional install metadata in catalogue/games.json and
// catalogue/apps.json from each entry's zip:
//
//   sha256      SHA-256 of the zip
//   sizeBytes   size of the zip in bytes
//   launchExe   the exe inside the zip, when there is exactly one obvious one
//   exeSha256   SHA-256 of that exe
//
// It also keeps the versions index up to date: an entry that has
// games/<id>/versions.json (or apps/<id>/versions.json) gets its current build written as the file's first
// entry, and an entry whose version and zipUrl changed since the last commit
// gets the file created (with both builds) and a "versionsUrl" field. When
// the new release was committed before this ran, it takes the earlier build
// from git history.
//
// It warns when "version" doesn't match the <id>-v<version> release tag in
// zipUrl. Existing launchExe values are kept (and checked against the zip).
// No field is ever removed, and the files are edited as text so their
// formatting and field order stay exactly as they were.
//
// Usage:
//   node scripts/fill-catalogue-metadata.js [--dry-run] [--only <id>]...
//   node scripts/fill-catalogue-metadata.js --check
//
// --check downloads nothing: it fails when a versions file is invalid, its
// first entry is not the catalogue entry's version, or an address points at a
// file that isn't in this repository, and warns (without
// failing) when git history shows an earlier build of an entry that has no
// versions file.
//
// No dependencies: only Node's built-in modules.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const { ROOT, CATALOGUES, findEntrySpans, setField, readCatalogue, applyEntryEdits } = require("./catalogue-text");
const { listZipEntries, pickLaunchExe, inspectZip } = require("./catalogue-zip");
const { listReleases, releaseTagOf, releaseDate } = require("./github-releases");
const { versionsUrlFor, checkVersionIndex, checkRepositoryAddresses, readCatalogueHistory, findUnindexedBuilds, upsertLatestVersion } = require("./version-index");

const USAGE = [
  "Usage: node scripts/fill-catalogue-metadata.js [--dry-run] [--only <id>]...",
  "       node scripts/fill-catalogue-metadata.js --check",
].join("\n");

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const opts = { dryRun: false, check: false, only: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--check") opts.check = true;
    else if (arg === "--only") {
      const id = argv[++i];
      if (!id) throw new Error("--only needs an id");
      opts.only.add(id);
    } else if (arg.startsWith("--only=")) opts.only.add(arg.slice(7));
    else if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

// ---------------------------------------------------------------- version tag

function checkVersionTag(entry) {
  let url;
  try { url = new URL(entry.zipUrl); } catch { return `zipUrl is not a valid URL`; }
  const m = url.hostname === "github.com" && url.pathname.match(/\/releases\/download\/([^/]+)\//);
  if (!m) return `zipUrl is not a GitHub release (${url.hostname}); version tag not checked`;
  const tag = decodeURIComponent(m[1]);
  const expected = `${entry.id}-v${entry.version}`;
  if (tag === expected) return null;
  const tm = tag.match(/^(.*)-v(\d[^/]*)$/);
  if (!tm) return `release tag "${tag}" doesn't look like <id>-v<version> (expected "${expected}")`;
  const problems = [];
  if (tm[1] !== entry.id) problems.push(`tag id "${tm[1]}" differs from id "${entry.id}"`);
  if (tm[2] !== String(entry.version)) problems.push(`tag version "${tm[2]}" differs from version "${entry.version}"`);
  return `release tag "${tag}": ${problems.join("; ")} (expected "${expected}")`;
}

// ---------------------------------------------------------------- versions

// The catalogue's entries as last committed, by id: how a second release is
// noticed (version and zipUrl both differ from the committed entry). Empty
// when git or the committed file isn't available.
function readCommittedEntries({ file, key }) {
  try {
    const text = execFileSync("git", ["show", `HEAD:${file}`], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
    return new Map((JSON.parse(text)[key] || []).map((entry) => [entry.id, entry]));
  } catch {
    return new Map();
  }
}

// --check: no downloads. Exits 1 when the versions index and the catalogue
// disagree.
function runCheck() {
  const catalogues = CATALOGUES.map((source) => ({ list: readCatalogue(source).list, history: readCatalogueHistory(source) }));
  const entries = catalogues.flatMap((catalogue) => catalogue.list);
  const problems = [...checkVersionIndex(entries), ...checkRepositoryAddresses(entries)];
  const warnings = findUnindexedBuilds(catalogues);
  const withFile = entries.filter((entry) => entry.versionsUrl).length;
  if (problems.length) {
    console.log(`Catalogue problems (${problems.length}):`);
    for (const problem of problems) console.log(`- ${problem}`);
  } else {
    console.log(`Catalogue OK: every address points at a file, and ${withFile} of ${entries.length} entries have a versions file that starts with the catalogue's version.`);
  }
  if (warnings.length) {
    console.log(`\nWarnings (${warnings.length}): an earlier build in git history is not in the versions index:`);
    for (const warning of warnings) console.log(`- ${warning}`);
  }
  return problems.length ? 1 : 0;
}

// ---------------------------------------------------------------- main

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.check) {
    if (opts.dryRun || opts.only.size) throw new Error("--check takes no other arguments");
    process.exitCode = runCheck();
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-catalogue-"));
  const allWarnings = [];
  let releases = [];
  try { releases = await listReleases(); } catch (err) { allWarnings.push(`release dates not read: ${err.message}`); }
  const dateByTag = new Map(releases.map((release) => [release.tag_name, releaseDate(release)]));
  const releaseDateOf = (zipUrl) => dateByTag.get(releaseTagOf(zipUrl)) || "";
  const seen = new Set();
  let changedEntries = 0;

  try {
    for (const source of CATALOGUES) {
      const catalogue = readCatalogue(source);
      const { file, list } = catalogue;
      const committed = readCommittedEntries(source);
      const history = readCatalogueHistory(source);

      const edits = [];
      for (let idx = 0; idx < list.length; idx++) {
        const entry = list[idx];
        seen.add(entry.id);
        if (opts.only.size && !opts.only.has(entry.id)) continue;
        const label = `${source.key}/${entry.id}`;
        const warn = (msg) => { allWarnings.push(`${label}: ${msg}`); console.log(`  ! ${msg}`); };

        console.log(`\n${label}`);
        const tagWarning = checkVersionTag(entry);
        if (tagWarning) warn(tagWarning);
        if (!/^https:\/\//.test(String(entry.zipUrl || ""))) { warn("zipUrl is missing or not https; skipped"); continue; }

        let info;
        try {
          info = await inspectZip({ url: entry.zipUrl, zipPath: path.join(tmpDir, `${entry.id}.zip`), launchExe: entry.launchExe });
        } catch (err) {
          warn(`download/inspect failed: ${err.message}`);
          continue;
        }
        info.warnings.forEach(warn);
        console.log(`  exes in zip: ${info.exes.join(", ") || "none"}`);

        const proposed = { sha256: info.sha256, sizeBytes: info.sizeBytes };
        if (info.launchExe) proposed.launchExe = info.launchExe;
        if (info.exeSha256) proposed.exeSha256 = info.exeSha256;

        const changes = [];
        for (const field of ["sha256", "sizeBytes", "launchExe", "exeSha256"]) {
          if (!(field in proposed)) continue;
          const before = entry[field];
          if (before === proposed[field]) continue;
          if (field === "sha256" && before && before !== proposed[field]) warn(`sha256 in catalogue (${before}) doesn't match the zip; replacing`);
          if (field === "exeSha256" && before && before !== proposed[field]) warn(`exeSha256 in catalogue (${before}) doesn't match the exe; replacing`);
          changes.push([field, before, proposed[field]]);
        }

        // The versions index, from the values just computed.
        try {
          const index = upsertLatestVersion({ entry: { ...entry, ...proposed }, previous: committed.get(entry.id) || null, history, releaseDateOf, dryRun: opts.dryRun });
          index.warnings.forEach(warn);
          index.notes.forEach((note) => console.log(`  ${note}`));
          const versionsUrl = versionsUrlFor(entry.id);
          if (index.wantsVersionsUrl && entry.versionsUrl !== versionsUrl) changes.push(["versionsUrl", entry.versionsUrl, versionsUrl]);
        } catch (err) {
          warn(`versions index not updated: ${err.message}`);
        }

        if (!changes.length) { console.log("  up to date"); continue; }
        changedEntries++;
        for (const [field, before, after] of changes) {
          console.log(`  ${field}: ${before === undefined ? "(missing)" : JSON.stringify(before)} -> ${JSON.stringify(after)}`);
        }
        edits.push({ index: idx, changes: changes.map(([field, , after]) => [field, after]) });
      }

      if (edits.length) {
        const text = applyEntryEdits(catalogue, edits); // must still be valid
        if (opts.dryRun) console.log(`\n[dry run] ${file}: ${edits.length} entr${edits.length === 1 ? "y" : "ies"} would change`);
        else {
          fs.writeFileSync(catalogue.filePath, text);
          console.log(`\nWrote ${file} (${edits.length} entr${edits.length === 1 ? "y" : "ies"} changed)`);
        }
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  for (const id of opts.only) if (!seen.has(id)) allWarnings.push(`--only ${id}: no entry with that id`);

  console.log(`\n${changedEntries} entr${changedEntries === 1 ? "y" : "ies"} ${opts.dryRun ? "would change" : "changed"}.`);
  if (allWarnings.length) {
    console.log(`\nWarnings (${allWarnings.length}):`);
    for (const w of allWarnings) console.log(`- ${w}`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.stack || err.message);
    process.exit(1);
  });
}

module.exports = { listZipEntries, pickLaunchExe, checkVersionTag, findEntrySpans, setField };
