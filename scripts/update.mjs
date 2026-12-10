#!/usr/bin/env node
// `npm run update`: bring this copy of Meridian Terminal up to the latest version.
//
// Only Meridian Terminal's own code changes. Your settings and watchlist live in a separate
// folder (~/Library/Application Support/Meridian) and are never touched here.
//
// This is a plain script with no build step, so it works even when the
// installed copy is too old or too broken to start.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skipInstall = process.argv.includes("--no-install");

const say = (text = "") => console.log(text);
const stop = (text) => {
  console.error(`\n${text}\n`);
  process.exit(1);
};
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const version = () => {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version);
  } catch {
    return "unknown";
  }
};
const repoUrl = () => {
  try {
    return git("remote", "get-url", "origin").replace(/\.git$/, "");
  } catch {
    return "the Meridian Terminal repository";
  }
};

if (!fs.existsSync(path.join(root, ".git"))) {
  stop(
    "This copy of Meridian Terminal was installed from npm, so it is updated with npm:\n\n" +
      "  npm install -g meridian-terminal@latest\n\n" +
      "Your settings and watchlist are kept in a separate folder and will still be there.",
  );
}

// npm sometimes rewrites package-lock.json on install. That is not a change the
// user made, and it must not block an update.
try {
  git("checkout", "--", "package-lock.json");
} catch {
  // Not present or not changed.
}

const changed = git("status", "--porcelain", "--untracked-files=no");
if (changed) {
  stop(
    "Meridian Terminal's own files have been changed on this computer, so updating could overwrite that work:\n\n" +
      changed
        .split("\n")
        .map((line) => `  ${line.replace(/^\s*\S+\s+/, "")}`)
        .join("\n") +
      "\n\nNothing was updated. To throw those changes away and update, run:\n\n" +
      "  git checkout -- .\n  npm run update\n\n" +
      "Your settings and watchlist are not affected either way.",
  );
}

const before = { commit: git("rev-parse", "HEAD"), version: version() };
say(`Meridian Terminal ${before.version}: checking for a newer version…`);

try {
  git("pull", "--ff-only", "--quiet");
} catch (error) {
  const detail = String(error.stderr ?? error.message ?? "").trim();
  stop(
    "The update could not be downloaded.\n\n" +
      (detail ? `${detail}\n\n` : "") +
      `Check your internet connection and try again. If it keeps failing, download a fresh copy from ${repoUrl()}.\n` +
      "Your settings and watchlist are not affected.",
  );
}

if (git("rev-parse", "HEAD") === before.commit) {
  say(`Meridian Terminal is already up to date (version ${before.version}).`);
  process.exit(0);
}

if (!skipInstall) {
  say("Installing the new version. This can take a minute.\n");
  const install = spawnSync("npm", ["install"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (install.status !== 0) {
    stop(
      "The new version was downloaded, but installing it failed (see the messages above).\n" +
        "Run `npm install` again in this folder. Your settings and watchlist are not affected.",
    );
  }
}

const after = version();
say();
say(after === before.version ? `Meridian Terminal was updated (still version ${after}, with newer fixes).` : `Meridian Terminal was updated: ${before.version} → ${after}.`);
say("Your settings and watchlist were not touched.");
say();
say("To use the new version, quit Meridian Terminal if it is open, then run `npm start`.");
say(`What changed: ${repoUrl()}/commits/main`);
