//! The monospaced fonts installed, for Settings to offer as the terminal's font, as the
//! page can't list the system's fonts.

/// The families of the installed monospaced fonts, by name, A to Z. Read on a thread of
/// its own, as it opens every font file, which would hold up the commands sharing the
/// runtime's.
#[tauri::command]
pub async fn monospace_fonts() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(read_monospace_fonts).await.unwrap_or_default()
}

fn read_monospace_fonts() -> Vec<String> {
    let mut fonts = fontdb::Database::new();
    fonts.load_system_fonts();
    // A face's first family name is its English one, which CSS knows it by.
    let faces = fonts.faces().filter_map(|face| {
        let name = face.families.first()?.0.as_str();
        let monospaced = face.monospaced || fonts.with_face_data(face.id, measured_monospaced).unwrap_or(false);
        Some((monospaced, name))
    });
    monospace_families(faces)
}

/// Letters whose widths differ in a proportional font, from narrow to wide.
const MEASURED: [char; 5] = ['i', 'l', '0', 'M', 'W'];

/// Whether a face draws narrow letters as wide as wide ones. Some monospaced fonts,
/// Monaco and Courier among them, don't say they are in the flag fontdb reads. Each
/// letter must have a glyph of its own, as symbol and fallback fonts draw letters they
/// lack as one box or dot, all the same width.
fn measured_monospaced(data: &[u8], index: u32) -> bool {
    let Ok(face) = ttf_parser::Face::parse(data, index) else { return false };
    let Some(glyphs) = MEASURED.iter().map(|&c| face.glyph_index(c)).collect::<Option<Vec<_>>>() else {
        return false;
    };
    let mut distinct = glyphs.clone();
    distinct.sort();
    distinct.dedup();
    if distinct.len() < glyphs.len() || glyphs.contains(&ttf_parser::GlyphId(0)) {
        return false;
    }
    let widths: Option<Vec<u16>> = glyphs.iter().map(|&glyph| face.glyph_hor_advance(glyph)).collect();
    matches!(widths, Some(widths) if widths[0] > 0 && widths.iter().all(|&w| w == widths[0]))
}

/// The families of the monospaced faces given, each once, A to Z whatever their case.
/// Those whose names start with a dot are the system's own, hidden from apps on macOS,
/// which a page can't choose by name.
fn monospace_families<'a>(faces: impl Iterator<Item = (bool, &'a str)>) -> Vec<String> {
    let mut families: Vec<String> = faces
        .filter(|(monospaced, name)| *monospaced && !name.is_empty() && !name.starts_with('.'))
        .map(|(_, name)| name.to_string())
        .collect();
    families.sort_by_key(|name| name.to_lowercase());
    families.dedup();
    families
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn monospaced_families_each_once_a_to_z_without_hidden_ones() {
        let faces = [
            (true, "Menlo"),
            (false, "Helvetica"),
            (true, "fira Code"),
            (true, "Menlo"),
            (true, ".SF NS Mono"),
            (true, "JetBrains Mono"),
            (true, ""),
        ];
        assert_eq!(monospace_families(faces.into_iter()), ["fira Code", "JetBrains Mono", "Menlo"]);
    }

    #[test]
    fn a_face_that_cant_be_read_isnt_monospaced() {
        assert!(!measured_monospaced(b"not a font", 0));
    }

    #[test]
    fn finds_the_installed_monospaced_fonts() {
        let fonts = tauri::async_runtime::block_on(monospace_fonts());
        // Every system Recastle runs on has one: Menlo or Courier on a Mac, DejaVu Sans
        // Mono or the like on Linux.
        assert!(!fonts.is_empty());
        #[cfg(target_os = "macos")]
        {
            assert!(fonts.iter().any(|font| font == "Monaco"), "Monaco's measured monospaced: {fonts:?}");
            assert!(!fonts.iter().any(|font| font.contains("Braille")), "no symbol fonts: {fonts:?}");
        }
    }
}
