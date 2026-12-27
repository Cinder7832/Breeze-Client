#!/usr/bin/env node
"use strict";

// What the "Publishing" workflow runs. It asks Breeze's publishing-runner
// function for one submission, checks or publishes it, and reports back.
//
//   node scripts/publishing-runner.js check <submission id>
//   node scripts/publishing-runner.js publish <submission id>
//
// It proves which workflow it is with GitHub's own OIDC token, so there is no
// shared secret. Download links are signed and are never printed.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");
const { checkSubmission, findItem } = require("./check-submission");
const { publishSubmission } = require("./publish-submission");

const AUDIENCE = "breeze-publishing";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function identityToken() {
  const { ACTIONS_ID_TOKEN_REQUEST_URL: url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: token } = process.env;
  if (!url || !token) throw new Error("No OIDC token: the job needs `id-token: write`");
  const res = await fetch(`${url}&audience=${AUDIENCE}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`GitHub's OIDC endpoint answered HTTP ${res.status}`);
  return (await res.json()).value;
}

// A new token for every call: one lasts minutes, a large upload longer.
async function call(body) {
  const res = await fetch(process.env.PUBLISHING_RUNNER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await identityToken()}` },
    body: JSON.stringify(body),
  });
  const answer = await res.json().catch(() => null);
  if (!res.ok || !answer || !answer.ok) throw new Error(`publishing-runner refused "${body.action}": ${(answer && answer.code) || `HTTP ${res.status}`}`);
  return answer;
}

async function downloadFiles(files, filesDir) {
  for (const { name, url } of files) {
    if (!/^[a-z0-9-]{1,80}$/.test(name)) throw new Error("A file has a name that can't be used");
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${name} could not be downloaded (HTTP ${res.status})`);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(path.join(filesDir, name)));
  }
}

function scanBuild(zipPath, folder) {
  try {
    execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "scan-build.ps1"), "-Zip", zipPath, "-Folder", folder], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    return { result: "clean", details: "" };
  } catch (err) {
    const details = String(err.stdout || "").trim().slice(0, 1000);
    return { result: err.status === 2 ? "found" : "unavailable", details };
  }
}

async function main() {
  const [mode, submissionId] = process.argv.slice(2);
  if (!["check", "publish"].includes(mode) || !UUID.test(submissionId || "")) throw new Error("Usage: publishing-runner.js check|publish <submission id>");
  const workDir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "breeze-publishing-"));
  const filesDir = path.join(workDir, "files");
  fs.mkdirSync(filesDir);
  let job = null;
  try {
    job = await call({ action: "job", mode, submissionId });
    await downloadFiles(job.files, filesDir);
    if (mode === "check") {
      const report = await checkSubmission(job.submission, filesDir);
      if (report.ok && report.build) {
        report.scan = scanBuild(path.join(filesDir, job.submission.build.upload), path.join(workDir, "unpacked"));
        if (report.scan.result === "found") report.problems.push({ part: "build", message: "The malware scan found something in this build" });
        // Never passed on unscanned.
        if (report.scan.result === "unavailable") throw new Error(`The scan could not be done: ${report.scan.details}`);
        report.ok = !report.problems.length;
      }
      await call({ action: "checked", submissionId, sent: job.sent, report });
      console.log(report.ok ? "Checked: ready for review" : `Checked: ${report.problems.length} problem(s)`);
    } else {
      const { submission } = job;
      const name = submission.details ? submission.details.name : findItem(submission.id).entry.name;
      const { date } = await publishSubmission({ submission, report: job.report, filesDir, name, notes: submission.notes || "" });
      await call({ action: "published", submissionId, date });
      console.log("Published");
    }
  } catch (err) {
    // Without a job there is nothing of ours to report on.
    if (job) await call({ action: "failed", mode, submissionId, sent: job.sent }).catch(() => {});
    throw err;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err.stderr ? `${err.message}\n${err.stderr}` : err.message);
  process.exit(1);
});
