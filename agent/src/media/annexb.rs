//! H.264 as str0m takes it: Annex B (start codes), with the parameter sets in
//! front of every keyframe. The pipeline settles on whatever form suits the
//! encoder and `rtph264pay`, which may be "avc" (length prefixes, parameter
//! sets in the caps).

const START: [u8; 4] = [0, 0, 0, 1];
const SPS: u8 = 7;
const PPS: u8 = 8;

/// How the pipeline's pictures are laid out.
pub enum Layout<'a> {
    AnnexB,
    /// Length prefixes; with `codec_data`, if the caps have it.
    Avc(Option<&'a [u8]>),
}

/// Remembers the last parameter sets.
#[derive(Default)]
pub struct Packer {
    params: Vec<Vec<u8>>,
}

impl Packer {
    pub fn pack(&mut self, data: &[u8], layout: Layout, key: bool) -> Vec<u8> {
        let mut out = Vec::with_capacity(data.len() + 128);
        match layout {
            Layout::AnnexB => {
                if key {
                    self.before_keyframe(annexb_units(data), &mut out);
                }
                out.extend_from_slice(data);
            }
            Layout::Avc(config) => {
                let len_size = config.and_then(|c| c.get(4)).map_or(4, |b| (b & 3) as usize + 1);
                if key {
                    if let Some(sets) = config.and_then(config_units) {
                        self.params = sets;
                    }
                    self.before_keyframe(avc_units(data, len_size), &mut out);
                }
                for unit in avc_units(data, len_size) {
                    out.extend_from_slice(&START);
                    out.extend_from_slice(unit);
                }
            }
        }
        out
    }

    /// Put the known parameter sets in `out`, unless the keyframe has its own
    /// (then remember those).
    fn before_keyframe<'a>(&mut self, units: impl Iterator<Item = &'a [u8]>, out: &mut Vec<u8>) {
        let own: Vec<Vec<u8>> = units
            .take_while(|u| !matches!(u[0] & 31, 1..=5)) // they come before the picture
            .filter(|u| matches!(u[0] & 31, SPS | PPS))
            .map(<[u8]>::to_vec)
            .collect();
        if own.is_empty() {
            for set in &self.params {
                out.extend_from_slice(&START);
                out.extend_from_slice(set);
            }
        } else {
            self.params = own;
        }
    }
}

/// The units of an Annex B picture (never empty ones).
fn annexb_units(data: &[u8]) -> impl Iterator<Item = &[u8]> {
    let next = move |from: usize| data[from..].windows(3).position(|w| w == [0, 0, 1]).map(|i| from + i);
    let mut at = next(0).map(|i| i + 3);
    std::iter::from_fn(move || {
        let start = at?;
        let end = next(start);
        at = end.map(|i| i + 3);
        let mut unit = &data[start..end.unwrap_or(data.len())];
        while let [rest @ .., 0] = unit {
            unit = rest; // the next start code's first zero
        }
        Some(unit)
    })
    .filter(|u| !u.is_empty())
}

fn avc_units(mut data: &[u8], len_size: usize) -> impl Iterator<Item = &[u8]> {
    std::iter::from_fn(move || {
        let (len, rest) = data.split_at_checked(len_size)?;
        let len = len.iter().fold(0usize, |n, b| n << 8 | *b as usize);
        let (unit, rest) = rest.split_at_checked(len)?;
        data = rest;
        Some(unit)
    })
    .filter(|u| !u.is_empty())
}

/// The parameter sets in an `avcC` record (`codec_data`).
fn config_units(c: &[u8]) -> Option<Vec<Vec<u8>>> {
    let mut sets = Vec::new();
    let mut at = 5;
    for mask in [0x1f, 0xff] {
        let count = c.get(at)? & mask;
        at += 1;
        for _ in 0..count {
            let len = u16::from_be_bytes([*c.get(at)?, *c.get(at + 1)?]) as usize;
            let set = c.get(at + 2..at + 2 + len)?;
            if !set.is_empty() {
                sets.push(set.to_vec());
            }
            at += 2 + len;
        }
    }
    Some(sets)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONFIG: [u8; 16] = [1, 0x42, 0xe0, 0x1f, 0xff, 0xe1, 0, 3, 0x67, 1, 2, 1, 0, 2, 0x68, 3];

    #[test]
    fn avc_becomes_annex_b() {
        let mut p = Packer::default();
        let key = p.pack(&[0, 0, 0, 2, 0x65, 9, 0, 0, 0, 1, 0x65], Layout::Avc(Some(&CONFIG)), true);
        assert_eq!(key, [0, 0, 0, 1, 0x67, 1, 2, 0, 0, 0, 1, 0x68, 3, 0, 0, 0, 1, 0x65, 9, 0, 0, 0, 1, 0x65]);
        let delta = p.pack(&[0, 0, 0, 2, 0x41, 9], Layout::Avc(Some(&CONFIG)), false);
        assert_eq!(delta, [0, 0, 0, 1, 0x41, 9]);
        // Cut short, or a bad record: no panic.
        assert!(p.pack(&[0, 0, 0, 9, 0x41], Layout::Avc(Some(&CONFIG[..9])), true).len() < 30);
        assert!(p.pack(&[0, 0], Layout::Avc(None), false).is_empty());
    }

    #[test]
    fn keyframes_carry_parameter_sets() {
        let mut p = Packer::default();
        let full = [0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x68, 2, 0, 0, 1, 0x65, 3];
        assert_eq!(p.pack(&full, Layout::AnnexB, true), full); // has them: as it is
        let bare = [0, 0, 1, 0x65, 4];
        assert_eq!(p.pack(&bare, Layout::AnnexB, true), [0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x68, 2, 0, 0, 1, 0x65, 4]);
        assert_eq!(p.pack(&[0, 0, 1, 0x41], Layout::AnnexB, false), [0, 0, 1, 0x41]);
    }
}
