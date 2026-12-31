fn main() {
    link_clang_runtime();
    tauri_build::build()
}

/// The prebuilt ONNX Runtime for macOS calls `__isPlatformVersionAtLeast`, which
/// lives in clang's runtime. rustc does not link that library, so the release
/// build fails without this.
fn link_clang_runtime() {
    let macos = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos");
    if !macos || std::env::var_os("CARGO_FEATURE_CPU_EMBEDDINGS").is_none() {
        return;
    }
    let output = std::process::Command::new("clang")
        .arg("--print-resource-dir")
        .output()
        .expect("clang is required to build for macOS");
    let resources = String::from_utf8_lossy(&output.stdout);
    println!("cargo:rustc-link-search=native={}/lib/darwin", resources.trim());
    println!("cargo:rustc-link-lib=clang_rt.osx");
}
