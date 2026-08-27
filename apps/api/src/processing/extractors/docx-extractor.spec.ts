import mammoth from 'mammoth';
import { DocxExtractor } from './docx-extractor';

jest.mock('mammoth');

describe('DocxExtractor', () => {
  const extractor = new DocxExtractor();
  const mockedExtractRawText = mammoth.extractRawText as jest.MockedFunction<
    typeof mammoth.extractRawText
  >;

  afterEach(() => jest.resetAllMocks());

  it('extracts text from a valid DOCX buffer', async () => {
    mockedExtractRawText.mockResolvedValue({
      value: 'Paragraph one.\nParagraph two.',
      messages: [],
    } as never);

    const text = await extractor.extract(Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    expect(text).toBe('Paragraph one.\nParagraph two.');
    expect(mockedExtractRawText).toHaveBeenCalledWith({ buffer: expect.any(Buffer) });
  });

  it('throws a descriptive error for a corrupt/unreadable DOCX', async () => {
    mockedExtractRawText.mockRejectedValue(new Error('not a valid zip file'));

    await expect(extractor.extract(Buffer.from('not a docx'))).rejects.toThrow(
      /DOCX_EXTRACTION_FAILED/,
    );
  });
});
