//! The pointer's shape, for the browser to draw (the video leaves it out, so
//! the pointer moves without the stream's delay): `[NSCursor
//! currentSystemCursor]`, whichever app set it, polled and rendered to RGBA
//! at the screen's pixel scale.

use std::ffi::c_void;
use std::time::Duration;

use super::ffi::{self, CGPoint, CGRect, CGSize};
use super::CursorImage;

type Id = *mut c_void;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGImageGetWidth(image: *const c_void) -> usize;
    fn CGImageGetHeight(image: *const c_void) -> usize;
    fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
    fn CGColorSpaceRelease(space: *mut c_void);
    fn CGBitmapContextCreate(data: *mut c_void, width: usize, height: usize, bits: usize, row: usize, space: *mut c_void, info: u32) -> *mut c_void;
    fn CGContextDrawImage(ctx: *mut c_void, rect: CGRect, image: *const c_void);
    fn CGContextRelease(ctx: *mut c_void);
}

/// kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big: RGBA in memory.
const RGBA_PREMULTIPLIED: u32 = 1 | (4 << 12);
/// How often the shape is checked.
const POLL: Duration = Duration::from_millis(100);
/// Larger cursors (accessibility sizes) are skipped rather than sent.
const MAX_SIDE: usize = 256;

/// Call `on_change` with every new pointer shape. Runs forever.
pub fn watch(on_change: &mut dyn FnMut(CursorImage)) {
    let mut last: Option<(u64, (u32, u32))> = None;
    let mut serial = 0;
    loop {
        if let Some(mut img) = current() {
            let key = (fingerprint(&img.rgba), (img.hot_x, img.hot_y));
            if last != Some(key) {
                last = Some(key);
                serial += 1;
                img.serial = serial;
                on_change(img);
            }
        }
        std::thread::sleep(POLL);
    }
}

fn fingerprint(rgba: &[u8]) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    rgba.hash(&mut h);
    h.finish()
}

/// The current system cursor as straight-alpha RGBA, or None if there's none
/// to read (no window server session, an unusual image).
fn current() -> Option<CursorImage> {
    // SAFETY: objc_msgSend is called through the exact signature of each
    // method used (documented AppKit API), inside an autorelease pool; the CG
    // objects created here are released before returning.
    unsafe {
        let pool = ffi::objc_autoreleasePoolPush();
        let r = read();
        ffi::objc_autoreleasePoolPop(pool);
        r
    }
}

unsafe fn read() -> Option<CursorImage> {
    let send_id: unsafe extern "C" fn(Id, Id) -> Id = std::mem::transmute(ffi::objc_msgSend as *const ());
    let send_point: unsafe extern "C" fn(Id, Id) -> CGPoint = std::mem::transmute(ffi::objc_msgSend as *const ());
    let send_size: unsafe extern "C" fn(Id, Id) -> CGSize = std::mem::transmute(ffi::objc_msgSend as *const ());
    let send_cg: unsafe extern "C" fn(Id, Id, *const CGRect, Id, Id) -> *const c_void = std::mem::transmute(ffi::objc_msgSend as *const ());
    let sel = |s: &std::ffi::CStr| ffi::sel_registerName(s.as_ptr());

    let class = ffi::objc_getClass(c"NSCursor".as_ptr());
    if class.is_null() {
        return None;
    }
    let cursor = send_id(class, sel(c"currentSystemCursor"));
    if cursor.is_null() {
        return None;
    }
    let image = send_id(cursor, sel(c"image"));
    if image.is_null() {
        return None;
    }
    let hot = send_point(cursor, sel(c"hotSpot"));
    let size = send_size(image, sel(c"size"));
    if size.width <= 0.0 || size.height <= 0.0 {
        return None;
    }
    // The representation for the screen's scale (2 on Retina): ask for the
    // image at the main display's pixels-per-point.
    let (bounds, (pixels, _)) = super::main_display();
    let scale = if bounds.size.width > 0.0 { (pixels as f64 / bounds.size.width).max(1.0) } else { 1.0 };
    let rect = CGRect { origin: CGPoint::default(), size: CGSize { width: size.width * scale, height: size.height * scale } };
    let cg = send_cg(image, sel(c"CGImageForProposedRect:context:hints:"), &rect, std::ptr::null_mut(), std::ptr::null_mut());
    if cg.is_null() {
        return None;
    }
    let (w, h) = (CGImageGetWidth(cg), CGImageGetHeight(cg));
    if w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE {
        return None;
    }
    let mut rgba = vec![0u8; w * h * 4];
    let space = CGColorSpaceCreateDeviceRGB();
    let ctx = CGBitmapContextCreate(rgba.as_mut_ptr().cast(), w, h, 8, w * 4, space, RGBA_PREMULTIPLIED);
    CGColorSpaceRelease(space);
    if ctx.is_null() {
        return None;
    }
    CGContextDrawImage(ctx, CGRect { origin: CGPoint::default(), size: CGSize { width: w as f64, height: h as f64 } }, cg);
    CGContextRelease(ctx);
    // Premultiplied to straight alpha.
    for px in rgba.chunks_exact_mut(4) {
        let a = px[3] as u32;
        if a != 0 && a != 255 {
            for c in &mut px[..3] {
                *c = ((*c as u32 * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
    let (kx, ky) = (w as f64 / size.width, h as f64 / size.height);
    Some(CursorImage {
        serial: 0,
        width: w as u32,
        height: h as u32,
        hot_x: ((hot.x * kx) as u32).min(w as u32 - 1),
        hot_y: ((hot.y * ky) as u32).min(h as u32 - 1),
        rgba,
    })
}
