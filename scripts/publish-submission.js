"use strict";

// Publishes one approved submission: the GitHub release that holds the build,
// then the commit that puts it in the catalogue. The release comes first, so
// the catalogue never names a download that isn't there. Safe to run again
// after a failure at any point.
//
// Needs `gh` (signed in through GH_TOKEN) and a checkout of main.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { ROOT } = require("./catalogue-text");
const { applySubmission } = require("./apply-submission");
const { folderUrl } = require("./check-submission");
const { validateSubmission } = require("./submission-rules");
const { listReleases, releaseTagOf, releaseDate } = require("./github-releases");

const REPOSITORY = "Cinder7832/Breeze-Client";
const PUSH_ATTEMPTS = 8;
const AUTHOR = ["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com"];

const run = (command, args) => execFileSync(command, args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

function sha256Of(filePath) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(4 * 1024 * 1024);
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

// The files must be byte for byte the ones that were checked and approved.
function verifyFiles({ submission, report, filesDir }) {
  const expected = Object.entries(report.uploads || {}).map(([name, { sha256 }]) => [name, sha256]);
  if (submission.build) expected.push([submission.build.upload, report.build && report.build.sha256]);
  for (const [name, sha256] of expected) {
    if (!/^[0-9a-f]{64}$/.test(String(sha256)) || sha256Of(path.join(filesDir, name)) !== sha256) throw new Error(`${name} is not the file that was approved`);
  }
  const used = submission.pictures ? [submission.pictures.cover, submission.pictures.hero, ...submission.pictures.images, ...submission.pictures.videos] : [];
  for (const item of used) if (item.upload && !(report.uploads || {})[item.upload]) throw new Error(`${item.upload} was never checked`);
}

const assetName = (name) => `${String(name).normalize("NFKD").replace(/[^A-Za-z0-9]+/g, ".").replace(/^\.+|\.+$/g, "") || "build"}.zip`;

// Creates the release (never as "Latest": Breeze's own updater reads that
// label) and uploads the zip. Returns the download's address and its date.
function publishRelease({ submission, report, filesDir, name, notes }) {
  const tag = `${submission.id}-v${submission.build.version}`;
  const view = () => {
    try {
      return JSON.parse(run("gh", ["release", "view", tag, "-R", REPOSITORY, "--json", "assets,publishedAt"]));
    } catch (err) {
      if (/release not found/i.test(String(err.stderr))) return null;
      throw err;
    }
  };
  const file = assetName(name);
  let release = view();
  if (!release) {
    run("gh", ["release", "create", tag, "-R", REPOSITORY, "--target", "main", "--title", `${name} v${submission.build.version}`, "--notes", notes || "", "--latest=false"]);
    release = view();
  }
  const zipUrl = `https://github.com/${REPOSITORY}/releases/download/${tag}/${file}`;
  const asset = release.assets.find((item) => item.name === file && item.state === "uploaded");
  if (asset) {
    // A published zip is never replaced. The same file from an earlier run is fine.
    if (asset.digest !== `sha256:${report.build.sha256}`) throw new Error(`${tag} already has another build`);
  } else {
    // gh names an asset after its file.
    const renamed = path.join(filesDir, file);
    fs.renameSync(path.join(filesDir, submission.build.upload), renamed);
    try {
      run("gh", ["release", "upload", tag, renamed, "-R", REPOSITORY, "--clobber"]);
    } finally {
      fs.renameSync(renamed, path.join(filesDir, submission.build.upload));
    }
  }
  return { zipUrl, date: String(release.publishedAt || new Date().toISOString()).slice(0, 10) };
}

function commitMessage({ kind, build, withdraw }, name) {
  if (kind === "new") return `Added ${name}`;
  if (kind === "update") return `Updated ${name} to v${build.version}`;
  if (kind === "withdraw") return `Withdrew ${name} v${withdraw.version}`;
  return `Updated the ${name} page`;
}

// Applies the submission to the newest main and pushes it. If someone pushed
// in between, starts again from theirs.
function commitSubmission(options, message) {
  for (let attempt = 1; ; attempt++) {
    run("git", ["fetch", "--quiet", "origin", "main"]);
    run("git", ["reset", "--quiet", "--hard", "origin/main"]);
    run("git", ["clean", "-fdq", "--", "games", "apps"]);
    applySubmission(options);
    run(process.execPath, ["scripts/fill-catalogue-metadata.js", "--check"]);
    run("git", ["add", "--", "catalogue", "games", "apps"]);
    if (!run("git", ["status", "--porcelain", "--", "catalogue", "games", "apps"]).trim()) return false;
    run("git", [...AUTHOR, "commit", "--quiet", "-m", message]);
    try {
      run("git", ["push", "--quiet", "origin", "HEAD:main"]);
      return true;
    } catch (err) {
      if (attempt >= PUSH_ATTEMPTS) throw err;
    }
  }
}

// Returns { zipUrl, date }.
async function publishSubmission({ submission, report, filesDir, name, notes = "" }) {
  // Checked before the review too. Nothing is written on the word of that alone.
  const problems = validateSubmission(submission, { folderUrl: submission && folderUrl(submission) });
  if (problems.length || !report || report.ok !== true) throw new Error(`This was not approved like this: ${problems.map(({ message }) => message).join("; ") || "no passed check"}`);
  verifyFiles({ submission, report, filesDir });
  const dates = new Map((await listReleases()).map((release) => [release.tag_name, releaseDate(release)]));
  const release = submission.build
    ? publishRelease({ submission, report, filesDir, name, notes })
    : { zipUrl: "", date: new Date().toISOString().slice(0, 10) };
  commitSubmission({ submission, report, filesDir, ...release, releaseDateOf: (url) => dates.get(releaseTagOf(url)) || "" }, commitMessage(submission, name));
  return release;
}

module.exports = { assetName, commitSubmission, publishSubmission, verifyFiles };
