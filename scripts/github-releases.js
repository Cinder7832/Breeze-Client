"use strict";

// This repository's GitHub releases, read from GitHub's public API (no token
// needed; 60 requests an hour, and the whole list takes one or two).

const REPOSITORY = "Cinder7832/Breeze-Client";
const API = `https://api.github.com/repos/${REPOSITORY}`;
// A release uploaded after its real date names it in a comment GitHub doesn't
// show. Breeze reads it too.
const DATE_COMMENT = /<!--\s*breeze-date:\s*(\d{4}-\d{2}-\d{2})\s*-->/i;

async function listReleases() {
  const releases = [];
  for (let page = 1; ; page++) {
    const res = await fetch(`${API}/releases?per_page=100&page=${page}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "breeze-catalogue-scripts" },
    });
    if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`);
    const batch = await res.json();
    releases.push(...batch);
    if (batch.length < 100) return releases;
  }
}

// The tag in a download link of this repository's releases, or "".
function releaseTagOf(zipUrl) {
  let url;
  try { url = new URL(zipUrl); } catch { return ""; }
  const m = url.hostname === "github.com" && url.pathname.match(/^\/([^/]+\/[^/]+)\/releases\/download\/([^/]+)\//);
  return m && m[1].toLowerCase() === REPOSITORY.toLowerCase() ? decodeURIComponent(m[2]) : "";
}

function releaseDate(release) {
  const named = DATE_COMMENT.exec(release.body || "");
  return named ? named[1] : String(release.published_at || "").slice(0, 10);
}

module.exports = { listReleases, releaseTagOf, releaseDate };
