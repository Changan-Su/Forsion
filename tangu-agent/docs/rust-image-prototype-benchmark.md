# Rust image shrink benchmark

`image-shrink-bench.mjs` compares the current TypeScript implementation in `src/services/imageShrink.ts` with the optional Rust JSONL worker. It runs locally against deterministic PNG and JPEG fixtures. No image is sent to a model provider.

## Build and run

From the `tangu-agent` directory of this checkout, install dependencies and build the TypeScript package first.

```powershell
npm install
npm run build
cargo build --release --manifest-path native/image-worker/Cargo.toml
node scripts/image-shrink-bench.mjs --json=.tmp/image-shrink.json --report=.tmp/image-shrink.md
```

The default Rust binary is `native/image-worker/target/release/forsion-image-worker.exe` on Windows and `native/image-worker/target/release/forsion-image-worker` elsewhere. Use `--rust=<path>` to select another build. A missing Rust binary still writes the TypeScript baseline and records Rust as `unavailable`, then exits non-zero unless `--skip-rust` was supplied. Desktop installers build this binary on their destination runner and include it under `resources/tangu-server/native/image-worker/target/release`; the TypeScript path remains the fallback.

If only the TypeScript baseline is needed, use `--skip-rust`. If `dist/services/imageShrink.js` is absent, build first or pass `--ts-module=<path-to-imageShrink.js>`. The benchmark loads compiled JavaScript so local `.js` imports and the native fallback adapter resolve through the package build exactly as they do in the engine.

## CLI

```text
--iterations=N       Measured iterations per fixture, default 20
--warmup=N           Unmeasured warmups per fixture, default 3
--timeout-ms=N       Per Rust request timeout, default 30000
--only=<fixture>     png-screenshot, png-photo, jpeg-large or jpeg-wide
--rust=<path>        Rust worker path
--ts-module=<path>   Compiled imageShrink.js path
--skip-rust          Run only the TypeScript baseline
--json=<path>        Write the machine-readable report
--report=<path>      Write the Markdown report
--quiet              Suppress the Markdown report on stdout
```

## Output and measurement

The JSON report has schema version 1 and contains one record per backend and fixture. Each record includes input dimensions and hash, wall latency p50/p95/p99, CPU milliseconds per run, observed RSS before/after/observedPeak/observedDelta and output geometry. The comparison section includes p95 speedup and semantic parity.

TypeScript CPU time comes from the Node process resource usage counters. TypeScript RSS is a case-local before/after `process.memoryUsage().rss` observation. Rust runs as a persistent child process. On Linux the script reads `/proc` and gets the CPU tick rate from `getconf CLK_TCK`, on macOS it uses `ps`, and on Windows it samples `Get-Process` through PowerShell. When a platform cannot expose a counter, the field is `null` and the report identifies the measurement source. RSS fields are observations and do not claim allocator high-water marks because a short-lived allocation can fall between samples.

Rust encoders may produce different JPEG bytes from `jpeg-js`. The parity check therefore compares every measured iteration's unchanged state, output MIME, output dimensions and reported source dimensions. It also requires decodable JPEG output with the reported dimensions and stable semantic output within each backend. Byte-for-byte equality is not required.

The fixture generation and input hashing happen outside the timed region. Rust requests include the same limits as the TypeScript path

- maximum edge 1568 pixels
- maximum total pixels 1,150,000
- inputs at or below 100 KiB may remain unchanged
- JPEG quality 80 for fitted images
- minimum saving 20 percent before replacing an input image

The benchmark is a comparison instrument rather than a release gate. Run it on the same machine, with the same build mode and iteration count, when comparing commits. Keep the JSON and Markdown reports with the performance evidence for the prototype.
