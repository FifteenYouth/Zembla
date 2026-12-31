import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const tmpRoot = resolve(root, ".tmp");

// 复用现有构建缓存清理检查。
execFileSync(process.execPath, [join(root, "scripts", "check-build-cache.mjs")], {
  cwd: root,
  stdio: "inherit",
});

function isInsideTmp(candidate) {
  if (!candidate || !candidate.trim()) return false;
  const rel = relative(tmpRoot, resolve(candidate));
  return rel !== "" && !rel.startsWith("..") && rel !== ".";
}

const env = { ...process.env };
// 避免与本机安装版、管理员启动脚本或其他宿主编辑器注入的 WebView2 目录/参数冲突。
delete env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS;
if (!isInsideTmp(env.WEBVIEW2_USER_DATA_FOLDER)) {
  const localWebViewDir = join(tmpRoot, "webview2-dev-local");
  mkdirSync(localWebViewDir, { recursive: true });
  env.WEBVIEW2_USER_DATA_FOLDER = localWebViewDir;
} else {
  mkdirSync(resolve(env.WEBVIEW2_USER_DATA_FOLDER), { recursive: true });
}

const isWin = process.platform === "win32";
const tauriBin = join(root, "node_modules", ".bin", isWin ? "tauri.cmd" : "tauri");
const args = ["dev", ...process.argv.slice(2)];

const child = spawn(tauriBin, args, {
  cwd: root,
  env,
  stdio: "inherit",
  shell: isWin,
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}

child.on("error", (err) => {
  console.error("启动 tauri dev 失败:", err);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
