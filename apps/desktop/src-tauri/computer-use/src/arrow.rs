//! The drawing of the agent's pointer, the same on each system.
use crate::picture::Pixels;

/// The edge of the square picture, in units of the page.
pub(crate) const SIDE: f64 = 32.0;
/// The tip of the arrow in it, from the left and from the top.
pub(crate) const TIP: f64 = 6.0;

const CORNERS: [(f64, f64); 4] = [(0.0, 0.0), (5.6, 17.4), (8.9, 8.9), (17.4, 5.6)];
const COLOR: [f64; 3] = [173.0, 52.0, 254.0];
const ROUND: f64 = 1.2;
const EDGE: f64 = 1.6;
const SHADOW: f64 = 3.0;

/// The distance to the outline of the arrow, negative inside.
fn distance(x: f64, y: f64) -> f64 {
    let mut nearest = f64::MAX;
    let mut inside = false;
    for (index, (ax, ay)) in CORNERS.into_iter().enumerate() {
        let (bx, by) = CORNERS[(index + 1) % CORNERS.len()];
        let (dx, dy) = (bx - ax, by - ay);
        let along = (((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
        nearest = nearest.min((x - ax - dx * along).hypot(y - ay - dy * along));
        if (ay > y) != (by > y) && x < ax + (y - ay) / dy * dx {
            inside = !inside;
        }
    }
    if inside { -nearest } else { nearest }
}

/// Draws the arrow in purple with a white edge and a soft shadow. Colors are
/// multiplied by their opacity, as each system expects.
pub(crate) fn arrow(scale: f64) -> Pixels {
    let side = (SIDE * scale).ceil() as usize;
    let mut data = Vec::with_capacity(side * side * 4);
    for row in 0..side {
        for column in 0..side {
            let at = |index: usize| (index as f64 + 0.5) / scale - TIP - ROUND - EDGE / 2.0;
            let (x, y) = (at(column), at(row));
            let covered = |edge: f64| ((edge - distance(x, y)) * scale + 0.5).clamp(0.0, 1.0);
            let (fill, white) = (covered(ROUND), covered(ROUND + EDGE));
            let fall = ((distance(x, y - 1.0) - ROUND - EDGE) / SHADOW).clamp(0.0, 1.0);
            let shadow = 0.35 * (1.0 - fall).powi(2) * (1.0 - white);
            for part in COLOR {
                data.push((part * fill + 255.0 * (white - fill)).round() as u8);
            }
            data.push(((white + shadow) * 255.0).round() as u8);
        }
    }
    Pixels { width: side, height: side, data }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn draws_a_purple_arrow_with_its_tip_at_the_position() {
        let picture = arrow(2.0);
        assert_eq!((picture.width, picture.height, picture.data.len()), (64, 64, 64 * 64 * 4));
        let pixel = |x: f64, y: f64| &picture.data[((y * 2.0) as usize * 64 + (x * 2.0) as usize) * 4..][..4];
        assert_eq!(pixel(TIP + 7.0, TIP + 7.0), [173, 52, 254, 255]);
        // The white edge starts at the tip, and nothing solid lies before it.
        assert!(pixel(TIP + 1.0, TIP + 1.0)[3] == 255 && pixel(TIP - 1.5, TIP - 1.5)[3] < 128);
        assert_eq!(pixel(0.0, 0.0)[3], 0);
        assert_eq!(pixel(31.0, 31.0)[3], 0);
        // A color never exceeds its opacity.
        assert!(picture.data.chunks_exact(4).all(|pixel| pixel[..3].iter().all(|part| *part <= pixel[3])));
    }
}
