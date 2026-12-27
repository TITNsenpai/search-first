# `search-first-accel` (Optional Zero-Crate Rust Native Accelerator)

Optional native Rust sidecar for [`search-first`](../../README.md), written using **100% Rust `std` (`0` external crates in `Cargo.toml`)** so builds are offline-reproducible and carry zero third-party supply-chain risk.

`search-first` never requires Rust — when `search-first-accel` is absent or disabled (`SEARCH_FIRST_ACCEL=0`), the engine runs its built-in pure Node.js implementation with identical byte-for-byte results.

## Build & Benchmark

```bash
# Build native release binary (requires cargo / rustc)
node ./bin/search-first.mjs accel build

# Check status and compare native Rust vs pure Node timings
node ./bin/search-first.mjs accel status
node ./bin/search-first.mjs accel bench
```
