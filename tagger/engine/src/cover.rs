use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageEncoder};
use napi_derive::napi;
use std::io::Cursor;

pub struct NormalizedCover {
    pub data: Vec<u8>,
    pub mime: String,
    pub width: u32,
    pub height: u32,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct ImageDimensions {
    pub width: u32,
    pub height: u32,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct CoverCompareResult {
    /// Combined perceptual similarity in 0.0..=1.0 (>0.90 = same artwork with high certainty)
    pub similarity: f64,
    pub same_image: bool,
    pub existing_width: u32,
    pub existing_height: u32,
    pub proposed_width: u32,
    pub proposed_height: u32,
    /// True if proposed cover has strictly fewer pixels than existing cover
    pub would_lower_res: bool,
    /// True if proposed cover has equal or fewer pixels than existing cover
    pub would_not_improve_res: bool,
}

fn has_real_transparency(img: &DynamicImage) -> bool {
    if !img.color().has_alpha() {
        return false;
    }
    let rgba = img.to_rgba8();
    rgba.pixels().any(|p| p.0[3] < 255)
}

fn encode_jpeg(img: &DynamicImage, quality: u8) -> Option<Vec<u8>> {
    let rgb = img.to_rgb8();
    let (w, h) = rgb.dimensions();
    let mut out = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut out, quality);
    enc.encode(&rgb, w, h, image::ExtendedColorType::Rgb8).ok()?;
    if out.is_empty() { None } else { Some(out) }
}

fn encode_png(img: &DynamicImage) -> Option<Vec<u8>> {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut out = Vec::new();
    let enc = PngEncoder::new(Cursor::new(&mut out));
    enc.write_image(&rgba, w, h, image::ExtendedColorType::Rgba8).ok()?;
    if out.is_empty() { None } else { Some(out) }
}

/// Encode cover at FULL ORIGINAL RESOLUTION for folder cover files (never downscales to 1200px!).
/// If the raw bytes already match the requested extension (e.g. JPEG -> .jpg/.jpeg or PNG -> .png),
/// returns the raw bytes losslessly with zero re-encoding.
pub fn encode_cover_high_res(raw: &[u8], ext_lower: &str) -> Option<Vec<u8>> {
    let is_jpeg = raw.len() >= 3 && raw[0] == 0xFF && raw[1] == 0xD8 && raw[2] == 0xFF;
    let is_png = raw.len() >= 8 && &raw[..8] == b"\x89PNG\r\n\x1a\n";
    if (ext_lower == "jpg" || ext_lower == "jpeg") && is_jpeg {
        return Some(raw.to_vec());
    }
    if ext_lower == "png" && is_png {
        return Some(raw.to_vec());
    }
    let img = image::load_from_memory(raw).ok()?;
    match ext_lower {
        "png" => encode_png(&img),
        _ => encode_jpeg(&img, 95),
    }
}

pub fn probe_dimensions(raw: &[u8]) -> Option<(u32, u32)> {
    let img = image::load_from_memory(raw).ok()?;
    Some(img.dimensions())
}

/// Fast, reliable perceptual image similarity (16x16 RGB L1 + Zero-mean Pearson correlation + 8x8 dHash).
/// Same artwork across different resolutions/JPEG compressions/sources scores ~0.93–0.99;
/// different covers score ~0.30–0.70.
pub fn compare_images(existing_raw: &[u8], proposed_raw: &[u8]) -> Option<CoverCompareResult> {
    let img_a = image::load_from_memory(existing_raw).ok()?;
    let img_b = image::load_from_memory(proposed_raw).ok()?;
    let (wa, ha) = img_a.dimensions();
    let (wb, hb) = img_b.dimensions();

    // 1. 16x16 RGB structural & color correlation
    let sa = img_a.resize_exact(16, 16, FilterType::Triangle).to_rgb8();
    let sb = img_b.resize_exact(16, 16, FilterType::Triangle).to_rgb8();
    let ba = sa.as_raw();
    let bb = sb.as_raw();
    let n = ba.len() as f64; // 768

    let mut l1_sum = 0.0f64;
    let mut sum_a = 0.0f64;
    let mut sum_b = 0.0f64;
    for (&x, &y) in ba.iter().zip(bb.iter()) {
        let xf = x as f64;
        let yf = y as f64;
        l1_sum += (xf - yf).abs();
        sum_a += xf;
        sum_b += yf;
    }
    let l1_sim = (1.0 - (l1_sum / (n * 255.0))).clamp(0.0, 1.0);

    let mean_a = sum_a / n;
    let mean_b = sum_b / n;
    let mut cov = 0.0f64;
    let mut var_a = 0.0f64;
    let mut var_b = 0.0f64;
    for (&x, &y) in ba.iter().zip(bb.iter()) {
        let da = (x as f64) - mean_a;
        let db = (y as f64) - mean_b;
        cov += da * db;
        var_a += da * da;
        var_b += db * db;
    }
    let denom = (var_a * var_b).sqrt();
    let pearson_sim = if denom > 1e-6 {
        ((cov / denom + 1.0) * 0.5).clamp(0.0, 1.0)
    } else {
        l1_sim
    };

    // 2. 8x8 grayscale dHash (9x8 horizontal differences -> 64 bits)
    let ga = img_a.resize_exact(9, 8, FilterType::Triangle).to_luma8();
    let gb = img_b.resize_exact(9, 8, FilterType::Triangle).to_luma8();
    let mut same_bits = 0u32;
    for y in 0..8 {
        for x in 0..8 {
            let bit_a = ga.get_pixel(x, y).0[0] > ga.get_pixel(x + 1, y).0[0];
            let bit_b = gb.get_pixel(x, y).0[0] > gb.get_pixel(x + 1, y).0[0];
            if bit_a == bit_b {
                same_bits += 1;
            }
        }
    }
    let dhash_sim = (same_bits as f64) / 64.0;

    let similarity = if denom > 1e-6 {
        (0.45 * pearson_sim + 0.35 * l1_sim + 0.20 * dhash_sim).clamp(0.0, 1.0)
    } else {
        (0.65 * l1_sim + 0.35 * dhash_sim).clamp(0.0, 1.0)
    };

    let area_a = (wa as u64) * (ha as u64);
    let area_b = (wb as u64) * (hb as u64);

    Some(CoverCompareResult {
        similarity,
        same_image: similarity >= 0.90,
        existing_width: wa,
        existing_height: ha,
        proposed_width: wb,
        proposed_height: hb,
        would_lower_res: area_b < area_a,
        would_not_improve_res: area_b <= area_a,
    })
}

pub fn normalize_cover(
    raw: &[u8],
    max_dim: u32,
    min_dim: u32,
    max_bytes: usize,
    allow_small: bool,
) -> Option<NormalizedCover> {
    if raw.is_empty() {
        return None;
    }
    let mut img = image::load_from_memory(raw).ok()?;
    let (w, h) = img.dimensions();
    if w < 50 || h < 50 {
        return None;
    }
    if !allow_small && (w < min_dim || h < min_dim) {
        return None;
    }
    if w > max_dim || h > max_dim {
        img = img.resize(max_dim, max_dim, FilterType::Lanczos3);
    }

    let use_png = has_real_transparency(&img);
    let mut data = if use_png {
        encode_png(&img)?
    } else {
        encode_jpeg(&img, 92)?
    };

    if data.len() > max_bytes && !use_png {
        for q in [84u8, 76, 68] {
            if let Some(cand) = encode_jpeg(&img, q) {
                if cand.len() <= max_bytes {
                    data = cand;
                    break;
                }
            }
        }
    }

    while data.len() > max_bytes && img.width().max(img.height()) > 400 {
        let nw = ((img.width() as f32) * 0.8).max(400.0) as u32;
        let nh = ((img.height() as f32) * 0.8).max(400.0) as u32;
        img = img.resize(nw, nh, FilterType::Lanczos3);
        data = if use_png {
            encode_png(&img)?
        } else {
            encode_jpeg(&img, 80)?
        };
    }

    let (fw, fh) = img.dimensions();
    Some(NormalizedCover {
        data,
        mime: if use_png { "image/png" } else { "image/jpeg" }.to_string(),
        width: fw,
        height: fh,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    fn make_pattern(w: u32, h: u32, invert: bool) -> Vec<u8> {
        let mut img = RgbImage::new(w, h);
        for y in 0..h {
            for x in 0..w {
                let mut r = ((x * 255) / w.max(1)) as u8;
                let mut g = ((y * 255) / h.max(1)) as u8;
                let mut b = (((x + y) * 127) / (w + h).max(1)) as u8;
                if invert {
                    r = 255 - r;
                    g = 255 - g;
                    b = 255 - b;
                }
                img.put_pixel(x, y, Rgb([r, g, b]));
            }
        }
        encode_jpeg(&DynamicImage::ImageRgb8(img), 92).unwrap()
    }

    #[test]
    fn test_cover_similarity_same_and_different() {
        let hi = make_pattern(600, 600, false);
        let lo = make_pattern(300, 300, false);
        let diff = make_pattern(600, 600, true);

        let cmp_same = compare_images(&hi, &lo).unwrap();
        assert!(cmp_same.same_image, "expected same image, got {:.3}", cmp_same.similarity);
        assert!(cmp_same.would_lower_res);

        let cmp_diff = compare_images(&hi, &diff).unwrap();
        assert!(!cmp_diff.same_image, "expected different image, got {:.3}", cmp_diff.similarity);
    }
}
