use std::io::{self, BufRead, Write};

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use image::codecs::jpeg::JpegEncoder;
use image::{ExtendedColorType, ImageBuffer, ImageFormat, Rgba, RgbaImage};
use serde::Deserialize;
use serde_json::{Value, json};

const MAX_EDGE: u32 = 1_568;
const MAX_PIXELS: u64 = 1_150_000;
const KEEP_BYTES: usize = 100 * 1024;
const MIN_SAVING: f64 = 0.8;
const MAX_DECODE_PIXELS: u64 = 24_000_000;
const JPEG_QUALITY: u8 = 80;
// The adapter rejects larger raw inputs before base64 encoding. Keep an
// independent worker-side guard so direct JSONL callers cannot make the
// process decode an unbounded allocation.
const MAX_INPUT_BYTES: usize = 16 * 1024 * 1024;
const MAX_REQUEST_BYTES: usize = 24 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ImageKind {
    Png,
    Jpeg,
}

#[derive(Clone, Copy, Debug)]
struct Header {
    kind: ImageKind,
    width: u32,
    height: u32,
    orientation: u8,
}

#[derive(Debug, Deserialize)]
struct Request {
    id: Option<Value>,
    op: Option<String>,
    #[serde(rename = "imageBase64")]
    image_base64: Option<String>,
    #[serde(rename = "keepSize", default)]
    keep_size: bool,
    #[serde(rename = "maxEdge")]
    max_edge: Option<u32>,
    #[serde(rename = "maxPixels")]
    max_pixels: Option<u64>,
    #[serde(rename = "keepBytes")]
    keep_bytes: Option<usize>,
    #[serde(rename = "minSaving")]
    min_saving: Option<f64>,
    #[serde(rename = "maxDecodePixels")]
    max_decode_pixels: Option<u64>,
    #[serde(rename = "jpegQuality")]
    jpeg_quality: Option<u8>,
}

#[derive(Clone, Copy, Debug)]
struct Options {
    keep_size: bool,
    max_edge: u32,
    max_pixels: u64,
    keep_bytes: usize,
    min_saving: f64,
    max_decode_pixels: u64,
    jpeg_quality: u8,
}

impl TryFrom<&Request> for Options {
    type Error = String;

    fn try_from(request: &Request) -> Result<Self, Self::Error> {
        let max_edge = request.max_edge.unwrap_or(MAX_EDGE);
        let max_pixels = request.max_pixels.unwrap_or(MAX_PIXELS);
        let keep_bytes = request.keep_bytes.unwrap_or(KEEP_BYTES);
        let min_saving = request.min_saving.unwrap_or(MIN_SAVING);
        let max_decode_pixels = request.max_decode_pixels.unwrap_or(MAX_DECODE_PIXELS);
        let jpeg_quality = request.jpeg_quality.unwrap_or(JPEG_QUALITY);
        if max_edge == 0 {
            return Err("maxEdge must be greater than zero".into());
        }
        if max_pixels == 0 {
            return Err("maxPixels must be greater than zero".into());
        }
        if max_decode_pixels == 0 {
            return Err("maxDecodePixels must be greater than zero".into());
        }
        if !(0.0..=1.0).contains(&min_saving) || !min_saving.is_finite() {
            return Err("minSaving must be finite and between zero and one".into());
        }
        if !(1..=100).contains(&jpeg_quality) {
            return Err("jpegQuality must be between 1 and 100".into());
        }
        Ok(Self {
            keep_size: request.keep_size,
            max_edge,
            max_pixels,
            keep_bytes,
            min_saving,
            max_decode_pixels,
            jpeg_quality,
        })
    }
}

#[derive(Debug)]
enum FitOutcome {
    Unchanged,
    Fitted {
        bytes: Vec<u8>,
        width: u32,
        height: u32,
        from_width: u32,
        from_height: u32,
    },
}

fn read_u16_be(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_be_bytes([
        *bytes.get(offset)?,
        *bytes.get(offset + 1)?,
    ]))
}

fn read_u32_be(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_be_bytes([
        *bytes.get(offset)?,
        *bytes.get(offset + 1)?,
        *bytes.get(offset + 2)?,
        *bytes.get(offset + 3)?,
    ]))
}

fn read_u16(bytes: &[u8], offset: usize, little_endian: bool) -> Option<u16> {
    let raw = [*bytes.get(offset)?, *bytes.get(offset + 1)?];
    Some(if little_endian {
        u16::from_le_bytes(raw)
    } else {
        u16::from_be_bytes(raw)
    })
}

fn read_u32(bytes: &[u8], offset: usize, little_endian: bool) -> Option<u32> {
    let raw = [
        *bytes.get(offset)?,
        *bytes.get(offset + 1)?,
        *bytes.get(offset + 2)?,
        *bytes.get(offset + 3)?,
    ];
    Some(if little_endian {
        u32::from_le_bytes(raw)
    } else {
        u32::from_be_bytes(raw)
    })
}

fn exif_orientation(tiff: &[u8]) -> u8 {
    if tiff.len() < 8 {
        return 1;
    }
    let little_endian = match &tiff[..2] {
        b"II" => true,
        b"MM" => false,
        _ => return 1,
    };
    if read_u16(tiff, 2, little_endian) != Some(42) {
        return 1;
    }
    let Some(ifd_offset) = read_u32(tiff, 4, little_endian).map(|n| n as usize) else {
        return 1;
    };
    let Some(count) = read_u16(tiff, ifd_offset, little_endian).map(|n| n as usize) else {
        return 1;
    };
    for index in 0..count {
        let Some(entry) = ifd_offset.checked_add(2 + index * 12) else {
            return 1;
        };
        if read_u16(tiff, entry, little_endian) != Some(0x0112) {
            continue;
        }
        if read_u16(tiff, entry + 2, little_endian) != Some(3)
            || read_u32(tiff, entry + 4, little_endian) != Some(1)
        {
            return 1;
        }
        let value = read_u16(tiff, entry + 8, little_endian).unwrap_or(1);
        return if (1..=8).contains(&value) {
            value as u8
        } else {
            1
        };
    }
    1
}

fn is_jpeg_sof(marker: u8) -> bool {
    (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc)
}

fn read_header(bytes: &[u8]) -> Option<Header> {
    if bytes.len() >= 29
        && bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        && bytes.get(12..16) == Some(b"IHDR")
    {
        let bit_depth = *bytes.get(24)?;
        let interlace = *bytes.get(28)?;
        if bit_depth > 8 || interlace != 0 {
            return None;
        }
        return Some(Header {
            kind: ImageKind::Png,
            width: read_u32_be(bytes, 16)?,
            height: read_u32_be(bytes, 20)?,
            orientation: 1,
        });
    }

    if bytes.get(0..2) != Some(b"\xff\xd8") {
        return None;
    }
    let mut position = 2usize;
    let mut orientation = 1u8;
    let mut frame = None;
    while position + 2 <= bytes.len() {
        if bytes[position] != 0xff {
            return None;
        }
        let marker = bytes[position + 1];
        if marker == 0xff {
            position += 1;
            continue;
        }
        if marker == 0xda {
            return frame.map(|(width, height)| Header {
                kind: ImageKind::Jpeg,
                width,
                height,
                orientation,
            });
        }
        if matches!(marker, 0x01 | 0xd0..=0xd9) {
            position += 2;
            continue;
        }
        let length = read_u16_be(bytes, position + 2)? as usize;
        if length < 2 || position.checked_add(2 + length)? > bytes.len() {
            return None;
        }
        if marker == 0xe1
            && length >= 8
            && bytes.get(position + 4..position + 10) == Some(b"Exif\0\0")
        {
            orientation = exif_orientation(&bytes[position + 10..position + 2 + length]);
        }
        if is_jpeg_sof(marker) && length >= 7 {
            let height = read_u16_be(bytes, position + 5)? as u32;
            let width = read_u16_be(bytes, position + 7)? as u32;
            frame = Some((width, height));
        }
        position += 2 + length;
    }
    None
}

#[derive(Clone, Debug)]
struct Span {
    start: usize,
    weights: Vec<f64>,
}

fn spans(from: usize, to: usize) -> Vec<Span> {
    let ratio = from as f64 / to as f64;
    (0..to)
        .map(|destination| {
            let a = destination as f64 * ratio;
            let b = (destination + 1) as f64 * ratio;
            let start = a.floor() as usize;
            let end = from.min(b.ceil() as usize);
            let weights = (start..end)
                .map(|source| ((source + 1) as f64).min(b) - (source as f64).max(a))
                .map(|weight| weight / ratio)
                .collect();
            Span { start, weights }
        })
        .collect()
}

fn flatten_on_white(image: &mut RgbaImage) {
    for pixel in image.pixels_mut() {
        let alpha = pixel[3] as u32;
        if alpha == 255 {
            continue;
        }
        for channel in 0..3 {
            pixel[channel] = ((pixel[channel] as u32 * alpha + 255 * (255 - alpha)) / 255) as u8;
        }
        pixel[3] = 255;
    }
}

fn shrink_area(
    source: &RgbaImage,
    width: u32,
    height: u32,
    target_width: u32,
    target_height: u32,
) -> RgbaImage {
    let x_spans = spans(width as usize, target_width as usize);
    let y_spans = spans(height as usize, target_height as usize);
    let mut middle = vec![0.0f32; target_width as usize * height as usize * 3];
    let source = source.as_raw();
    for y in 0..height as usize {
        for x in 0..target_width as usize {
            let span = &x_spans[x];
            let mut channels = [0.0f64; 3];
            for (offset, weight) in span.weights.iter().enumerate() {
                let pixel = (y * width as usize + span.start + offset) * 4;
                for channel in 0..3 {
                    channels[channel] += source[pixel + channel] as f64 * weight;
                }
            }
            let destination = (y * target_width as usize + x) * 3;
            for channel in 0..3 {
                middle[destination + channel] = channels[channel] as f32;
            }
        }
    }

    let mut result =
        ImageBuffer::from_pixel(target_width, target_height, Rgba([255, 255, 255, 255]));
    for y in 0..target_height as usize {
        for x in 0..target_width as usize {
            let span = &y_spans[y];
            let mut channels = [0.0f64; 3];
            for (offset, weight) in span.weights.iter().enumerate() {
                let pixel = ((span.start + offset) * target_width as usize + x) * 3;
                for channel in 0..3 {
                    channels[channel] += middle[pixel + channel] as f64 * weight;
                }
            }
            let output = result.get_pixel_mut(x as u32, y as u32);
            for channel in 0..3 {
                output[channel] = (channels[channel] + 0.5).floor().clamp(0.0, 255.0) as u8;
            }
        }
    }
    result
}

fn upright(source: RgbaImage, orientation: u8) -> RgbaImage {
    if !(2..=8).contains(&orientation) {
        return source;
    }
    let width = source.width();
    let height = source.height();
    let swap = orientation >= 5;
    let output_width = if swap { height } else { width };
    let output_height = if swap { width } else { height };
    let mut output =
        ImageBuffer::from_pixel(output_width, output_height, Rgba([255, 255, 255, 255]));
    for y in 0..output_height {
        for x in 0..output_width {
            let a = if swap { y } else { x };
            let b = if swap { x } else { y };
            let source_x = if matches!(orientation, 2 | 3 | 7 | 8) {
                width - 1 - a
            } else {
                a
            };
            let source_y = if matches!(orientation, 3 | 4 | 6 | 7) {
                height - 1 - b
            } else {
                b
            };
            let pixel = source.get_pixel(source_x, source_y);
            output.put_pixel(x, y, Rgba([pixel[0], pixel[1], pixel[2], 255]));
        }
    }
    output
}

fn encode_jpeg(image: &RgbaImage, quality: u8) -> Result<Vec<u8>, String> {
    let mut rgb = Vec::with_capacity(image.width() as usize * image.height() as usize * 3);
    for pixel in image.pixels() {
        rgb.extend_from_slice(&pixel.0[..3]);
    }
    let mut output = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut output, quality);
    encoder
        .encode(&rgb, image.width(), image.height(), ExtendedColorType::Rgb8)
        .map_err(|error| format!("JPEG encode failed: {error}"))?;
    Ok(output)
}

fn fit_image(bytes: &[u8], options: Options) -> FitOutcome {
    if bytes.len() <= options.keep_bytes {
        return FitOutcome::Unchanged;
    }
    let Some(header) = read_header(bytes) else {
        return FitOutcome::Unchanged;
    };
    let source_pixels = u64::from(header.width) * u64::from(header.height);
    if header.width == 0 || header.height == 0 || source_pixels > options.max_decode_pixels {
        return FitOutcome::Unchanged;
    }
    let scale = if options.keep_size {
        1.0
    } else {
        (options.max_edge as f64 / u32::max(header.width, header.height) as f64)
            .min((options.max_pixels as f64 / source_pixels as f64).sqrt())
            .min(1.0)
    };
    if scale == 1.0 && header.kind == ImageKind::Jpeg {
        return FitOutcome::Unchanged;
    }
    let format = match header.kind {
        ImageKind::Png => ImageFormat::Png,
        ImageKind::Jpeg => ImageFormat::Jpeg,
    };
    let decoded = match image::load_from_memory_with_format(bytes, format) {
        Ok(image) => image.to_rgba8(),
        Err(_) => return FitOutcome::Unchanged,
    };
    if decoded.width() != header.width || decoded.height() != header.height {
        return FitOutcome::Unchanged;
    }
    let mut decoded = decoded;
    flatten_on_white(&mut decoded);
    let target_width = ((header.width as f64 * scale).floor() as u32).max(1);
    let target_height = ((header.height as f64 * scale).floor() as u32).max(1);
    let resized = if scale < 1.0 {
        shrink_area(
            &decoded,
            header.width,
            header.height,
            target_width,
            target_height,
        )
    } else {
        decoded
    };
    let oriented = upright(resized, header.orientation);
    let Ok(encoded) = encode_jpeg(&oriented, options.jpeg_quality) else {
        return FitOutcome::Unchanged;
    };
    if encoded.len() as f64 > bytes.len() as f64 * options.min_saving {
        return FitOutcome::Unchanged;
    }
    let (from_width, from_height) = if header.orientation >= 5 {
        (header.height, header.width)
    } else {
        (header.width, header.height)
    };
    FitOutcome::Fitted {
        bytes: encoded,
        width: oriented.width(),
        height: oriented.height(),
        from_width,
        from_height,
    }
}

fn data_bytes(value: &str) -> Result<Vec<u8>, String> {
    let encoded = value
        .strip_prefix("data:")
        .and_then(|value| value.split_once(',').map(|(_, encoded)| encoded))
        .unwrap_or(value);
    let bytes = BASE64
        .decode(encoded)
        .map_err(|error| format!("inputBase64 is not valid base64: {error}"))?;
    if bytes.len() > MAX_INPUT_BYTES {
        return Err(format!("image input exceeds {MAX_INPUT_BYTES} bytes"));
    }
    Ok(bytes)
}

fn with_id(mut response: Value, id: Option<Value>) -> Value {
    if let Value::Object(object) = &mut response {
        object.insert("id".into(), id.unwrap_or(Value::Null));
    }
    response
}

/// Read one JSONL frame without letting a malformed client grow an unbounded
/// String. `BufRead::fill_buf` exposes the stream's existing small buffer and
/// we only copy bytes after checking the configured limit. An overlong frame
/// returns an error and the caller closes the worker after sending one error
/// response, so no remainder needs to be retained or drained.
fn read_bounded_line<R: BufRead>(reader: &mut R, max_bytes: usize) -> io::Result<Option<String>> {
    let mut line = Vec::new();
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if line.is_empty() {
                return Ok(None);
            }
            return String::from_utf8(line)
                .map(Some)
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error));
        }
        if let Some(newline) = available.iter().position(|byte| *byte == b'\n') {
            if line.len().saturating_add(newline) > max_bytes {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("request exceeds {max_bytes} bytes"),
                ));
            }
            line.extend_from_slice(&available[..newline]);
            reader.consume(newline + 1);
            return String::from_utf8(line)
                .map(Some)
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error));
        }
        if line.len().saturating_add(available.len()) > max_bytes {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("request exceeds {max_bytes} bytes"),
            ));
        }
        line.extend_from_slice(available);
        let consumed = available.len();
        reader.consume(consumed);
    }
}

fn process(request: Request) -> Value {
    let id = request.id.clone();
    if request.op.as_deref() != Some("fit_image") {
        return with_id(json!({ "ok": false, "error": "op must be fit_image" }), id);
    }
    let Some(input_base64) = request.image_base64.as_deref() else {
        return with_id(
            json!({ "ok": false, "error": "imageBase64 is required" }),
            id,
        );
    };
    let options = match Options::try_from(&request) {
        Ok(options) => options,
        Err(error) => return with_id(json!({ "ok": false, "error": error }), id),
    };
    let bytes = match data_bytes(input_base64) {
        Ok(bytes) => bytes,
        Err(error) => return with_id(json!({ "ok": false, "error": error }), id),
    };
    match fit_image(&bytes, options) {
        FitOutcome::Unchanged => with_id(json!({ "ok": true, "unchanged": true }), id),
        FitOutcome::Fitted {
            bytes,
            width,
            height,
            from_width,
            from_height,
        } => with_id(
            json!({
                "ok": true,
                "imageBase64": BASE64.encode(bytes),
                "mime": "image/jpeg",
                "width": width,
                "height": height,
                "fromWidth": from_width,
                "fromHeight": from_height,
            }),
            id,
        ),
    }
}

fn main() {
    let stdin = io::stdin();
    let mut input = stdin.lock();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    loop {
        let line = match read_bounded_line(&mut input, MAX_REQUEST_BYTES) {
            Ok(Some(line)) if !line.trim().is_empty() => line,
            Ok(Some(_)) => continue,
            Ok(None) => break,
            Err(error) => {
                let _ = writeln!(
                    stdout,
                    "{}",
                    json!({ "id": null, "ok": false, "error": error.to_string() })
                );
                let _ = stdout.flush();
                break;
            }
        };
        let response = match serde_json::from_str::<Request>(&line) {
            Ok(request) => process(request),
            Err(error) => {
                json!({ "id": null, "ok": false, "error": format!("invalid JSON: {error}") })
            }
        };
        if serde_json::to_writer(&mut stdout, &response).is_err() {
            break;
        }
        if stdout.write_all(b"\n").is_err() || stdout.flush().is_err() {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, ImageBuffer, Rgba};

    fn noisy_png(width: u32, height: u32) -> Vec<u8> {
        let mut image = ImageBuffer::new(width, height);
        let mut seed = 12345u32;
        for pixel in image.pixels_mut() {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            let value = (seed >> 16) as u8;
            *pixel = Rgba([value, value.wrapping_add(31), value.wrapping_add(97), 255]);
        }
        let mut output = std::io::Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(image)
            .write_to(&mut output, ImageFormat::Png)
            .expect("PNG encode");
        output.into_inner()
    }

    fn jpeg(width: u32, height: u32, color: [u8; 4]) -> Vec<u8> {
        let image = ImageBuffer::from_pixel(width, height, Rgba(color));
        encode_jpeg(&image, 95).expect("JPEG encode")
    }

    fn options() -> Options {
        Options {
            keep_size: false,
            max_edge: MAX_EDGE,
            max_pixels: MAX_PIXELS,
            keep_bytes: KEEP_BYTES,
            min_saving: MIN_SAVING,
            max_decode_pixels: MAX_DECODE_PIXELS,
            jpeg_quality: JPEG_QUALITY,
        }
    }

    #[test]
    fn rejects_small_inputs_before_decoding() {
        let bytes = jpeg(8, 8, [10, 20, 30, 255]);
        assert!(matches!(
            fit_image(&bytes, options()),
            FitOutcome::Unchanged
        ));
    }

    #[test]
    fn scales_a_large_png_to_both_limits() {
        let bytes = noisy_png(1800, 1500);
        let result = fit_image(&bytes, options());
        let FitOutcome::Fitted {
            width,
            height,
            from_width,
            from_height,
            bytes,
        } = result
        else {
            panic!("expected fitted output")
        };
        assert_eq!((from_width, from_height), (1800, 1500));
        assert!(width.max(height) <= MAX_EDGE);
        assert!(u64::from(width) * u64::from(height) <= MAX_PIXELS);
        assert!(bytes.starts_with(&[0xff, 0xd8]));
    }

    #[test]
    fn keeps_a_small_jpeg_without_reencoding() {
        let bytes = jpeg(100, 100, [10, 20, 30, 255]);
        assert!(matches!(
            fit_image(&bytes, options()),
            FitOutcome::Unchanged
        ));
    }

    #[test]
    fn parses_invalid_input_as_unchanged() {
        assert!(matches!(
            fit_image(&vec![0x5a; 200_000], options()),
            FitOutcome::Unchanged
        ));
    }

    #[test]
    fn bounded_reader_rejects_an_overlong_frame() {
        let mut reader = io::BufReader::with_capacity(
            8,
            std::io::Cursor::new(vec![b'x'; MAX_REQUEST_BYTES + 1]),
        );
        let error = read_bounded_line(&mut reader, MAX_REQUEST_BYTES).expect_err("frame must be rejected");
        assert!(error.to_string().contains("request exceeds"));
    }

    #[test]
    fn bounded_reader_preserves_following_frames() {
        let mut reader = io::BufReader::with_capacity(3, std::io::Cursor::new(b"abc\ndef"));
        assert_eq!(read_bounded_line(&mut reader, 3).unwrap().as_deref(), Some("abc"));
        assert_eq!(read_bounded_line(&mut reader, 3).unwrap().as_deref(), Some("def"));
        assert_eq!(read_bounded_line(&mut reader, 3).unwrap(), None);
    }

    #[test]
    fn parses_request_protocol() {
        let response = process(Request {
            id: Some(Value::String("abc".into())),
            op: Some("fit_image".into()),
            image_base64: Some(BASE64.encode(noisy_png(1800, 1500))),
            keep_size: false,
            max_edge: None,
            max_pixels: None,
            keep_bytes: None,
            min_saving: None,
            max_decode_pixels: None,
            jpeg_quality: None,
        });
        assert_eq!(response["ok"], true);
        assert_eq!(response["id"], "abc");
    }
}
