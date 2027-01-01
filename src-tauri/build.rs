fn main() {
    link_clang_runtime();
    name_this_build();
    let windows = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc");
    if !windows {
        return tauri_build::build();
    }
    // Tauri gives its manifest only to the app. Without one, test programs get an old
    // system library and end before the first test (0xc0000139). The linker gives it to all.
    let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("windows-app.manifest");
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    let attributes = tauri_build::Attributes::new().windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
    tauri_build::try_build(attributes).expect("the Tauri build step failed");
}

/// Settings → About shows which commit a build came from.
fn name_this_build() {
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git").args(args).output().ok().filter(|output| output.status.success())?;
        Some(String::from_utf8_lossy(&output.stdout).trim().to_string()).filter(|text| !text.is_empty())
    };
    let commit = std::env::var("GITHUB_SHA").ok().map(|sha| sha.chars().take(9).collect()).or_else(|| git(&["rev-parse", "--short=9", "HEAD"]));
    let built = git(&["log", "-1", "--format=%cs"]);
    println!("cargo:rustc-env=LMCODE_COMMIT={}", commit.as_deref().unwrap_or("unknown"));
    println!("cargo:rustc-env=LMCODE_BUILT={}", built.as_deref().unwrap_or("unknown"));
    println!("cargo:rerun-if-env-changed=GITHUB_SHA");
    // Only a new commit changes the answer. Watching more would rebuild on every edit.
    if let Some(head) = git(&["rev-parse", "--git-path", "logs/HEAD"]).filter(|path| std::path::Path::new(path).exists()) {
        println!("cargo:rerun-if-changed={head}");
    }
    println!("cargo:rerun-if-changed=build.rs");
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
