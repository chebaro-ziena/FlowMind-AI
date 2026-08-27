import { UnsupportedMediaTypeException } from '@nestjs/common';
import { detectSupportedFileType } from './supported-file-type';

describe('detectSupportedFileType', () => {
  it('accepts a valid PDF', () => {
    const result = detectSupportedFileType({
      originalname: 'report.pdf',
      mimetype: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4 fake pdf body'),
    });
    expect(result.extension).toBe('.pdf');
  });

  it('accepts a valid DOCX', () => {
    const result = detectSupportedFileType({
      originalname: 'report.docx',
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]),
    });
    expect(result.extension).toBe('.docx');
  });

  it('accepts a valid TXT', () => {
    const result = detectSupportedFileType({
      originalname: 'notes.txt',
      mimetype: 'text/plain',
      buffer: Buffer.from('plain text content'),
    });
    expect(result.extension).toBe('.txt');
  });

  it('rejects an unsupported extension', () => {
    expect(() =>
      detectSupportedFileType({
        originalname: 'malware.exe',
        mimetype: 'application/octet-stream',
        buffer: Buffer.from([0x4d, 0x5a]),
      }),
    ).toThrow(UnsupportedMediaTypeException);
  });

  it('rejects a file whose signature does not match its extension/mime (spoofed upload)', () => {
    expect(() =>
      detectSupportedFileType({
        originalname: 'fake.pdf',
        mimetype: 'application/pdf',
        buffer: Buffer.from([0x4d, 0x5a, 0x90, 0x00]), // EXE signature
      }),
    ).toThrow(UnsupportedMediaTypeException);
  });

  it('rejects a mismatched extension/mimetype pair', () => {
    expect(() =>
      detectSupportedFileType({
        originalname: 'report.txt',
        mimetype: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4'),
      }),
    ).toThrow(UnsupportedMediaTypeException);
  });

  it('rejects a txt file containing binary content', () => {
    expect(() =>
      detectSupportedFileType({
        originalname: 'notes.txt',
        mimetype: 'text/plain',
        buffer: Buffer.from([0x00, 0x01, 0x02]),
      }),
    ).toThrow(UnsupportedMediaTypeException);
  });
});
