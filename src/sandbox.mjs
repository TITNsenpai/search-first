import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Run an explicitly requested command with read-only copies of selected files.
// No shell unless explicitly supplied in argv, no host-execution fallback.
export function sandbox(argv, { cwd = process.cwd(), inputs = [], timeout = 15000 } = {}) {
  if (process.platform !== "linux" || !fs.existsSync("/usr/bin/bwrap") || !fs.existsSync("/usr/bin/prlimit")) {
    throw Error("Sandbox unavailable. Requires Linux, bubblewrap and prlimit. Command refused.");
  }
  if (!argv?.[0] || inputs.length > 64) throw Error("Provide a command and at most 64 inputs.");
  const root = fs.realpathSync(cwd);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "sf-input-"));
  let total = 0;
  try {
    for (const input of new Set(inputs)) {
      const parts = input.split(/[\\/]/);
      if (path.isAbsolute(input) || parts.some(x => !x || x === "." || x === "..")) throw Error("Unsafe sandbox path");
      let src = root;
      for (const part of parts) {
        src = path.join(src, part);
        if (fs.lstatSync(src).isSymbolicLink()) throw Error("Sandbox input cannot be a symlink");
      }
      const stat = fs.lstatSync(src);
      if (!stat.isFile() || (total += stat.size) > 16 * 1024 * 1024) throw Error("Use regular inputs within 16 MiB.");
      const dst = path.join(work, ...parts);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dst, 0o400);
    }
    const flags = [
      "--unshare-all", "--die-with-parent", "--new-session", "--clearenv", "--cap-drop", "ALL",
      "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
      "--symlink", "usr/bin", "/bin", "--dev", "/dev", "--size", "67108864", "--tmpfs", "/tmp",
      "--ro-bind", process.execPath, "/tools/node", "--ro-bind", work, "/work", "--chdir", "/work",
      "--setenv", "PATH", "/tools:/usr/bin:/bin", "--setenv", "HOME", "/tmp", "--setenv", "LANG", "C.UTF-8",
      "--", "/usr/bin/prlimit", "--cpu=10", "--nproc=128", "--nofile=128", "--fsize=16777216",
      "--as=4294967296", "--", ...argv
    ];
    const result = spawnSync("/usr/bin/bwrap", flags, {
      env: { PATH: "/usr/bin:/bin" }, encoding: "utf8", maxBuffer: 256 * 1024,
      timeout: Math.max(1, Math.min(timeout, 30000)), killSignal: "SIGKILL", stdio: ["ignore","pipe","pipe"]
    });
    if (result.error) throw Error("Sandbox stopped. " + result.error.message);
    return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr, isolated: true };
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}
