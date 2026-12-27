# native/

English | [中文](README.zh.md)

Native source and public packages maintained with DeepSeek Harness. The [`system/` workspace](system/README.md) owns the Landlock launcher and POSIX flock binding, their platform packages, and the [release procedure](system/docs/release.md). `cloud-files/` owns `verboo-files`, the program that keeps project files the same on a computer and on a customer server.

## Workspace and release boundary

`system/` and its packages belong to the repository's root pnpm workspace and lockfile. Harness consumers use the current workspace entry package during development and CI, so a launcher contract change and its consumer update can land and be tested together.

The main repository's `Node Addon System` workflow builds and tests each supported architecture. Its Apple Silicon job runs only when `native/system` changes or on manual dispatch, because those runners are scarce. `Node Addon System Release` assembles those native artifacts, packs and verifies the npm tarballs, then optionally publishes them under one native version. The entry package retains platform packages as npm optional dependencies, so npm still installs only the package matching the user's operating system and CPU.

## Cloud files program

`cloud-files/` is a Go module that uses Mutagen's MIT-licensed synchronization as a library. The desktop Host runs `verboo-files host` and controls it over its standard streams; the server runs `verboo-files serve` for each connection. Neither end listens on a port. Desktop packaging and the [engine package](../scripts/cloud-engine.mjs) compile it from the locked modules, so both ends come from the same commit, and `protocol` in [main.go](cloud-files/main.go) changes when they can no longer work together. The `Cloud files program` workflow tests it on Linux, macOS and Windows, including the [license file](cloud-files/THIRD-PARTY-LICENSES) that every build carries.
