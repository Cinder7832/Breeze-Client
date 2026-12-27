"use strict";

// Checks one submission: its text, its pictures and its build. It only ever
// reads the files. Nothing from an upload is run or unpacked.
// The malware scan is a separate step of the workflow.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { CATALOGUES, readCatalogue } = require("./catalogue-text");
const { inspectLocalZip, pickLaunchExe } = require("./catalogue-zip");
const { RAW_BASE, readVersionsFile } = require("./version-index");
const { readImageInfo, isMp4 } = require("./media-info");
const { LIMITS, validateSubmission } = require("./submission-rules");

const UNIX = 3;
const SYMLINK = 0o120000;
const FILE_TYPE = 0o170000;

const folderUrl = ({ catalogue, id }) => `${RAW_BASE}/${catalogue}/${id}/`;

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(filePath).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", () => resolve(hash.digest("hex")));
  });
}

// Where the item is now: { entry, catalogue } or null.
function findItem(id) {
  for (const source of CATALOGUES) {
    const catalogue = readCatalogue(source);
    const index = catalogue.list.findIndex((entry) => entry.id === id);
    if (index >= 0) return { entry: catalogue.list[index], index, catalogue };
  }
  return null;
}

// Every version the item has ever offered.
function publishedVersions(entry) {
  const file = readVersionsFile(entry.id);
  return new Set([String(entry.version), ...(file ? file.versions.map((record) => String(record.version)) : [])]);
}

function checkItem(add, submission, item) {
  if (submission.kind === "new") {
    if (item) add("name", "A game or app with this page address already exists");
    return;
  }
  if (!item || item.catalogue.key !== submission.catalogue) return add("page", "This game or app isn't in the Store");
  const versions = publishedVersions(item.entry);
  if (submission.kind === "update" && versions.has(submission.build.version)) add("version", `Version ${submission.build.version} was already used. Choose a new number`);
  if (submission.kind === "withdraw" && !versions.has(submission.withdraw.version)) add("version", `There is no version ${submission.withdraw.version}`);
}

// Zip entries that could write outside the install folder, can't exist on
// Windows, or unpack to far more than a game would.
function zipProblems(files) {
  const unsafe = files.find(({ name }) => {
    const parts = name.split("/");
    return /^[/]|^[a-z]:/i.test(name) || /[\u0000-\u001f<>:"|?*]/.test(name)
      || parts.some((part) => part === "" || part === "." || part === ".." || /[. ]$/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part));
  });
  if (unsafe) return `The zip has a file Windows can't unpack safely: ${unsafe.name.slice(0, 120)}`;
  if (files.some(({ madeBy, externalAttributes }) => madeBy === UNIX && ((externalAttributes >>> 16) & FILE_TYPE) === SYMLINK)) return "The zip has a link to another file. Replace it with the file itself";
  if (files.some(({ flags }) => flags & 0x1)) return "The zip has a password. Make one without";
  if (files.some(({ method }) => method !== 0 && method !== 8)) return "The zip uses a compression Breeze can't open. Make it with Windows, or pick the folder instead";
  if (files.length > LIMITS.zipFiles) return `The zip has more than ${LIMITS.zipFiles} files`;
  if (files.reduce((sum, file) => sum + file.uncompressedSize, 0) > LIMITS.unpackedBytes) return "The build is larger than 8 GB once unpacked";
  if (new Set(files.map(({ name }) => name.toLowerCase())).size !== files.length) return "The zip has two files with the same name";
  return "";
}

async function checkBuild(add, build, filesDir) {
  const zipPath = path.join(filesDir, build.upload);
  if (!fs.existsSync(zipPath)) { add("build", "The build didn't arrive. Upload it again"); return null; }
  const sizeBytes = fs.statSync(zipPath).size;
  if (sizeBytes > LIMITS.buildBytes) { add("build", "The build must be smaller than 2 GB"); return null; }
  let info;
  try {
    info = await inspectLocalZip({ zipPath, launchExe: build.launchExe });
  } catch {
    add("build", "The zip is damaged or isn't a zip. Make it again and upload it");
    return null;
  }
  const problem = zipProblems(info.files);
  if (problem) add("build", problem);
  else if (!info.exes.length) add("build", "No program found in this zip. Add the folder that holds your .exe");
  else if (!build.launchExe && !info.launchExe) add("build", `Choose which program starts: ${(pickLaunchExe(info.exes).ambiguous || info.exes).slice(0, 10).join(", ")}`);
  else if (!info.exeSha256) add("build", build.launchExe ? `${build.launchExe} isn't in the zip, or is damaged` : "The program in the zip is damaged");
  const launchExe = build.launchExe ? info.exes.find((name) => name.toLowerCase() === build.launchExe.replace(/\\/g, "/").toLowerCase()) : info.launchExe;
  return {
    sha256: await hashFile(zipPath),
    sizeBytes,
    unpackedBytes: info.files.reduce((sum, file) => sum + file.uncompressedSize, 0),
    fileCount: info.files.length,
    exes: info.exes.slice(0, 50),
    launchExe: launchExe || "",
    exeSha256: info.exeSha256 || "",
  };
}

async function checkPictures(add, pictures, filesDir) {
  const uploads = {};
  const all = [["cover", pictures.cover], ["hero", pictures.hero], ...pictures.images.map((item) => ["images", item]), ...pictures.videos.map((item) => ["videos", item])];
  for (const [part, item] of all) {
    if (!item.upload) continue;
    const filePath = path.join(filesDir, item.upload);
    const video = part === "videos";
    const label = { cover: "The cover picture", hero: "The hero picture", images: "A screenshot", videos: "A video" }[part];
    if (!fs.existsSync(filePath)) { add(part, `${label} didn't arrive. Add it again`); continue; }
    if (fs.statSync(filePath).size > (video ? LIMITS.videoBytes : LIMITS.imageBytes)) { add(part, `${label} is larger than ${video ? 50 : 10} MB`); continue; }
    const info = video ? (isMp4(filePath) ? { type: "mp4" } : null) : readImageInfo(filePath);
    if (!info) { add(part, `${label} must be ${video ? "an MP4" : "a PNG, JPG or WebP"}`); continue; }
    if (!video && (info.width > 8192 || info.height > 8192)) { add(part, `${label} is larger than 8192 pixels`); continue; }
    uploads[item.upload] = { ...info, sha256: await hashFile(filePath) };
  }
  return uploads;
}

// { ok, problems, build, uploads }. `build` and `uploads` hold the hashes an
// approval is tied to; publishing refuses anything that differs from them.
async function checkSubmission(submission, filesDir) {
  const problems = validateSubmission(submission, { folderUrl: submission && folderUrl(submission) });
  const report = { ok: false, problems, build: null, uploads: {} };
  if (problems.length) return report;
  const add = (part, message) => { problems.push({ part, message }); };
  checkItem(add, submission, findItem(submission.id));
  if (submission.pictures) report.uploads = await checkPictures(add, submission.pictures, filesDir);
  if (submission.build) report.build = await checkBuild(add, submission.build, filesDir);
  report.ok = !problems.length;
  return report;
}

module.exports = { checkSubmission, findItem, folderUrl };
