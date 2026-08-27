import { cleanText } from './text-cleaner';

describe('cleanText', () => {
  it('normalizes CRLF and CR line endings to LF', () => {
    expect(cleanText('line1\r\nline2\rline3')).toBe('line1\nline2\nline3');
  });

  it('collapses runs of spaces and tabs', () => {
    expect(cleanText('too    many\t\tspaces')).toBe('too many spaces');
  });

  it('collapses three or more blank lines into one', () => {
    expect(cleanText('a\n\n\n\n\nb')).toBe('a\n\nb');
  });

  it('trims surrounding whitespace on each line and the whole document', () => {
    expect(cleanText('  \n  hello  \n  world  \n  ')).toBe('hello\nworld');
  });

  it('preserves meaningful content and paragraph structure', () => {
    const input = 'Paragraph one.\n\nParagraph two has  extra   spaces.\n\n\nParagraph three.';
    expect(cleanText(input)).toBe(
      'Paragraph one.\n\nParagraph two has extra spaces.\n\nParagraph three.',
    );
  });

  it('returns an empty string for whitespace-only input', () => {
    expect(cleanText('   \n\n\t  ')).toBe('');
  });
});
