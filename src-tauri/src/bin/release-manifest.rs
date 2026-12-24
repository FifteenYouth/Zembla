//! 生成发布清单 `latest.json`（含版本号、安装包名、BLAKE3 摘要与字节数）。

use std::{env, fs, path::Path};
use zembla_llm_proxy::{ReleaseManifest, hash_file_blake3, validate_installer_name};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.len() < 2 || args.len() > 3 {
        eprintln!("用法：release-manifest <installer.exe> <output.json> [notes]");
        std::process::exit(2);
    }
    let installer_path = Path::new(&args[0]);
    let output_path = Path::new(&args[1]);
    let notes = args.get(2).cloned().filter(|s| !s.trim().is_empty());

    let asset = installer_path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("安装包文件名无效")?
        .to_owned();
    validate_installer_name(&asset)?;

    let (blake3, size) = hash_file_blake3(installer_path)?;
    let manifest = ReleaseManifest {
        version: env!("CARGO_PKG_VERSION").to_owned(),
        asset,
        blake3,
        size,
        notes,
    };

    let json = serde_json::to_string_pretty(&manifest)?;
    fs::write(output_path, format!("{json}\n"))?;
    println!("已生成发布清单：{}", output_path.display());
    Ok(())
}
