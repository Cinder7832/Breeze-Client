"use strict";

// What a submitted picture or video really is, from its first bytes and never
// from its name. Part of the publishing scripts (check-submission.js).

const fs = require("fs");

const HEAD_BYTES = 512 * 1024; // a JPEG can hold a large preview before its size

function readHead(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    return buf.subarray(0, fs.readSync(fd, buf, 0, HEAD_BYTES, 0));
  } finally {
    fs.closeSync(fd);
  }
}

function pngSize(b) {
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a) return null;
  return { type: "png", width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

function jpegSize(b) {
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return null;
  let p = 2;
  while (p + 9 < b.length) {
    if (b[p] !== 0xff) return null;
    const marker = b[p + 1];
    if (marker === 0xff) { p++; continue; }
    // Start-of-frame markers hold the size; C4, C8 and CC are something else.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { type: "jpg", height: b.readUInt16BE(p + 5), width: b.readUInt16BE(p + 7) };
    }
    p += 2 + b.readUInt16BE(p + 2);
  }
  return null;
}

function webpSize(b) {
  if (b.length < 30 || b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WEBP") return null;
  const kind = b.toString("latin1", 12, 16);
  if (kind === "VP8X") return { type: "webp", width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  if (kind === "VP8 ") return { type: "webp", width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (kind === "VP8L") {
    const bits = b.readUInt32LE(21);
    return { type: "webp", width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

// { type: "png" | "jpg" | "webp", width, height }, or null for anything else.
function readImageInfo(filePath) {
  const b = readHead(filePath);
  const info = pngSize(b) || jpegSize(b) || webpSize(b);
  return info && info.width > 0 && info.height > 0 ? info : null;
}

function isMp4(filePath) {
  const b = readHead(filePath);
  return b.length >= 12 && b.toString("latin1", 4, 8) === "ftyp";
}

module.exports = { readImageInfo, isMp4 };
