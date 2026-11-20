//! Screen sizes the browser may ask for. The platform backend applies them
//! (`platform::Desktop::resize`).

pub const MIN: (u32, u32) = (640, 480);
pub const MAX: (u32, u32) = (3840, 2160);

/// Clamp and round to a multiple of 8 (encoders and mode lines both prefer it).
pub fn normalize(w: u32, h: u32) -> (u32, u32) {
    let r = |v: u32, lo: u32, hi: u32| (v.clamp(lo, hi) / 8) * 8;
    (r(w, MIN.0, MAX.0), r(h, MIN.1, MAX.1))
}

#[cfg(test)]
mod tests {
    use super::normalize;

    #[test]
    fn normalizes() {
        assert_eq!(normalize(1366, 705), (1360, 704));
        assert_eq!(normalize(10, 10), (640, 480));
        assert_eq!(normalize(9999, 9999), (3840, 2160));
    }
}
