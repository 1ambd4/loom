use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    configure_build_info();

    // Cargo otherwise reuses the compiled Windows resource library when only
    // the icon changes, leaving debug executables with the previous icon.
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}

/// 把构建时的 git 短哈希注入 `LOOM_COMMIT_HASH`。
///
/// 优先使用外部传入的 `LOOM_COMMIT_HASH`（例如从源码包构建、没有 `.git` 时）；
/// 否则在仓库内执行 `git rev-parse --short=7 HEAD`。两者都拿不到时填 `unknown`，
/// 前端「关于」面板照常展示版本号。
fn configure_build_info() {
    println!("cargo:rerun-if-env-changed=LOOM_COMMIT_HASH");
    println!("cargo:rerun-if-env-changed=LOOM_BUILD_CHANNEL");
    println!("cargo:rerun-if-env-changed=LOOM_BUILD_VERSION");

    let manifest_dir = PathBuf::from(
        std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR is set by Cargo"),
    );
    let commit_hash = env_trimmed("LOOM_COMMIT_HASH")
        .or_else(|| git_output(&manifest_dir, &["rev-parse", "--short=7", "HEAD"]))
        .unwrap_or_else(|| "unknown".to_string());
    println!("cargo:rustc-env=LOOM_COMMIT_HASH={commit_hash}");

    let package_version = env_trimmed("CARGO_PKG_VERSION").unwrap_or_else(|| "0.0.0".to_string());
    let channel = env_trimmed("LOOM_BUILD_CHANNEL").unwrap_or_else(|| "dev".to_string());
    let display_version =
        env_trimmed("LOOM_BUILD_VERSION").unwrap_or_else(|| format!("{package_version}-{channel}"));
    println!("cargo:rustc-env=LOOM_BUILD_CHANNEL={channel}");
    println!("cargo:rustc-env=LOOM_BUILD_VERSION={display_version}");

    track_git_head(&manifest_dir);
}

fn env_trimmed(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn git_output(manifest_dir: &Path, args: &[&str]) -> Option<String> {
    let output = Command::new("git")
        .current_dir(manifest_dir)
        .args(args)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?.trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// 让 Cargo 在 HEAD 或当前分支引用变化时重新运行构建脚本，
/// 否则切换 commit 后不会重新编译进新的短哈希。
fn track_git_head(manifest_dir: &Path) {
    let Some(git_dir) = git_output(manifest_dir, &["rev-parse", "--absolute-git-dir"]) else {
        return;
    };
    let git_dir = PathBuf::from(git_dir);
    let head_path = git_dir.join("HEAD");
    if head_path.is_file() {
        println!("cargo:rerun-if-changed={}", head_path.display());
    }

    let packed_refs = git_dir.join("packed-refs");
    if packed_refs.is_file() {
        println!("cargo:rerun-if-changed={}", packed_refs.display());
    }

    if let Ok(head) = fs::read_to_string(&head_path) {
        if let Some(reference) = head.trim().strip_prefix("ref:") {
            let reference_path = git_dir.join(reference.trim());
            if reference_path.is_file() {
                println!("cargo:rerun-if-changed={}", reference_path.display());
            }
        }
    }
}
