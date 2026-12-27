"use strict";

// The rules for a submission from Breeze's Publishing page, and the shape it
// arrives in. Everything in it was typed by a developer, so nothing is used
// before validateSubmission() has passed.
//
//   { kind: "new" | "update" | "page" | "withdraw",
//     catalogue: "games" | "apps", id,
//     details:  { name, description, developers, engine, license, homepageUrl,
//                 categories, playerModes, inputSupport, ageRating,
//                 contentDescriptors }                          (new, page)
//     pictures: { cover, hero, images: [], videos: [] }         (new, page)
//               each is { upload: "<file name>" } or { url } for one it has
//     build:    { upload, version, launchExe }                  (new, update)
//     withdraw: { version, reason },                            (withdraw)
//     links: ["https://..."],                                   (new, page)
//     notes: "what's new, Markdown" }                           (new, update)
//
// A part that doesn't belong to the kind is refused, because later steps act on
// whatever is there.
//
// A problem is { part, message }: `part` is where the editor shows it and
// `message` is read by the developer.

const LIMITS = {
  name: 80,
  description: 8000,
  listItem: 60,
  list: 20,
  images: 20,
  videos: 5,
  reason: 300,
  links: 12,
  link: 300,
  notes: 20000,
  imageBytes: 10 * 1024 * 1024,
  videoBytes: 50 * 1024 * 1024,
  buildBytes: 2 * 1024 ** 3 - 1, // GitHub refuses 2 GiB and more
  unpackedBytes: 8 * 1024 ** 3, // what the scan can unpack on a GitHub runner
  zipFiles: 100000,
};
const KINDS = ["new", "update", "page", "withdraw"];
const PARTS = {
  new: ["details", "pictures", "build", "links", "notes"],
  update: ["build", "notes"],
  page: ["details", "pictures", "links"],
  withdraw: ["withdraw"],
};
const PLAYER_MODES = ["singleplayer", "multiplayer"];
const INPUT_SUPPORT = ["keyboardMouse", "controller"];
const AGE_RATINGS = [3, 7, 12, 16, 18];

const ID = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
// Goes into a release tag, a file name and page markup.
const VERSION = /^\d[0-9A-Za-z.-]{0,31}$/;
const UPLOAD = /^[a-z0-9-]{1,80}$/;
const RESERVED_NAME = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
// Control, invisible and direction-changing characters. New lines are allowed
// in the description only.
const UNSAFE_TEXT = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

const isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const isVersion = (value) => typeof value === "string" && VERSION.test(value) && !value.includes("..") && !value.endsWith(".");

function textProblem(value, max, { multiline = false } = {}) {
  if (typeof value !== "string" || !value.trim()) return "is missing";
  if (value.length > max) return `is longer than ${max} characters`;
  if (UNSAFE_TEXT.test(value) || (!multiline && value.includes("\n"))) return "has characters that can't be shown";
  return "";
}

function checkList(add, part, label, value, { required = false, allowed = null } = {}) {
  if (!Array.isArray(value)) return add(part, `${label} is missing`);
  if (required && !value.length) return add(part, `${label} is missing`);
  if (value.length > LIMITS.list) return add(part, `${label} has more than ${LIMITS.list} entries`);
  if (new Set(value).size !== value.length) add(part, `${label} lists something twice`);
  for (const item of value) {
    if (allowed ? !allowed.includes(item) : textProblem(item, LIMITS.listItem)) return add(part, `${label} has an entry that can't be used`);
  }
}

const isHttps = (value) => {
  if (typeof value !== "string" || value.length > LIMITS.link || /\s/.test(value) || UNSAFE_TEXT.test(value)) return false;
  try {
    const url = new URL(value);
    return value.startsWith("https://") && !url.username && !url.password;
  } catch {
    return false;
  }
};

function checkDetails(add, details, catalogue) {
  if (!isObject(details)) return add("details", "The page details are missing");
  const name = textProblem(details.name, LIMITS.name);
  if (name) add("name", `The name ${name}`);
  const description = textProblem(details.description, LIMITS.description, { multiline: true });
  if (description) add("description", `The description ${description}`);
  checkList(add, "developers", "Developers", details.developers, { required: true });
  checkList(add, "categories", "Category", details.categories, { required: true });
  checkList(add, "contentDescriptors", "Content", details.contentDescriptors);
  if (!AGE_RATINGS.includes(details.ageRating)) add("ageRating", "The age rating is missing");
  if (catalogue === "games") {
    const engine = textProblem(details.engine, LIMITS.listItem);
    if (engine) add("engine", `The game engine ${engine}`);
    checkList(add, "playerModes", "Player modes", details.playerModes, { required: true, allowed: PLAYER_MODES });
    checkList(add, "inputSupport", "Input support", details.inputSupport, { required: true, allowed: INPUT_SUPPORT });
  } else {
    const license = textProblem(details.license, LIMITS.listItem);
    if (license) add("license", `The license ${license}`);
    if (details.homepageUrl) {
      if (!isHttps(details.homepageUrl)) add("homepageUrl", "The website must be an https:// address");
    }
  }
}

function checkPictures(add, pictures, folderUrl) {
  if (!isObject(pictures)) return add("cover", "The pictures are missing");
  const check = (part, label, item) => {
    if (isObject(item) && typeof item.upload === "string" && UPLOAD.test(item.upload)) return;
    // An address may only name a file this item already has.
    if (isObject(item) && typeof item.url === "string" && item.url.startsWith(folderUrl) && !/[?#]|\.\./.test(item.url)) return;
    add(part, item ? `${label} can't be used` : `${label} is missing`);
  };
  check("cover", "The cover picture", pictures.cover);
  check("hero", "The hero picture", pictures.hero);
  for (const [part, label, max] of [["images", "A screenshot", LIMITS.images], ["videos", "A video", LIMITS.videos]]) {
    const list = pictures[part];
    if (!Array.isArray(list)) { add(part, `${label} can't be used`); continue; }
    if (list.length > max) add(part, `There are more than ${max} ${part === "images" ? "screenshots" : "videos"}`);
    list.forEach((item) => check(part, label, item || {}));
  }
}

// Every problem that can be found without opening the files. `folderUrl` is
// the public address of the item's own folder.
function validateSubmission(submission, { folderUrl }) {
  const problems = [];
  const add = (part, message) => { problems.push({ part, message }); };
  if (!isObject(submission) || !KINDS.includes(submission.kind)) return [{ part: "page", message: "This submission can't be read" }];
  const { kind, catalogue, id } = submission;
  if (!["games", "apps"].includes(catalogue)) add("page", "Choose whether this is a game or an app");
  if (typeof id !== "string" || !ID.test(id) || RESERVED_NAME.test(id)) add("name", "The page address can only have small letters, numbers and dashes");
  const extra = ["details", "pictures", "build", "withdraw", "links", "notes"].filter((part) => !PARTS[kind].includes(part) && submission[part] !== undefined && submission[part] !== null);
  if (extra.length) add("page", `This can't hold ${extra.join(", ")}. Discard it and start again`);
  if (problems.length) return problems;

  const { links, notes } = submission;
  if (links !== undefined && links !== null) {
    if (!Array.isArray(links) || links.length > LIMITS.links) add("links", `There can be up to ${LIMITS.links} links`);
    else if (!links.every(isHttps)) add("links", "Every link must be an https:// address");
  }
  if (notes !== undefined && notes !== null && notes !== "") {
    const problem = typeof notes === "string" && !notes.trim() ? "" : textProblem(typeof notes === "string" ? notes.replace(/[\t\r]/g, "") : notes, LIMITS.notes, { multiline: true });
    if (problem) add("notes", `What's new ${problem}`);
  }
  if (kind === "new" || kind === "page") {
    checkDetails(add, submission.details, catalogue);
    checkPictures(add, submission.pictures, folderUrl);
  }
  if (kind === "new" || kind === "update") {
    const build = submission.build;
    if (!isObject(build) || typeof build.upload !== "string" || !UPLOAD.test(build.upload)) add("build", "The build is missing");
    else {
      if (!isVersion(build.version)) add("version", "The version must start with a number, like 1.0.0");
      if (build.launchExe !== undefined && build.launchExe !== "" && textProblem(build.launchExe, 260)) add("build", "The program to start can't be used");
    }
  }
  if (kind === "withdraw") {
    if (!isObject(submission.withdraw) || typeof submission.withdraw.version !== "string") add("version", "Choose the version to withdraw");
    else {
      const reason = textProblem(submission.withdraw.reason, LIMITS.reason);
      if (reason) add("reason", `The reason ${reason}`);
    }
  }
  return problems;
}

module.exports = { LIMITS, PLAYER_MODES, INPUT_SUPPORT, AGE_RATINGS, isVersion, validateSubmission };
