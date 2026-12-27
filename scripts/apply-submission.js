"use strict";

// Writes one approved submission into this repository's files: pictures, the
// catalogue entry and the versions file. Changes nothing outside the item's
// own folder and its own catalogue entry. Running it again changes nothing.

const fs = require("fs");
const path = require("path");
const { ROOT, CATALOGUES, readCatalogue, applyEntryEdits, insertEntry } = require("./catalogue-text");
const { upsertLatestVersion, versionsUrlFor, withdrawVersion } = require("./version-index");
const { findItem, folderUrl } = require("./check-submission");

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Copies the uploaded pictures into the item's folder and returns the
// addresses for the catalogue. A picture's name holds part of its hash, so a
// changed picture gets a new address and no cache keeps showing the old one.
function writePictures(submission, report, filesDir) {
  const base = folderUrl(submission);
  const address = (item, name) => {
    if (item.url) return item.url;
    const { type, sha256 } = report.uploads[item.upload];
    const file = `${type === "mp4" ? "videos" : "images"}/${name}-${sha256.slice(0, 8)}.${type}`;
    const target = path.join(ROOT, submission.catalogue, submission.id, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(filesDir, item.upload), target);
    return base + file;
  };
  const { cover, hero, images, videos } = submission.pictures;
  return {
    imageUrl: address(cover, "cover"),
    heroUrl: address(hero, "hero"),
    images: images.map((item) => address(item, "shot")),
    videos: videos.map((item) => address(item, "trailer")),
  };
}

function detailFields({ catalogue, details }) {
  const { name, developers, categories, ageRating, contentDescriptors } = details;
  const own = catalogue === "games"
    ? { engine: details.engine, categories, playerModes: details.playerModes, inputSupport: details.inputSupport }
    : { license: details.license, ...(details.homepageUrl ? { homepageUrl: details.homepageUrl } : {}), categories };
  return { name, description: details.description.trim(), developers, ...own, ageRating, contentDescriptors };
}

function buildFields({ build }, report, zipUrl) {
  const { sha256, sizeBytes, launchExe, exeSha256 } = report.build;
  return { version: build.version, zipUrl, sha256, sizeBytes, launchExe, exeSha256 };
}

function editEntry(id, fields) {
  const { entry, index, catalogue } = findItem(id);
  const changes = Object.entries(fields).filter(([field, value]) => !same(entry[field], value));
  if (changes.length) fs.writeFileSync(catalogue.filePath, applyEntryEdits(catalogue, [{ index, changes }]));
  return { ...entry, ...fields };
}

// `report` is checkSubmission()'s answer for exactly these files. `zipUrl` is
// where the build was released, `date` (YYYY-MM-DD) the day it was.
function applySubmission({ submission, report, filesDir, zipUrl = "", date, releaseDateOf = () => "" }) {
  const { kind, id } = submission;
  if (kind === "new" && !findItem(id)) {
    const source = CATALOGUES.find(({ key }) => key === submission.catalogue);
    const catalogue = readCatalogue(source);
    const entry = { id, ...detailFields(submission), ...writePictures(submission, report, filesDir), dateAdded: date, ...buildFields(submission, report, zipUrl) };
    fs.writeFileSync(catalogue.filePath, insertEntry(catalogue, entry));
    return;
  }
  const before = findItem(id)?.entry;
  if (!before) throw new Error(`${id} is not in the catalogue`);
  // A second run finds its own entry. Anyone else's keeps its page and its owner.
  if (kind === "new" && before.zipUrl !== zipUrl) throw new Error(`${id} was taken in the meantime`);

  if (kind === "page") {
    const fields = { ...detailFields(submission), ...writePictures(submission, report, filesDir) };
    // An emptied website: no field is ever removed, so it is written empty.
    if (before.homepageUrl && !fields.homepageUrl) fields.homepageUrl = "";
    editEntry(id, fields);
  } else if (kind === "update") {
    const entry = editEntry(id, buildFields(submission, report, zipUrl));
    const index = upsertLatestVersion({ entry, previous: before, releaseDateOf: (url) => (url === zipUrl ? date : releaseDateOf(url)) });
    if (index.wantsVersionsUrl) editEntry(id, { versionsUrl: versionsUrlFor(id) });
    // A second run sees the new version already in place and keeps its file.
    else if (before.version !== entry.version) throw new Error(index.warnings.join("; ") || "The versions file was not written");
  } else if (kind === "withdraw") {
    withdrawVersion({ entry: before, version: submission.withdraw.version, reason: submission.withdraw.reason, releaseDateOf });
    editEntry(id, { versionsUrl: versionsUrlFor(id) });
  }
}

module.exports = { applySubmission };
