fn main() {
    println!("cargo:rerun-if-env-changed=VERBOO_CHROME_EXTENSION_ID");
    #[cfg(windows)]
    add_windows_version_info();
}

#[cfg(windows)]
fn add_windows_version_info() {
    use tauri_winres::{VersionInfo, WindowsResource};

    let config_path = "../tauri.conf.json";
    println!("cargo:rerun-if-changed={config_path}");
    let config: serde_json::Value =
        serde_json::from_slice(&std::fs::read(config_path).expect("read desktop config"))
            .expect("parse desktop config");
    let product = config["productName"]
        .as_str()
        .expect("desktop product name");
    let version = config["version"].as_str().expect("desktop version");
    let parsed = semver::Version::parse(version).expect("valid desktop version");
    let build = parsed.build.parse::<u16>().map(u64::from).unwrap_or(0);
    let numeric_version =
        (parsed.major << 48) | (parsed.minor << 32) | (parsed.patch << 16) | build;
    WindowsResource::new()
        .set("ProductName", product)
        .set("ProductVersion", version)
        .set("FileVersion", version)
        .set_version_info(VersionInfo::PRODUCTVERSION, numeric_version)
        .set_version_info(VersionInfo::FILEVERSION, numeric_version)
        .compile()
        .expect("write native host Windows version information");
}
