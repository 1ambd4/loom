fn main() {
    // Cargo otherwise reuses the compiled Windows resource library when only
    // the icon changes, leaving debug executables with the previous icon.
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}
