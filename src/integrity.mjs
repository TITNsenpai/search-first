import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { accelWorkspaceDigest } from "./accel.mjs";

const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const isSubPath = (child, base) => process.platform === "win32"
  ? child.toLowerCase().startsWith((base + path.sep).toLowerCase())
  : child.startsWith(base + path.sep);

function hasGitAncestor(startDir) {
  let cur = startDir;
  while (cur) {
    if (fs.existsSync(path.join(cur, ".git"))) return true;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

// Hash worktree bytes, including unstaged edits, untracked files and modes.
// No paths or file contents are written to the ledger.
export function workspaceDigest(cwd, dataDir) {
  const nativeRes = accelWorkspaceDigest(cwd, dataDir);
  if (nativeRes.handled) return nativeRes.digest;
  return workspaceDigestNode(cwd, dataDir);
}

export function workspaceDigestNode(cwd, dataDir) {
  let root = path.resolve(cwd);
  let state = dataDir && path.resolve(dataDir);
  const digest = createHash("sha256");
  const started = Date.now();
  let bytes = 0, count = 0;
  function check() {
    if (++count > 20000 || bytes > 128 * 1024 * 1024 || Date.now() - started > 3000) throw Error("Snapshot limit");
  }
  function skip(file) {
    if (!state) return false;
    if (!samePath(state, root) && isSubPath(state, root)) return samePath(file, state) || isSubPath(file, state);
    return samePath(path.dirname(file), state) && /^(?:(?:audit-events|outcomes)\.jsonl(?:\.prev)?|audit\.key|(?:usage-memory|telemetry|skill-index|skill-paths|skill-scan-cache|t2-state)\.json|projects)$/.test(path.basename(file));
  }
  const verifiedParents = new Set();
  function add(file) {
    if (skip(file)) return;
    const s = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!s) return;
    if (s.isDirectory()) throw Error("Nested worktree");
    if (!s.isFile() && !s.isSymbolicLink()) throw Error("Unsupported file");
    bytes += s.size; check();
    const parentDir = path.dirname(file);
    const parentKey = process.platform === "win32" ? parentDir.toLowerCase() : parentDir;
    if (!verifiedParents.has(parentKey)) {
      if (!samePath(fs.realpathSync(parentDir), parentDir)) throw Error("Symlink ancestor");
      verifiedParents.add(parentKey);
    }
    const hash = createHash("sha256").update(s.isSymbolicLink() ? fs.readlinkSync(file) : fs.readFileSync(file)).digest("hex");
    digest.update(JSON.stringify([path.relative(root, file), s.mode, hash]));
  }
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      if (name === ".git" || name === "node_modules" || skip(file)) continue;
      check();
      if (fs.lstatSync(file).isDirectory()) walk(file);
      else add(file);
    }
  }
  try {
    root = fs.realpathSync(root);
    verifiedParents.add(process.platform === "win32" ? root.toLowerCase() : root);
    if (state && fs.existsSync(state)) state = fs.realpathSync(state);
    let names;
    if (hasGitAncestor(root)) {
      try {
        names = execFileSync("git", ["-c", "core.fsmonitor=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."],
          { cwd: root, timeout: 1500, maxBuffer: 4 * 1024 * 1024, encoding: "utf8", stdio: ["ignore","pipe","ignore"] });
      } catch (error) {
        if (error.code !== "ENOENT" && error.status !== 128) return null;
      }
    }
    if (names === undefined) walk(root);
    else for (const name of [...new Set(names.split("\0").filter(Boolean))].sort()) {
      const file = path.resolve(root, name);
      if (!isSubPath(file, root) || name.includes("\uFFFD")) return null;
      add(file);
    }
    return digest.digest("hex");
  } catch { return null; }
}
