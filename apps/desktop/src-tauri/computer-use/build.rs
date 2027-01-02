fn main() {
    println!("cargo:rerun-if-changed=src/macos.m");
    println!("cargo:rerun-if-changed=src/macos.h");
    println!("cargo:rerun-if-changed=src/guide.m");
    println!("cargo:rerun-if-changed=src/linux/cast.c");
    println!("cargo:rerun-if-changed=src/linux/cast.h");
    match std::env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("macos") => macos(),
        Ok("linux") => linux(),
        _ => {}
    }
}

/// Only the headers are needed: the library is loaded while the application runs.
fn linux() {
    let library = pkg_config::Config::new()
        .cargo_metadata(false)
        .probe("libpipewire-0.3")
        .expect("building for Linux needs the headers of PipeWire (libpipewire-0.3-dev)");
    cc::Build::new()
        .file("src/linux/cast.c")
        .includes(library.include_paths)
        .flag("-D_REENTRANT")
        .flag("-Wno-missing-field-initializers")
        .flag("-Wno-pedantic")
        .warnings(true)
        .compile("verboo_computer_use_cast");
}

fn macos() {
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
        "QuartzCore",
        "ScreenCaptureKit",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
