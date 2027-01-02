//! Prepares a capture for the model.
use crate::{Fault, Result};

/// RGBA rows without padding.
pub(crate) struct Pixels {
    pub width: usize,
    pub height: usize,
    pub data: Vec<u8>,
}

/// A rectangle in pixels of a capture; it may reach outside.
#[derive(Clone, Copy)]
pub(crate) struct Area {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

const QUALITY: u8 = 80;

impl Pixels {
    pub fn fill(&mut self, area: Area, color: [u8; 3]) {
        let clamp = |value: i32, limit: usize| value.clamp(0, limit as i32) as usize;
        let (left, right) = (clamp(area.left, self.width), clamp(area.right, self.width));
        for y in clamp(area.top, self.height)..clamp(area.bottom, self.height) {
            for x in left..right {
                let at = (y * self.width + x) * 4;
                self.data[at..at + 3].copy_from_slice(&color);
                self.data[at + 3] = 255;
            }
        }
    }

    /// Marks where the pointer acted, so that a near miss can be corrected.
    pub fn crosshair(&mut self, x: i32, y: i32) {
        const ARM: i32 = 12;
        const GAP: i32 = 4;
        let arms = [
            Area { left: x - ARM, top: y, right: x - GAP, bottom: y + 2 },
            Area { left: x + GAP + 2, top: y, right: x + ARM + 2, bottom: y + 2 },
            Area { left: x, top: y - ARM, right: x + 2, bottom: y - GAP },
            Area { left: x, top: y + GAP + 2, right: x + 2, bottom: y + ARM + 2 },
        ];
        for arm in arms {
            let edge = Area { left: arm.left - 1, top: arm.top - 1, right: arm.right + 1, bottom: arm.bottom + 1 };
            self.fill(edge, [255, 255, 255]);
        }
        for arm in arms {
            self.fill(arm, [230, 0, 0]);
        }
    }

    /// The average brightness of squares of eight pixels, in rows.
    pub fn tiles(&self) -> Vec<u8> {
        const SIDE: usize = 8;
        let across = self.width.div_ceil(SIDE);
        let mut tiles = Vec::with_capacity(across * self.height.div_ceil(SIDE));
        for rows in self.data.chunks(self.width * 4 * SIDE) {
            let mut sums = vec![(0u32, 0u32); across];
            for row in rows.chunks_exact(self.width * 4) {
                for (x, pixel) in row.chunks_exact(4).enumerate() {
                    let (sum, count) = &mut sums[x / SIDE];
                    *sum += u32::from(pixel[0]) + u32::from(pixel[1]) + u32::from(pixel[2]);
                    *count += 3;
                }
            }
            tiles.extend(sums.iter().map(|(sum, count)| (sum / count) as u8));
        }
        tiles
    }

    /// Averages the source pixels that fall in each pixel of a smaller picture.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn shrink(self, width: usize, height: usize) -> Self {
        if self.width <= width && self.height <= height {
            return self;
        }
        let mut data = Vec::with_capacity(width * height * 4);
        for y in 0..height {
            let top = y * self.height / height;
            let bottom = ((y + 1) * self.height / height).max(top + 1);
            for x in 0..width {
                let left = x * self.width / width;
                let right = ((x + 1) * self.width / width).max(left + 1);
                let mut sum = [0u32; 3];
                for row in top..bottom {
                    let start = (row * self.width + left) * 4;
                    for pixel in self.data[start..start + (right - left) * 4].chunks_exact(4) {
                        for (total, value) in sum.iter_mut().zip(pixel) {
                            *total += u32::from(*value);
                        }
                    }
                }
                let count = ((bottom - top) * (right - left)) as u32;
                data.extend(sum.map(|total| (total / count) as u8));
                data.push(255);
            }
        }
        Self { width, height, data }
    }

    pub fn jpeg(&self) -> Result<Vec<u8>> {
        let mut out = Vec::new();
        let size = |value: usize| u16::try_from(value).map_err(|_| Fault("capture_failed"));
        jpeg_encoder::Encoder::new(&mut out, QUALITY)
            .encode(&self.data, size(self.width)?, size(self.height)?, jpeg_encoder::ColorType::Rgba)
            .map_err(|_| Fault("capture_failed"))?;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gray(width: usize, height: usize) -> Pixels {
        Pixels { width, height, data: vec![100; width * height * 4] }
    }

    fn at(picture: &Pixels, x: usize, y: usize) -> [u8; 3] {
        let start = (y * picture.width + x) * 4;
        picture.data[start..start + 3].try_into().unwrap()
    }

    #[test]
    fn averages_squares_of_a_picture() {
        let mut pixels = Pixels { width: 10, height: 9, data: vec![0; 10 * 9 * 4] };
        pixels.fill(Area { left: 0, top: 0, right: 4, bottom: 8 }, [200; 3]);
        assert_eq!(pixels.tiles(), [100, 0, 0, 0]);
    }

    #[test]
    fn marks_a_position_without_hiding_it_and_survives_the_edges() {
        let mut picture = gray(60, 60);
        picture.crosshair(30, 30);
        assert_eq!(at(&picture, 30, 30), [100; 3]);
        assert_eq!(at(&picture, 22, 30), [230, 0, 0]);
        assert_eq!(at(&picture, 30, 40), [230, 0, 0]);
        picture.crosshair(0, 0);
        picture.crosshair(59, 59);
    }

    #[test]
    fn averages_pixels_when_it_gets_smaller() {
        let mut picture = gray(4, 4);
        picture.fill(Area { left: 0, top: 0, right: 2, bottom: 2 }, [10, 20, 30]);
        picture.fill(Area { left: 0, top: 0, right: 1, bottom: 2 }, [30, 40, 50]);
        let small = picture.shrink(2, 2);
        assert_eq!((small.width, small.height), (2, 2));
        assert_eq!(at(&small, 0, 0), [20, 30, 40]);
        assert_eq!(at(&small, 1, 1), [100; 3]);
    }

    #[test]
    fn encodes_a_jpeg() {
        assert!(gray(16, 9).jpeg().unwrap().starts_with(&[0xFF, 0xD8, 0xFF]));
    }
}
