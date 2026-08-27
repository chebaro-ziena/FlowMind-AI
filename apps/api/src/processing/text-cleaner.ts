/**
 * Deterministic normalization of raw extracted text: consistent line
 * endings, collapsed excess whitespace/blank lines, trimmed edges. Never
 * rewrites or summarizes content.
 */
export function cleanText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n') // normalize CRLF/CR to LF
    .replace(/[ \t]+/g, ' ') // collapse runs of spaces/tabs
    .replace(/ ?\n ?/g, '\n') // trim spaces hugging line breaks
    .replace(/\n{3,}/g, '\n\n') // collapse 3+ blank lines to one
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
}
