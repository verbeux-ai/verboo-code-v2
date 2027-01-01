fn main() {
    println!("cargo:rerun-if-changed=src/macos.m");
    println!("cargo:rerun-if-changed=src/macos.h");
    println!("cargo:rerun-if-changed=src/guide.m");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    cc::Build::new()
        .file("src/macos.m")
        .file("src/guide.m")
        .flag("-fobjc-arc")
        .flag("-mmacosx-version-min=13.5")
        .flag("-Wno-unused-parameter")
        .warnings(true)
        .compile("verboo_computer_use");
    for framework in [
        "AppKit",
        "ApplicationServices",
        "CoreImage",
        "CoreMedia",
        "CoreVideo",
        "ScreenCaptureKit",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
