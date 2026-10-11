//! OCR module using Windows.Media.Ocr and Win32 screen capture.

use std::fmt;

#[derive(Debug, PartialEq, Eq)]
pub enum OcrError {
    Empty,
    Unavailable(String),
    Capture(String),
}

impl fmt::Display for OcrError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => write!(f, "ocr_empty: no text detected in region"),
            Self::Unavailable(msg) => write!(f, "ocr_unavailable: {msg}"),
            Self::Capture(msg) => write!(f, "capture: {msg}"),
        }
    }
}

impl std::error::Error for OcrError {}

#[cfg(windows)]
pub fn capture_screen_region(x: i32, y: i32, w: u32, h: u32) -> Result<Vec<u8>, OcrError> {
    if w == 0 || h == 0 {
        return Err(OcrError::Empty);
    }

    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
        SRCCOPY,
    };

    unsafe {
        let hdc_screen = GetDC(std::ptr::null_mut());
        if hdc_screen.is_null() {
            return Err(OcrError::Capture("GetDC failed".to_string()));
        }

        let hdc_mem = CreateCompatibleDC(hdc_screen);
        if hdc_mem.is_null() {
            ReleaseDC(std::ptr::null_mut(), hdc_screen);
            return Err(OcrError::Capture("CreateCompatibleDC failed".to_string()));
        }

        let hbm = CreateCompatibleBitmap(hdc_screen, w as i32, h as i32);
        if hbm.is_null() {
            DeleteDC(hdc_mem);
            ReleaseDC(std::ptr::null_mut(), hdc_screen);
            return Err(OcrError::Capture("CreateCompatibleBitmap failed".to_string()));
        }

        let old_obj = SelectObject(hdc_mem, hbm);
        let blt_res = BitBlt(
            hdc_mem,
            0,
            0,
            w as i32,
            h as i32,
            hdc_screen,
            x,
            y,
            SRCCOPY,
        );

        if blt_res == 0 {
            SelectObject(hdc_mem, old_obj);
            DeleteObject(hbm);
            DeleteDC(hdc_mem);
            ReleaseDC(std::ptr::null_mut(), hdc_screen);
            return Err(OcrError::Capture("BitBlt failed".to_string()));
        }

        let pixel_bytes_len = (w as usize) * (h as usize) * 4;
        let mut pixels: Vec<u8> = vec![0u8; pixel_bytes_len];

        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = w as i32;
        bmi.bmiHeader.biHeight = -(h as i32); // Top-down
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB;
        bmi.bmiHeader.biSizeImage = pixel_bytes_len as u32;

        let dib_res = GetDIBits(
            hdc_mem,
            hbm,
            0,
            h,
            pixels.as_mut_ptr() as *mut _,
            &mut bmi,
            DIB_RGB_COLORS,
        );

        SelectObject(hdc_mem, old_obj);
        DeleteObject(hbm);
        DeleteDC(hdc_mem);
        ReleaseDC(std::ptr::null_mut(), hdc_screen);

        if dib_res == 0 {
            return Err(OcrError::Capture("GetDIBits failed".to_string()));
        }

        // Construct BMP container bytes
        let file_header_size = 14usize;
        let info_header_size = 40usize;
        let total_size = file_header_size + info_header_size + pixel_bytes_len;
        let mut bmp = Vec::with_capacity(total_size);

        // BITMAPFILEHEADER
        bmp.extend_from_slice(b"BM");
        bmp.extend_from_slice(&(total_size as u32).to_le_bytes());
        bmp.extend_from_slice(&0u16.to_le_bytes()); // Reserved1
        bmp.extend_from_slice(&0u16.to_le_bytes()); // Reserved2
        bmp.extend_from_slice(&((file_header_size + info_header_size) as u32).to_le_bytes()); // OffBits

        // BITMAPINFOHEADER
        bmp.extend_from_slice(&(info_header_size as u32).to_le_bytes());
        bmp.extend_from_slice(&(w as i32).to_le_bytes());
        bmp.extend_from_slice(&(-(h as i32)).to_le_bytes());
        bmp.extend_from_slice(&1u16.to_le_bytes()); // Planes
        bmp.extend_from_slice(&32u16.to_le_bytes()); // BitCount
        bmp.extend_from_slice(&BI_RGB.to_le_bytes()); // Compression
        bmp.extend_from_slice(&(pixel_bytes_len as u32).to_le_bytes()); // SizeImage
        bmp.extend_from_slice(&0i32.to_le_bytes()); // XPelsPerMeter
        bmp.extend_from_slice(&0i32.to_le_bytes()); // YPelsPerMeter
        bmp.extend_from_slice(&0u32.to_le_bytes()); // ClrUsed
        bmp.extend_from_slice(&0u32.to_le_bytes()); // ClrImportant

        // Pixels
        bmp.extend_from_slice(&pixels);

        Ok(bmp)
    }
}

#[cfg(not(windows))]
pub fn capture_screen_region(_x: i32, _y: i32, _w: u32, _h: u32) -> Result<Vec<u8>, OcrError> {
    Err(OcrError::Unavailable("Screen capture is only supported on Windows".to_string()))
}

#[cfg(windows)]
pub async fn ocr_region(png: &[u8]) -> Result<String, OcrError> {
    if png.is_empty() {
        return Err(OcrError::Empty);
    }

    use windows::Graphics::Imaging::BitmapDecoder;
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};

    let engine = match OcrEngine::TryCreateFromUserProfileLanguages() {
        Ok(eng) => eng,
        Err(e) => return Err(OcrError::Unavailable(format!("Failed to create OCR engine: {e}"))),
    };

    let stream = match InMemoryRandomAccessStream::new() {
        Ok(s) => s,
        Err(e) => return Err(OcrError::Unavailable(format!("Failed to create stream: {e}"))),
    };

    let writer = match DataWriter::CreateDataWriter(&stream) {
        Ok(w) => w,
        Err(e) => return Err(OcrError::Unavailable(format!("Failed to create data writer: {e}"))),
    };

    if let Err(e) = writer.WriteBytes(png) {
        return Err(OcrError::Unavailable(format!("Failed to write bytes: {e}")));
    }

    if let Ok(op) = writer.StoreAsync() {
        let _ = op.await;
    }
    let _ = writer.DetachStream();
    let _ = stream.Seek(0);

    let decoder = match BitmapDecoder::CreateAsync(&stream) {
        Ok(op) => match op.await {
            Ok(d) => d,
            Err(_) => return Err(OcrError::Empty),
        },
        Err(_) => return Err(OcrError::Empty),
    };

    let software_bitmap = match decoder.GetSoftwareBitmapAsync() {
        Ok(op) => match op.await {
            Ok(bm) => bm,
            Err(_) => return Err(OcrError::Empty),
        },
        Err(_) => return Err(OcrError::Empty),
    };

    let result = match engine.RecognizeAsync(&software_bitmap) {
        Ok(op) => match op.await {
            Ok(res) => res,
            Err(_) => return Err(OcrError::Empty),
        },
        Err(_) => return Err(OcrError::Empty),
    };

    let text = match result.Text() {
        Ok(t) => t.to_string(),
        Err(e) => return Err(OcrError::Unavailable(format!("Failed to read OCR text: {e}"))),
    };

    let trimmed = text.trim();
    if trimmed.is_empty() {
        Err(OcrError::Empty)
    } else {
        Ok(trimmed.to_string())
    }
}

#[cfg(not(windows))]
pub async fn ocr_region(_png: &[u8]) -> Result<String, OcrError> {
    Err(OcrError::Unavailable("Windows OCR is only available on Windows".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_ocr_empty_bytes() {
        let res = ocr_region(&[]).await;
        assert_eq!(res, Err(OcrError::Empty));
    }

    #[tokio::test]
    async fn test_ocr_empty_blank_png() {
        // Minimal valid 1x1 transparent PNG
        let transparent_1x1_png: [u8; 67] = [
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG magic
            0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, // IHDR chunk
            0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, // 1x1
            0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, // 8-bit RGBA
            0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, // IDAT chunk
            0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
            0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
            0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, // IEND chunk
            0x42, 0x60, 0x82,
        ];
        let res = ocr_region(&transparent_1x1_png).await;
        match res {
            Err(OcrError::Empty) => {}
            Err(OcrError::Unavailable(msg)) => {
                // If run in headless CI without Windows OCR language packs
                println!("Windows OCR unavailable in environment: {msg}");
            }
            Ok(t) => panic!("expected Err(OcrError::Empty), got Ok({t:?})"),
            Err(e) => panic!("expected Err(OcrError::Empty), got unexpected error: {e}"),
        }
    }

    #[test]
    fn test_ocr_error_display_format() {
        assert_eq!(
            OcrError::Empty.to_string(),
            "ocr_empty: no text detected in region"
        );
        assert_eq!(
            OcrError::Unavailable("engine failed".to_string()).to_string(),
            "ocr_unavailable: engine failed"
        );
        assert_eq!(
            OcrError::Capture("gdi error".to_string()).to_string(),
            "capture: gdi error"
        );
    }
}
