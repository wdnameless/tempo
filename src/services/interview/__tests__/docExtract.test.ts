// src/services/interview/__tests__/docExtract.test.ts
import { describe, it, expect, vi } from 'vitest';
import {
  extractTextFromFile,
  type DocLoaders,
} from '../docExtract';

describe('docExtract service', () => {
  describe('dispatch per extension with mocked loaders', () => {
    it('dispatches .txt files to loaders.readText', async () => {
      const file = new File(['ignored content'], 'notes.txt', { type: 'text/plain' });
      const readText = vi.fn().mockResolvedValue('extracted txt text');
      const result = await extractTextFromFile(file, { readText });

      expect(readText).toHaveBeenCalledWith(file);
      expect(result).toEqual({ text: 'extracted txt text', kind: 'txt' });
    });

    it('dispatches .md files to loaders.readText', async () => {
      const file = new File(['ignored content'], 'README.md', { type: 'text/markdown' });
      const readText = vi.fn().mockResolvedValue('# Markdown heading\nSome text');
      const result = await extractTextFromFile(file, { readText });

      expect(readText).toHaveBeenCalledWith(file);
      expect(result).toEqual({ text: '# Markdown heading\nSome text', kind: 'md' });
    });

    it('dispatches .pdf files to loaders.pdfExtract', async () => {
      const file = new File(['%PDF dummy'], 'resume.pdf', { type: 'application/pdf' });
      const pdfExtract = vi.fn().mockResolvedValue('Extracted PDF content');
      const result = await extractTextFromFile(file, { pdfExtract });

      expect(pdfExtract).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ text: 'Extracted PDF content', kind: 'pdf' });
    });

    it('dispatches .docx files to loaders.docxExtract', async () => {
      const file = new File(['PK dummy docx'], 'report.docx', {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      });
      const docxExtract = vi.fn().mockResolvedValue('Extracted Word document text');
      const result = await extractTextFromFile(file, { docxExtract });

      expect(docxExtract).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ text: 'Extracted Word document text', kind: 'docx' });
    });

    it('handles uppercase and mixed-case extensions', async () => {
      const fileMd = new File(['sample'], 'NOTES.MD', { type: 'text/markdown' });
      const filePdf = new File(['sample'], 'Portfolio.PdF', { type: 'application/pdf' });
      const fileDocx = new File(['sample'], 'Thesis.DOCX', { type: 'application/octet-stream' });

      const loaders: DocLoaders = {
        readText: vi.fn().mockResolvedValue('md text'),
        pdfExtract: vi.fn().mockResolvedValue('pdf text'),
        docxExtract: vi.fn().mockResolvedValue('docx text'),
      };

      const resMd = await extractTextFromFile(fileMd, loaders);
      const resPdf = await extractTextFromFile(filePdf, loaders);
      const resDocx = await extractTextFromFile(fileDocx, loaders);

      expect(resMd.kind).toBe('md');
      expect(resPdf.kind).toBe('pdf');
      expect(resDocx.kind).toBe('docx');
    });
  });

  describe('default readText path', () => {
    it('falls back to file.text() when loaders.readText is not provided', async () => {
      const content = 'Standard text extracted directly from File.text()';
      const file = new File([content], 'plain.txt', { type: 'text/plain' });
      const result = await extractTextFromFile(file);

      expect(result).toEqual({ text: content, kind: 'txt' });
    });

    it('falls back to file.text() for .md files when loaders are empty', async () => {
      const content = '# Heading\nParagraph from markdown';
      const file = new File([content], 'guide.md', { type: 'text/markdown' });
      const result = await extractTextFromFile(file, {});

      expect(result).toEqual({ text: content, kind: 'md' });
    });
  });

  describe('pdf/docx called with ArrayBuffer', () => {
    it('passes an ArrayBuffer instance to loaders.pdfExtract', async () => {
      const rawData = 'binary pdf representation';
      const file = new File([rawData], 'document.pdf', { type: 'application/pdf' });
      let receivedData: unknown = null;
      const pdfExtract = vi.fn(async (data: ArrayBuffer) => {
        receivedData = data;
        return 'parsed pdf';
      });

      await extractTextFromFile(file, { pdfExtract });

      expect(pdfExtract).toHaveBeenCalledTimes(1);
      expect(receivedData).toBeInstanceOf(ArrayBuffer);
      const expectedBuffer = await file.arrayBuffer();
      if (receivedData instanceof ArrayBuffer) {
        expect(receivedData.byteLength).toBe(expectedBuffer.byteLength);
      }
    });

    it('passes an ArrayBuffer instance to loaders.docxExtract', async () => {
      const rawData = 'binary docx zip stream';
      const file = new File([rawData], 'document.docx', { type: 'application/octet-stream' });
      let receivedData: unknown = null;
      const docxExtract = vi.fn(async (data: ArrayBuffer) => {
        receivedData = data;
        return 'parsed docx';
      });

      await extractTextFromFile(file, { docxExtract });

      expect(docxExtract).toHaveBeenCalledTimes(1);
      expect(receivedData).toBeInstanceOf(ArrayBuffer);
      const expectedBuffer = await file.arrayBuffer();
      if (receivedData instanceof ArrayBuffer) {
        expect(receivedData.byteLength).toBe(expectedBuffer.byteLength);
      }
    });
  });

  describe('capping text at 50,000 characters', () => {
    it('leaves text under 50,000 characters untouched', async () => {
      const normalText = 'A'.repeat(1_000);
      const file = new File(['ignored'], 'doc.txt');
      const result = await extractTextFromFile(file, {
        readText: vi.fn().mockResolvedValue(normalText),
      });

      expect(result.text).toBe(normalText);
      expect(result.text.length).toBe(1_000);
    });

    it('leaves text of exactly 50,000 characters untouched without truncation suffix', async () => {
      const exactText = 'B'.repeat(50_000);
      const file = new File(['ignored'], 'exact.txt');
      const result = await extractTextFromFile(file, {
        readText: vi.fn().mockResolvedValue(exactText),
      });

      expect(result.text).toBe(exactText);
      expect(result.text.length).toBe(50_000);
      expect(result.text.endsWith('…[truncated]')).toBe(false);
    });

    it('caps text exceeding 50,000 chars with …[truncated] suffix', async () => {
      const prefix = 'C'.repeat(50_000);
      const overflowText = prefix + 'EXTRA_CHARACTERS_TO_BE_CHOPPED';
      const file = new File(['ignored'], 'large.txt');
      const result = await extractTextFromFile(file, {
        readText: vi.fn().mockResolvedValue(overflowText),
      });

      expect(result.text.length).toBe(50_000 + '…[truncated]'.length);
      expect(result.text.startsWith(prefix)).toBe(true);
      expect(result.text.endsWith('…[truncated]')).toBe(true);
    });
  });

  describe('all 3 error guards (ERR_EXT, ERR_SIZE, ERR_EMPTY)', () => {
    describe('ERR_EXT guard', () => {
      it('throws ERR_EXT for unsupported extensions', async () => {
        const file = new File(['data'], 'archive.zip');
        await expect(extractTextFromFile(file)).rejects.toThrow('ERR_EXT');
      });

      it('throws ERR_EXT when filename has no extension', async () => {
        const file = new File(['data'], 'notes');
        await expect(extractTextFromFile(file)).rejects.toThrow('ERR_EXT');
      });

      it('throws ERR_EXT when filename ends with a trailing dot', async () => {
        const file = new File(['data'], 'invalid.');
        await expect(extractTextFromFile(file)).rejects.toThrow('ERR_EXT');
      });

      it('throws ERR_EXT for unsupported executable or image files', async () => {
        const exe = new File(['data'], 'run.exe');
        const img = new File(['data'], 'photo.png');
        await expect(extractTextFromFile(exe)).rejects.toThrow('ERR_EXT');
        await expect(extractTextFromFile(img)).rejects.toThrow('ERR_EXT');
      });
    });

    describe('ERR_SIZE guard', () => {
      it('throws ERR_SIZE when file size exceeds 5MB', async () => {
        const file = new File(['sample'], 'big.txt');
        Object.defineProperty(file, 'size', { value: 5 * 1024 * 1024 + 1 });

        await expect(extractTextFromFile(file)).rejects.toThrow('ERR_SIZE');
      });

      it('permits file of exactly 5MB without throwing ERR_SIZE', async () => {
        const file = new File(['sample'], 'boundary.txt');
        Object.defineProperty(file, 'size', { value: 5 * 1024 * 1024 });

        const result = await extractTextFromFile(file, {
          readText: vi.fn().mockResolvedValue('valid content'),
        });
        expect(result.text).toBe('valid content');
      });
    });

    describe('ERR_EMPTY guard', () => {
      it('throws ERR_EMPTY when extracted text is completely empty', async () => {
        const file = new File([''], 'empty.txt');
        await expect(
          extractTextFromFile(file, {
            readText: vi.fn().mockResolvedValue(''),
          })
        ).rejects.toThrow('ERR_EMPTY');
      });

      it('throws ERR_EMPTY when extracted text contains only whitespace', async () => {
        const file = new File(['   \n\t  '], 'whitespace.txt');
        await expect(
          extractTextFromFile(file, {
            readText: vi.fn().mockResolvedValue('  \n\t \r\n '),
          })
        ).rejects.toThrow('ERR_EMPTY');
      });

      it('throws ERR_EMPTY on empty PDF extraction result', async () => {
        const file = new File(['binary'], 'blank.pdf');
        await expect(
          extractTextFromFile(file, {
            pdfExtract: vi.fn().mockResolvedValue('   '),
          })
        ).rejects.toThrow('ERR_EMPTY');
      });

      it('throws ERR_EMPTY on empty DOCX extraction result', async () => {
        const file = new File(['binary'], 'blank.docx');
        await expect(
          extractTextFromFile(file, {
            docxExtract: vi.fn().mockResolvedValue(''),
          })
        ).rejects.toThrow('ERR_EMPTY');
      });
    });
  });
});
