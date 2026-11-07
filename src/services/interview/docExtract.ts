// src/services/interview/docExtract.ts

export type DocKind = 'txt' | 'md' | 'pdf' | 'docx';

export interface ExtractResult {
  text: string;
  kind: DocKind;
}

export interface DocLoaders {
  readText?(f: File): Promise<string>;
  pdfExtract?(data: ArrayBuffer): Promise<string>;
  docxExtract?(data: ArrayBuffer): Promise<string>;
}

interface MammothResult {
  value?: string;
}

interface MammothApi {
  extractRawText?: (input: { arrayBuffer: ArrayBuffer }) => Promise<MammothResult>;
  convertToText?: (input: { arrayBuffer: ArrayBuffer }) => Promise<string | MammothResult>;
}

interface MammothModuleShape extends MammothApi {
  default?: MammothApi;
}

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB
const MAX_TEXT_LENGTH = 50_000;
const TRUNCATION_SUFFIX = '…[truncated]';

const SUPPORTED_KINDS: Record<string, DocKind> = {
  txt: 'txt',
  md: 'md',
  pdf: 'pdf',
  docx: 'docx',
};

async function defaultPdfExtract(buffer: ArrayBuffer): Promise<string> {
  // Dynamic import exception: PDF parser is heavy; lazy-loaded on-demand to keep initial bundle small.
  // Acceptance requirement: no top-level pdfjs-dist imports.
  const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist');
  GlobalWorkerOptions.workerSrc = (
    await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  ).default;

  const pdfDoc = await getDocument({ data: new Uint8Array(buffer) }).promise;
  const pageTexts: string[] = [];
  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const content = await page.getTextContent();
    const pageStr = content.items
      .map((item: unknown) => {
        if (item && typeof item === 'object' && 'str' in item && typeof item.str === 'string') {
          return item.str;
        }
        return '';
      })
      .join(' ');
    pageTexts.push(pageStr);
  }
  return pageTexts.join('\n');
}

async function defaultDocxExtract(buffer: ArrayBuffer): Promise<string> {
  // Dynamic import exception: Mammoth DOCX parser is lazy-loaded on-demand to avoid top-level bundle weight.
  // Verification note:
  // node_modules/mammoth/package.json defines "main": "./lib/index.js" (CommonJS).
  // lib/index.d.ts declares `export = mammoth;` providing `extractRawText(input: { arrayBuffer: ArrayBuffer })`.
  // Mammoth 1.13.0 does not define `convertToText`; the official plain-text API method is `extractRawText`.
  // Under ESM dynamic import (Vite/Node), the instance may be accessible via default export or namespace.
  // We inspect both default-export and named shapes, preferring `extractRawText` with fallback to `convertToText`.
  // SAFETY: CJS mammoth module loaded via ESM dynamic import returns an untyped namespace; MammothModuleShape models the runtime exports.
  const mammothMod = (await import('mammoth')) as unknown as MammothModuleShape;
  const mammoth: MammothApi = mammothMod.default ?? mammothMod;

  if (typeof mammoth.extractRawText === 'function') {
    const result = await mammoth.extractRawText({ arrayBuffer: buffer });
    return result?.value ?? '';
  }
  if (typeof mammoth.convertToText === 'function') {
    const result = await mammoth.convertToText({ arrayBuffer: buffer });
    return typeof result === 'string' ? result : (result?.value ?? '');
  }
  if (typeof mammothMod.extractRawText === 'function') {
    const result = await mammothMod.extractRawText({ arrayBuffer: buffer });
    return result?.value ?? '';
  }
  if (typeof mammothMod.convertToText === 'function') {
    const result = await mammothMod.convertToText({ arrayBuffer: buffer });
    return typeof result === 'string' ? result : (result?.value ?? '');
  }
  throw new Error('ERR_DOCX_PARSER');
}

export async function extractTextFromFile(
  file: File,
  loaders: DocLoaders = {}
): Promise<ExtractResult> {
  const lastDot = file.name.lastIndexOf('.');
  const ext = lastDot !== -1 ? file.name.slice(lastDot + 1).toLowerCase() : '';
  const kind = SUPPORTED_KINDS[ext];

  if (!kind) {
    throw new Error('ERR_EXT');
  }

  if (file.size > MAX_FILE_SIZE) {
    throw new Error('ERR_SIZE');
  }

  let rawText: string;

  switch (kind) {
    case 'txt':
    case 'md': {
      rawText = loaders.readText ? await loaders.readText(file) : await file.text();
      break;
    }
    case 'pdf': {
      const buffer = await file.arrayBuffer();
      rawText = loaders.pdfExtract
        ? await loaders.pdfExtract(buffer)
        : await defaultPdfExtract(buffer);
      break;
    }
    case 'docx': {
      const buffer = await file.arrayBuffer();
      rawText = loaders.docxExtract
        ? await loaders.docxExtract(buffer)
        : await defaultDocxExtract(buffer);
      break;
    }
  }

  if (!rawText.trim()) {
    throw new Error('ERR_EMPTY');
  }

  let text = rawText;
  if (text.length > MAX_TEXT_LENGTH) {
    text = text.slice(0, MAX_TEXT_LENGTH) + TRUNCATION_SUFFIX;
  }

  return { text, kind };
}
