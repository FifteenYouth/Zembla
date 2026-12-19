// Only prune the local Cargo dev/test profile. Release bundles and web output
// have separate lifetimes, and the app's WebView data lives outside Build.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = resolve(root, "Build");
const build = join(output, "rust");
const debug = join(build, "debug");
const gib = 1024 ** 3;
const limit = 4 * gib;

function directorySize(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (stat.isSymbolicLink()) throw new Error("构建目录包含链接，已停止清理 " + path);
  if (!stat.isDirectory()) return stat.size;
  let bytes = 0;
  for (const name of readdirSync(path)) {
    bytes += directorySize(join(path, name));
  }
  return bytes;
}

const metadata = JSON.parse(
  execFileSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], {
    cwd: root,
    encoding: "utf8",
  }),
);
for (const dir of [metadata.target_directory, metadata.build_directory ?? metadata.target_directory]) {
  if (resolve(dir) !== build) {
    throw new Error("Cargo 输出目录被覆盖，请检查 CARGO_TARGET_DIR 和 CARGO_BUILD_BUILD_DIR " + dir);
  }
}
if ([output, build].some((path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())) {
  throw new Error("Build 不能是指向其他位置的链接。");
}

const bytes = directorySize(debug);
console.log("Build/rust/debug 占用 " + (bytes / gib).toFixed(2) + " GiB，清理阈值 4 GiB。");
if (bytes > limit) {
  if (!existsSync(join(debug, ".cargo-lock")) || !existsSync(join(debug, "build"))) {
    throw new Error("无法确认 Build/rust/debug 是 Cargo 缓存，已停止自动清理。");
  }
  console.log("正在回收开发和测试缓存，下次编译需要重新生成依赖。");
  execFileSync("cargo", ["clean", "--profile", "dev", "--target-dir", build], {
    cwd: root,
    stdio: "inherit",
  });
}
