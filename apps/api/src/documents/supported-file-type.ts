import { UnsupportedMediaTypeException } from '@nestjs/common';
import { extname } from 'path';

interface SupportedFileType {
  extension: string;
  mimeType: string;
}

const PDF: SupportedFileType = { extension: '.pdf', mimeType: 'application/pdf' };
const DOCX: SupportedFileType = {
  extension: '.docx',
  mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const TXT: SupportedFileType = { extension: '.txt', mimeType: 'text/plain' };

function hasPdfSignature(buffer: Buffer): boolean {
  return buffer.subarray(0, 4).toString('ascii') === '%PDF';
}

// DOCX is a ZIP container (PK\x03\x04, or the empty/spanned ZIP variants).
function hasZipSignature(buffer: Buffer): boolean {
  return (
    buffer.length > 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)
  );
}

// Plain text has no magic bytes; reject anything containing NUL bytes as binary.
function looksLikeText(buffer: Buffer): boolean {
  return !buffer.subarray(0, 8000).includes(0);
}

/**
 * Validates extension, declared MIME type, and file-signature bytes agree
 * before trusting an upload as one of the supported document types.
 */
export function detectSupportedFileType(file: {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
}): SupportedFileType {
  const ext = extname(file.originalname).toLowerCase();

  if (ext === PDF.extension && file.mimetype === PDF.mimeType && hasPdfSignature(file.buffer)) {
    return PDF;
  }
  if (ext === DOCX.extension && file.mimetype === DOCX.mimeType && hasZipSignature(file.buffer)) {
    return DOCX;
  }
  if (ext === TXT.extension && file.mimetype === TXT.mimeType && looksLikeText(file.buffer)) {
    return TXT;
  }

  throw new UnsupportedMediaTypeException('UNSUPPORTED_FILE_TYPE');
}
