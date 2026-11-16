//! 导出 IPC 绑定到 `src/ipc/bindings.ts`。
//!
//! CI 里重新生成并 `git diff --exit-code` 校验，确保提交的绑定与代码一致。
//! 用法：`cargo run -p zembla --bin export-bindings`
//!
//! 输出路径以本 crate 目录为基准，所以从仓库根或从 `src-tauri` 里运行都一样。

use std::path::Path;

fn main() {
    // 编译期拿到 src-tauri 的绝对路径，避免依赖运行时工作目录。
    let crate_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let out = crate_dir.join("../src/ipc/bindings.ts");

    zembla_lib::build_bindings()
        .export(specta_typescript::Typescript::default(), &out)
        .expect("导出 IPC 绑定失败");

    println!("已导出 {}", out.display());
}
