export const MAX_PDF_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB

export const SUPPORTED_IMPORT_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export function resolveImportMimeType(fileName: string, declaredType: string): string | null {
  const normalized = declaredType.trim().toLowerCase();
  if (SUPPORTED_IMPORT_MIME_TYPES.has(normalized)) {
    return normalized;
  }

  const lowerName = fileName.trim().toLowerCase();
  if (lowerName.endsWith('.pdf')) return 'application/pdf';
  if (lowerName.endsWith('.png')) return 'image/png';
  if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) return 'image/jpeg';
  if (lowerName.endsWith('.webp')) return 'image/webp';
  return null;
}

export function stripOuterMarkdownFence(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  if (match && match[1]) {
    return match[1].trim();
  }
  return trimmed;
}

export interface PdfPageRange {
  startPage: number; // 1-based inclusive
  endPage: number; // 1-based inclusive
}

/**
 * Splits a multi-page PDF into balanced inclusive 1-based page ranges so large PDFs
 * (e.g., 45+ pages with infographics and dense tables) can be extracted concurrently
 * without exceeding output token limits or API timeouts.
 */
export function computePdfPageRanges(totalPages: number, pagesPerChunk = 8): PdfPageRange[] {
  if (!Number.isFinite(totalPages) || totalPages <= 0) return [];
  const step = Math.max(1, Math.floor(pagesPerChunk));
  const ranges: PdfPageRange[] = [];
  for (let start = 1; start <= totalPages; start += step) {
    ranges.push({
      startPage: start,
      endPage: Math.min(totalPages, start + step - 1),
    });
  }
  return ranges;
}

const PDF_BIB_HEADING_REGEX =
  /^(?:#{1,4}\s*)?(?:\d+\.?\s*)?(?:geciteerd\s+werk|literatuurlijst|bronnen(?:lijst)?|bronvermelding|referenties)(?:\s*\([^)]*\))?:?\s*$/i;
const PDF_TOP_HEADING_REGEX = /^#{1,3}\s+\S/;

/**
 * Stitches ordered Markdown fragments extracted from PDF page chunks into one coherent document,
 * deduplicating repeated cover H1 titles and repeated bibliography headings across chunk boundaries.
 */
export function stitchExtractedPdfChunks(
  chunks: ReadonlyArray<{ startPage: number; endPage: number; markdown: string }>,
): string {
  const ordered = [...chunks]
    .sort((a, b) => a.startPage - b.startPage)
    .map((chunk) => stripOuterMarkdownFence(chunk.markdown))
    .filter((text) => text.length > 0);

  if (ordered.length === 0) return '';
  if (ordered.length === 1) return ordered[0];

  let rootTitleNormalized = '';
  let inBibliographySection = false;
  const stitchedParts: string[] = [];

  for (let idx = 0; idx < ordered.length; idx++) {
    const lines = ordered[idx].replace(/\r\n/g, '\n').split('\n');
    const keptLines: string[] = [];
    let skippedLeadingDuplicateTitle = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();

      if (idx === 0 && !rootTitleNormalized && /^#\s+\S/.test(trimmed)) {
        rootTitleNormalized = trimmed.replace(/^#\s+/, '').trim().toLowerCase();
      } else if (
        idx > 0 &&
        !skippedLeadingDuplicateTitle &&
        rootTitleNormalized &&
        keptLines.every((l) => l.trim() === '') &&
        /^#\s+\S/.test(trimmed) &&
        trimmed.replace(/^#\s+/, '').trim().toLowerCase() === rootTitleNormalized
      ) {
        skippedLeadingDuplicateTitle = true;
        continue;
      }

      if (PDF_BIB_HEADING_REGEX.test(trimmed)) {
        if (inBibliographySection) {
          // Drop repeated bibliography heading across consecutive PDF chunks so all entries stay in one block
          continue;
        }
        inBibliographySection = true;
        keptLines.push(line);
        continue;
      }

      if (PDF_TOP_HEADING_REGEX.test(trimmed) && !PDF_BIB_HEADING_REGEX.test(trimmed)) {
        inBibliographySection = false;
      }

      keptLines.push(line);
    }

    const cleanedPart = keptLines.join('\n').trim();
    if (cleanedPart) {
      stitchedParts.push(cleanedPart);
    }
  }

  return stitchedParts.join('\n\n');
}

export function mergeExtractedMarkdownIntoResearch(
  currentResearch: string,
  extractedMarkdown: string,
  demoDefaultText: string,
  sourceFileName: string,
): string {
  const cleanedExtract = stripOuterMarkdownFence(extractedMarkdown);
  if (!cleanedExtract) return currentResearch;

  const trimmedCurrent = currentResearch.trim();
  if (!trimmedCurrent || trimmedCurrent === demoDefaultText.trim()) {
    return cleanedExtract;
  }

  const safeLabel = sourceFileName.trim() || 'Geïmporteerde bijlage';
  return `${trimmedCurrent}\n\n---\n\n<!-- Bronbijlage: ${safeLabel} -->\n\n${cleanedExtract}`;
}

