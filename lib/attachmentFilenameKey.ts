// Only the accent block of Latin, Greek and Cyrillic. Marks elsewhere tell
// letters apart (kana voicing, Indic vowel signs), and NFKD alone already
// makes their composed and decomposed spellings equal.
const COMBINING_DIACRITICS = /[\u0300-\u036f]/g;

// SQLite's lower() and LIKE fold ASCII only and never normalise Unicode, so
// stored filenames and search terms are both reduced to this form in JS.
// Diacritics are dropped to match how message_fts (unicode61) treats body text.
export function normalizeAttachmentFilenameKey(value?: string | null) {
  return (value ?? "").normalize("NFKD").replace(COMBINING_DIACRITICS, "").toLowerCase();
}
