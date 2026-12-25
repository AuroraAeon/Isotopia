//! Rasterize a (2,3) torus knot directly at build time. Subpixel depth samples
//! give the three overcrossings distinct edges even in the 16 px icon.
use ico::{IconDir, IconDirEntry, IconImage, ResourceType};
use std::{f64::consts::TAU, fs::File, io, path::Path};

fn trefoil(size: u32) -> IconImage {
    let ss = 4usize;
    let n = size as usize * ss;
    let half = n as f64 / 2.;
    let radius = 0.108 * half;
    let mut z_buffer = vec![f64::NEG_INFINITY; n * n];
    let mut rgba = vec![[0u8; 4]; n * n];
    for (k, pixel) in rgba.iter_mut().enumerate() {
        let dx = (((k % n) as f64 + 0.5 - half).abs() / half - 0.63).max(0.);
        let dy = (((k / n) as f64 + 0.5 - half).abs() / half - 0.63).max(0.);
        if dx * dx + dy * dy < 0.335 * 0.335 {
            *pixel = [10, 56, 63, 255];
        }
    }
    for k in 0..n * 5 {
        let t = TAU * k as f64 / (n * 5) as f64;
        let r = half * (0.535 + 0.222 * (3. * t).cos());
        let cx = half + r * (2. * t).sin();
        let cy = half - r * (2. * t).cos();
        let z = (3. * t).sin();
        for y in (cy - 1.38 * radius) as usize..=(cy + 1.38 * radius) as usize {
            for x in (cx - 1.38 * radius) as usize..=(cx + 1.38 * radius) as usize {
                let d2 = ((x as f64 + 0.5 - cx).powi(2) + (y as f64 + 0.5 - cy).powi(2))
                    / (radius * radius);
                let index = y * n + x;
                if d2 > 1.38 * 1.38 {
                    continue;
                }
                let depth = z - 0.35 * d2;
                if depth > z_buffer[index] {
                    z_buffer[index] = depth;
                    let tint = ((z + 1.) * 0.5).clamp(0., 1.);
                    rgba[index] = if d2 > 1. {
                        [10, 56, 63, 255]
                    } else {
                        [
                            (36. + 152. * tint) as u8,
                            (166. + 84. * tint) as u8,
                            (166. + 59. * tint) as u8,
                            255,
                        ]
                    };
                }
            }
        }
    }
    let mut result = Vec::with_capacity((size * size * 4) as usize);
    for y in (0..n).step_by(ss) {
        for x in (0..n).step_by(ss) {
            let mut sum = [0usize; 4];
            for row in y..y + ss {
                for sample in &rgba[row * n + x..row * n + x + ss] {
                    for c in 0..4 {
                        sum[c] += sample[c] as usize;
                    }
                }
            }
            let count = (sum[3] / 255).max(1);
            for s in &sum[..3] {
                result.push((s / count) as u8);
            }
            result.push((sum[3] / (ss * ss)) as u8);
        }
    }
    IconImage::from_rgba_data(size, size, result)
}

pub fn write(path: &Path) -> io::Result<()> {
    let mut icons = IconDir::new(ResourceType::Icon);
    for size in [16, 24, 32, 48, 64, 128, 256] {
        icons.add_entry(IconDirEntry::encode(&trefoil(size))?);
    }
    icons.write(File::create(path)?)
}
