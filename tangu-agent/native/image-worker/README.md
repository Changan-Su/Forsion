# Forsion image worker

This directory contains a Rust prototype for the image fitting path used by
Tangu Agent. It is deliberately isolated from the TypeScript implementation so
the caller can keep the TypeScript path as a fallback.

## Build and test

```text
cargo test --manifest-path tangu-agent/native/image-worker/Cargo.toml
cargo build --release --manifest-path tangu-agent/native/image-worker/Cargo.toml
```

The release executable is `target/release/forsion-image-worker.exe` on Windows
and `target/release/forsion-image-worker` on Unix-like systems.

## JSONL protocol

The process stays alive and handles one JSON object per input line. Responses
are one JSON object per output line and are flushed immediately.

Request fields are

```json
{
  "id": "request-id",
  "op": "fit_image",
  "imageBase64": "...",
  "keepSize": false,
  "maxEdge": 1568,
  "maxPixels": 1150000,
  "keepBytes": 102400,
  "minSaving": 0.8,
  "maxDecodePixels": 24000000,
  "jpegQuality": 80
}
```

The option fields are optional and use the shown defaults. `imageBase64` may
also be a `data:` URL. A fitted image returns

```json
{
  "id": "request-id",
  "ok": true,
  "imageBase64": "...",
  "mime": "image/jpeg",
  "width": 1174,
  "height": 978,
  "fromWidth": 1800,
  "fromHeight": 1500
}
```

An image that should be sent through the TypeScript fallback returns
`{"id":"request-id","ok":true,"unchanged":true}`. Protocol and option
errors return `ok:false` with an `error` string.

## Current behavior

- PNG and JPEG input are supported.
- PNG files with interlacing or bit depth above eight are left unchanged.
- The source dimensions are checked before decoding against
  `maxDecodePixels`.
- Transparent pixels are composited over white before JPEG encoding.
- Downscaling uses area averaging, then applies EXIF orientation for JPEG input.
- JPEG output uses the requested quality, defaulting to 80.
- Output is returned only when it is no larger than `minSaving` times the input
  size, matching the TypeScript fallback's save threshold.

The native binary has no packaging or updater integration. The TypeScript
adapter controls opt-in selection. Packaging and updater integration are
outside this prototype and require a separate release change.

## TypeScript adapter

The image fitting service keeps the Rust path opt-in. Set `TANGU_IMAGE_WORKER`
or `FORSION_IMAGE_WORKER` to this executable before starting Tangu Agent, then
call the async image fitting entrypoints. A missing executable, worker error,
protocol error, timeout, or rejected native result runs the existing TypeScript
implementation on the original bytes. Without either environment variable,
the existing TypeScript path is used directly. HEIC input remains on the
existing HEIC worker path.

The prototype does not add this executable to an installer or updater.
