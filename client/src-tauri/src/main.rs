// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Linux 上 WebKitGTK 的 DMA-BUF 渲染器在部分驱动（含 NVIDIA）会导致白屏/黑屏，
    // 合成模式在部分 Wayland 合成器下会让整窗 UI 失去响应。仅在不曾被外部显式设置时写入。
    // 参考 tauri-apps/tauri#9394。
    #[cfg(target_os = "linux")]
    {
        if std::env::var("WEBKIT_DISABLE_DMABUF_RENDERER").is_err() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
        if std::env::var("WEBKIT_DISABLE_COMPOSITING_MODE").is_err() {
            std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        }
    }

    loom_lib::run()
}
