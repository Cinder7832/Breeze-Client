"use strict";

// The publishing scripts on a temporary copy of the catalogue: node --test tests/

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), Buffer.from("0000025800000384", "hex"), Buffer.alloc(16)]);
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

function makeZip(files) {
  const locals = [], central = [];
  let offset = 0;
  for (const { name, data = "x", flags = 0x800, mode = 0 } of files) {
    const raw = Buffer.from(data), body = zlib.deflateRawSync(raw), nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(flags, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt8(mode ? 3 : 0, 5); head.writeUInt16LE(flags, 8); head.writeUInt16LE(8, 10);
    head.writeUInt32LE(body.length, 20); head.writeUInt32LE(raw.length, 24); head.writeUInt16LE(nameBuf.length, 28);
    head.writeUInt32LE((mode << 16) >>> 0, 38); head.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, body); central.push(head, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

// A small copy of the repository whose scripts work on the copy.
function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "publishing-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const folder of ["scripts", "catalogue"]) fs.cpSync(path.join(REPO, folder), path.join(root, folder), { recursive: true });
  for (const folder of ["games", "apps"]) fs.cpSync(path.join(REPO, folder), path.join(root, folder), { recursive: true, filter: (file) => !file.endsWith(".mp4") || !!fs.writeFileSync(path.join(root, path.relative(REPO, file)), "") });
  const filesDir = path.join(root, "files");
  fs.mkdirSync(filesDir);
  const load = (name) => require(path.join(root, "scripts", name));
  return {
    root, filesDir, load,
    put: (name, data) => fs.writeFileSync(path.join(filesDir, name), data),
    entry: (id) => load("check-submission").findItem(id)?.entry,
    versions: (folder, id) => JSON.parse(fs.readFileSync(path.join(root, folder, id, "versions.json"), "utf8")).versions,
    check: (submission) => load("check-submission").checkSubmission(submission, filesDir),
    catalogueCheck: () => execFileSync(process.execPath, ["scripts/fill-catalogue-metadata.js", "--check"], { cwd: root, encoding: "utf8" }),
  };
}

const newGame = (changes = {}) => ({
  kind: "new", catalogue: "games", id: "paper-lanterns",
  details: { name: "Paper Lanterns", description: "Light the way home.\n\nA short game.", developers: ["A Developer"], engine: "Unity Engine", categories: ["2D"], playerModes: ["singleplayer"], inputSupport: ["keyboardMouse"], ageRating: 3, contentDescriptors: [] },
  pictures: { cover: { upload: "cover-1" }, hero: { upload: "hero-1" }, images: [{ upload: "shot-1" }], videos: [] },
  build: { upload: "build-1", version: "1.0.0" },
  ...changes,
});

function putNewGame(box, zip = makeZip([{ name: "Paper Lanterns.exe", data: "MZ game" }, { name: "UnityCrashHandler64.exe" }, { name: "Data/level0" }])) {
  for (const name of ["cover-1", "hero-1", "shot-1"]) box.put(name, Buffer.concat([PNG, Buffer.from(name)]));
  box.put("build-1", zip);
}

test("a new game is checked, added first in the list, and passes the catalogue check", async (t) => {
  const box = sandbox(t);
  putNewGame(box);
  const submission = newGame();
  const report = await box.check(submission);
  assert.deepEqual(report.problems, []);
  assert.equal(report.build.launchExe, "Paper Lanterns.exe");
  assert.equal(report.build.exeSha256, sha256("MZ game"));

  const before = JSON.parse(fs.readFileSync(path.join(box.root, "catalogue/games.json"), "utf8")).games;
  const options = { submission, report, filesDir: box.filesDir, zipUrl: "https://github.com/Cinder7832/Breeze-Client/releases/download/paper-lanterns-v1.0.0/Paper.Lanterns.zip", date: "2026-12-27" };
  box.load("apply-submission").applySubmission(options);
  const after = JSON.parse(fs.readFileSync(path.join(box.root, "catalogue/games.json"), "utf8")).games;
  assert.equal(after[0].id, "paper-lanterns");
  assert.equal(after[0].dateAdded, "2026-12-27");
  assert.deepEqual(after.slice(1), before);
  assert.match(box.catalogueCheck(), /Catalogue OK/);
});

test("an update keeps the old version installable and can be applied twice", async (t) => {
  const box = sandbox(t);
  const old = box.entry("bloodspire");
  assert.equal(old.versionsUrl, undefined);
  box.put("build-2", makeZip([{ name: "Bloodspire.exe", data: "MZ two" }]));
  const submission = { kind: "update", catalogue: "games", id: "bloodspire", build: { upload: "build-2", version: "1.1.0" } };
  const report = await box.check(submission);
  assert.deepEqual(report.problems, []);
  const options = { submission, report, filesDir: box.filesDir, zipUrl: "https://github.com/Cinder7832/Breeze-Client/releases/download/bloodspire-v1.1.0/Bloodspire.zip", date: "2026-12-27", releaseDateOf: () => "2026-12-26" };
  box.load("apply-submission").applySubmission(options);
  const text = fs.readFileSync(path.join(box.root, "catalogue/games.json"), "utf8");
  box.load("apply-submission").applySubmission(options);
  assert.equal(fs.readFileSync(path.join(box.root, "catalogue/games.json"), "utf8"), text);
  assert.deepEqual(box.versions("games", "bloodspire").map(({ version, date, sha256: hash }) => [version, date, hash]), [["1.1.0", "2026-12-27", report.build.sha256], ["1.0.0", "2026-12-26", old.sha256]]);
  assert.match(box.catalogueCheck(), /Catalogue OK/);
});

test("a version number can't be used twice", async (t) => {
  const box = sandbox(t);
  box.put("build-2", makeZip([{ name: "Cubo.exe" }]));
  for (const version of ["0.4.0", "0.2.11"]) {
    const report = await box.check({ kind: "update", catalogue: "games", id: "cubo", build: { upload: "build-2", version } });
    assert.deepEqual(report.problems.map(({ part }) => part), ["version"]);
  }
});

test("a page edit changes only that entry and keeps its build", async (t) => {
  const box = sandbox(t);
  const old = box.entry("stillwater-writer");
  const submission = {
    kind: "page", catalogue: "apps", id: "stillwater-writer",
    details: { ...old, description: "New words", homepageUrl: "https://example.com/" },
    pictures: { cover: { upload: "cover-1" }, hero: { url: old.heroUrl }, images: [], videos: [] },
  };
  box.put("cover-1", PNG);
  const report = await box.check(submission);
  assert.deepEqual(report.problems, []);
  box.load("apply-submission").applySubmission({ submission, report, filesDir: box.filesDir, date: "2026-12-27" });
  const entry = box.entry("stillwater-writer");
  assert.equal(entry.description, "New words");
  assert.equal(entry.homepageUrl, "https://example.com/");
  assert.notEqual(entry.imageUrl, old.imageUrl);
  assert.equal(entry.zipUrl, old.zipUrl);
  assert.match(box.catalogueCheck(), /Catalogue OK/);
});

test("withdrawing works with and without an existing versions file", async (t) => {
  const box = sandbox(t);
  for (const [id, version] of [["cubo", "0.3.0"], ["bloodspire", "1.0.0"]]) {
    const submission = { kind: "withdraw", catalogue: "games", id, withdraw: { version, reason: "Saves could be lost" } };
    const report = await box.check(submission);
    assert.deepEqual(report.problems, []);
    box.load("apply-submission").applySubmission({ submission, report, filesDir: box.filesDir, date: "2026-12-27", releaseDateOf: () => "2026-12-26" });
    const record = box.versions("games", id).find((item) => item.version === version);
    assert.deepEqual([record.status, record.statusReason], ["withdrawn", "Saves could be lost"]);
  }
  assert.match(box.catalogueCheck(), /Catalogue OK/);
});

test("unsafe or unusable builds are refused", async (t) => {
  const box = sandbox(t);
  const cases = {
    "a path outside the folder": makeZip([{ name: "Game.exe" }, { name: "../evil.dll" }]),
    "a full path": makeZip([{ name: "Game.exe" }, { name: "C:/evil.dll" }]),
    "a link": makeZip([{ name: "Game.exe" }, { name: "link", mode: 0o120777 }]),
    "a password": makeZip([{ name: "Game.exe", flags: 0x801 }]),
    "two names that are one on Windows": makeZip([{ name: "Game.exe" }, { name: "game.EXE" }]),
    "no program": makeZip([{ name: "readme.txt" }]),
    "several programs": makeZip([{ name: "Game.exe" }, { name: "Editor.exe" }]),
    "not a zip": Buffer.from("hello"),
  };
  for (const [name, zip] of Object.entries(cases)) {
    putNewGame(box, zip);
    const report = await box.check(newGame());
    assert.equal(report.ok, false, name);
    assert.ok(report.problems.length && report.problems.every(({ part }) => part === "build"), name);
  }
  putNewGame(box, cases["several programs"]);
  const chosen = await box.check(newGame({ build: { upload: "build-1", version: "1.0.0", launchExe: "Game.exe" } }));
  assert.deepEqual(chosen.problems, []);
});

test("text and addresses that could do harm are refused", async (t) => {
  const box = sandbox(t);
  putNewGame(box);
  const base = newGame();
  const refused = [
    { id: "../games" }, { id: "con" }, { id: "cubo" },
    { build: { upload: "../x", version: "1.0.0" } }, { build: { upload: "build-1", version: "1.0.0 && x" } },
    { details: { ...base.details, name: "Paper\u202eLanterns" } }, { details: { ...base.details, inputSupport: ["Controller"] } },
    { pictures: { ...base.pictures, cover: { url: "https://example.com/cover.png" } } },
    { pictures: { ...base.pictures, cover: { url: "https://raw.githubusercontent.com/Cinder7832/Breeze-Client/main/games/paper-lanterns/../cubo/images/cover.jpg" } } },
  ];
  for (const change of refused) assert.equal((await box.check(newGame(change))).ok, false, JSON.stringify(change));
  box.put("cover-1", "<svg/>");
  assert.deepEqual((await box.check(base)).problems.map(({ part }) => part), ["cover"]);
});

test("publishing refuses a file that differs from the approved one", async (t) => {
  const box = sandbox(t);
  putNewGame(box);
  const submission = newGame();
  const report = await box.check(submission);
  const { verifyFiles, assetName } = box.load("publish-submission");
  verifyFiles({ submission, report, filesDir: box.filesDir });
  box.put("build-1", makeZip([{ name: "Paper Lanterns.exe", data: "MZ other" }]));
  assert.throws(() => verifyFiles({ submission, report, filesDir: box.filesDir }), /not the file that was approved/);
  assert.equal(assetName("Don't Forget to Smile"), "Don.t.Forget.to.Smile.zip");
});

test("a commit starts again from main when someone else pushed first", async (t) => {
  const box = sandbox(t);
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const remote = path.join(box.root, "remote.git"), other = path.join(box.root, "other");
  git(box.root, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(box.root, ".gitignore"), "files/\nremote.git/\nother/\n");
  git(box.root, "add", "."); git(box.root, "commit", "-qm", "start");
  git(box.root, "clone", "-q", "--bare", ".", remote);
  git(box.root, "remote", "add", "origin", remote);
  git(box.root, "clone", "-q", remote, other);
  // The other push lands after our fetch: a hook makes it once.
  fs.writeFileSync(path.join(other, "README.md"), "theirs");
  git(other, "add", "."); git(other, "commit", "-qm", "theirs");
  const hook = path.join(box.root, ".git/hooks/pre-push");
  fs.writeFileSync(hook, `#!/bin/sh\nrm -f "$0"\nunset GIT_DIR\ngit -C "${other.replace(/\\/g, "/")}" push -q origin HEAD:main\n`, { mode: 0o755 });

  const submission = { kind: "withdraw", catalogue: "games", id: "cubo", withdraw: { version: "0.3.0", reason: "Broken" } };
  const pushed = box.load("publish-submission").commitSubmission({ submission, report: {}, filesDir: box.filesDir, date: "2026-12-27" }, "Withdrew Cubo v0.3.0");
  assert.equal(pushed, true);
  assert.deepEqual(git(remote, "log", "--format=%s", "main").trim().split("\n"), ["Withdrew Cubo v0.3.0", "theirs", "start"]);
});

test("parts that don't belong to the kind, and bad links or notes, are refused", (t) => {
  const { validateSubmission } = sandbox(t).load("submission-rules");
  const ask = (submission) => validateSubmission(submission, { folderUrl: "https://x.test/" }).map(({ part }) => part);
  const withdraw = { kind: "withdraw", catalogue: "games", id: "cubo", withdraw: { version: "0.3.0", reason: "It crashes" } };
  assert.deepEqual(ask(withdraw), []);
  assert.deepEqual(ask({ ...withdraw, pictures: { cover: { upload: "../outside.png" } } }), ["page"]);
  assert.deepEqual(ask({ ...withdraw, details: { name: "A\nB" } }), ["page"]);
  const { build, ...page } = newGame({ kind: "page" });
  assert.deepEqual(ask(page), []);
  assert.deepEqual(ask({ ...page, build: { upload: "x", version: "any thing/x" } }), ["page"]);
  assert.deepEqual(ask(newGame({ links: ["https://discord.gg/x"], notes: "# New\r\n-\tOne" })), []);
  for (const links of [["http://x.test"], ["javascript:alert(1)"], ["https://a.test/ b"], ["https://discord.gg@evil.test"], Array(13).fill("https://x.test"), "https://x.test"]) assert.deepEqual(ask(newGame({ links })), ["links"]);
  for (const notes of ["x".repeat(20001), "hidden\u202etext", 5]) assert.deepEqual(ask(newGame({ notes })), ["notes"]);
});

test("publishing refuses what no check passed, and an address someone else took", async (t) => {
  const box = sandbox(t);
  const { publishSubmission } = box.load("publish-submission");
  const page = { ...newGame({ kind: "page" }), build: undefined };
  page.pictures = { ...page.pictures, cover: { url: "https://attacker.test/cover.png" } };
  await assert.rejects(publishSubmission({ submission: page, report: { ok: true, uploads: {} }, filesDir: box.filesDir, name: "x" }), /not approved like this/);
  await assert.rejects(publishSubmission({ submission: newGame(), report: null, filesDir: box.filesDir, name: "x" }), /no passed check/);
  assert.throws(() => box.load("apply-submission").applySubmission({ submission: newGame({ id: "cubo" }), report: {}, filesDir: box.filesDir, zipUrl: "https://x.test/other.zip", date: "2026-12-27" }), /taken in the meantime/);
});
