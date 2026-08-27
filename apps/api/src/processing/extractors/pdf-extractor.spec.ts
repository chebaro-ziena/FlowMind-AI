import pdfParse from 'pdf-parse';
import { PdfExtractor } from './pdf-extractor';

jest.mock('pdf-parse');

describe('PdfExtractor', () => {
  const extractor = new PdfExtractor();
  const mockedPdfParse = pdfParse as jest.MockedFunction<typeof pdfParse>;

  afterEach(() => jest.resetAllMocks());

  it('extracts text from a valid PDF buffer', async () => {
    mockedPdfParse.mockResolvedValue({ text: 'Hello from page one.\nPage two.' } as never);

    const text = await extractor.extract(Buffer.from('%PDF-1.4 ...'));

    expect(text).toBe('Hello from page one.\nPage two.');
    expect(mockedPdfParse).toHaveBeenCalledWith(expect.any(Buffer));
  });

  it('throws a descriptive error for a corrupt/unreadable PDF', async () => {
    mockedPdfParse.mockRejectedValue(new Error('invalid PDF structure'));

    await expect(extractor.extract(Buffer.from('not a pdf'))).rejects.toThrow(
      /PDF_EXTRACTION_FAILED/,
    );
  });
});
