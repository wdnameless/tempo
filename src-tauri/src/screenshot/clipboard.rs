use std::borrow::Cow;
use arboard::{Clipboard, ImageData};

/// Copies PNG-encoded image bytes to the OS clipboard.
pub fn copy_png_to_clipboard(png_bytes: &[u8]) -> Result<(), String> {
    if png_bytes.is_empty() {
        return Err("Cannot copy empty image data to clipboard".to_string());
    }

    let dynamic_img = image::load_from_memory_with_format(png_bytes, image::ImageFormat::Png)
        .or_else(|_| image::load_from_memory(png_bytes))
        .map_err(|e| format!("Failed to decode PNG for clipboard: {e}"))?;

    let rgba = dynamic_img.to_rgba8();
    let width = rgba.width() as usize;
    let height = rgba.height() as usize;
    let bytes = rgba.into_raw();

    let mut clipboard =
        Clipboard::new().map_err(|e| format!("Failed to open OS clipboard: {e}"))?;

    clipboard
        .set_image(ImageData {
            width,
            height,
            bytes: Cow::Owned(bytes),
        })
        .map_err(|e| format!("Failed to set clipboard image: {e}"))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_empty_bytes_rejected() {
        let res = copy_png_to_clipboard(&[]);
        assert!(res.is_err());
        assert!(res.unwrap_err().contains("empty image"));
    }

    #[test]
    fn test_invalid_png_rejected() {
        let invalid = b"not a png image header";
        let res = copy_png_to_clipboard(invalid);
        assert!(res.is_err());
        assert!(res.unwrap_err().contains("Failed to decode PNG"));
    }
}
