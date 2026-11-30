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

export const DEFAULT_PDF_PAGES_PER_BATCH = 4;

/**
 * Splits a multi-page PDF into balanced inclusive 1-based page ranges so large PDFs
 * (e.g., 45-50+ pages with infographics, dense tables, or code blocks) can be extracted
 * cleanly without exceeding output token limits or API deadlines.
 */
export function computePdfPageRanges(
  totalPages: number,
  pagesPerChunk = DEFAULT_PDF_PAGES_PER_BATCH,
): PdfPageRange[] {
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
const PDF_VISUAL_ANNOTATION_REGEX = /^\[(?:visuele\s+statistiek|infographic|tabel)[^\]]*\]$/i;
const PDF_TABLE_SEPARATOR_REGEX = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function normalizeHeaderLine(line: string): string {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim().toLowerCase())
    .join('|');
}

function getTrailingTableHeader(part: string): string | null {
  const lines = part.split('\n');
  let sawPipeAtBottom = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      if (sawPipeAtBottom) break;
      continue;
    }
    if (!trimmed.startsWith('|')) {
      break;
    }
    sawPipeAtBottom = true;
    if (PDF_TABLE_SEPARATOR_REGEX.test(trimmed) && i > 0 && lines[i - 1].trim().startsWith('|')) {
      return normalizeHeaderLine(lines[i - 1]);
    }
  }
  return null;
}

const PDF_CONTINUATION_STOP_REGEX =
  /^(?:#{1,6}\s+|[-*•●▪○◦]\s+|\d+[.:)]\s+|>\s*|\||```|~~~|\[(?:visuele|infographic|tabel)|Hoofdstuk\s+\d+|(?:Consensus|Draagvlak|Steun|Onderbouwing|Bewijsvoering|Bron|Eenheid|Tabel)\s*:|\*\*[^*\n]{2,90}\*\*\s*$)/i;

function endsMidSentence(prevText: string): boolean {
  const lines = prevText.replace(/\r\n/g, '\n').split('\n');
  let inCode = false;
  let lastNonEmpty = '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inCode = !inCode;
      continue;
    }
    if (trimmed) lastNonEmpty = trimmed;
  }
  if (inCode || !lastNonEmpty) return false;
  if (
    lastNonEmpty.startsWith('|') ||
    /^#{1,6}\s+/.test(lastNonEmpty) ||
    /^\*\*[^*]+\*\*$/.test(lastNonEmpty) ||
    /https?:\/\/\S+$/.test(lastNonEmpty)
  ) {
    return false;
  }
  // Ends with terminal sentence punctuation or colon -> not mid-sentence
  if (/[.!?…:]$/.test(lastNonEmpty) || /[.!?…]["”’)\]][¹²³⁴⁵⁶⁷⁸⁹⁰\d]*$/.test(lastNonEmpty)) {
    return false;
  }
  return true;
}

function isSentenceContinuationLine(firstLine: string): boolean {
  const trimmed = firstLine.trim();
  if (!trimmed) return false;
  if (PDF_CONTINUATION_STOP_REGEX.test(trimmed)) return false;
  return /^[a-zà-öø-ÿ,;)\]]/.test(trimmed);
}

/**
 * Stitches ordered Markdown fragments extracted from PDF page chunks into one coherent document,
 * deduplicating repeated cover H1 titles, merging continuation tables across page breaks,
 * healing mid-sentence/mid-bullet continuations across PDF batch boundaries,
 * and merging repeated bibliography headings across chunk boundaries.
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

    const prevPart = stitchedParts.length > 0 ? stitchedParts[stitchedParts.length - 1] : '';
    const prevTrailingHeader = prevPart ? getTrailingTableHeader(prevPart) : null;

    let startLine = 0;
    if (prevTrailingHeader) {
      // Skip optional leading whitespace / visual annotation / duplicate table header on continuation chunk
      let cursor = 0;
      while (cursor < lines.length && lines[cursor].trim() === '') {
        cursor++;
      }
      if (cursor < lines.length && PDF_VISUAL_ANNOTATION_REGEX.test(lines[cursor].trim())) {
        let lookahead = cursor + 1;
        while (lookahead < lines.length && lines[lookahead].trim() === '') lookahead++;
        if (lookahead < lines.length && lines[lookahead].trim().startsWith('|')) {
          cursor = lookahead;
        }
      }
      if (
        cursor + 1 < lines.length &&
        lines[cursor].trim().startsWith('|') &&
        PDF_TABLE_SEPARATOR_REGEX.test(lines[cursor + 1].trim()) &&
        normalizeHeaderLine(lines[cursor]) === prevTrailingHeader
      ) {
        startLine = cursor + 2;
      } else if (
        cursor < lines.length &&
        lines[cursor].trim().startsWith('|') &&
        !PDF_TABLE_SEPARATOR_REGEX.test(lines[cursor].trim()) &&
        !(
          cursor + 1 < lines.length &&
          PDF_TABLE_SEPARATOR_REGEX.test(lines[cursor + 1].trim())
        )
      ) {
        // Direct headerless continuation pipe rows -> attach right below previous table
        startLine = cursor;
      }
    } else if (idx > 0) {
      // Strip stray standalone PDF page number line at the top of a chunk (e.g. "5" or "Pagina 5")
      while (
        startLine < lines.length &&
        (!lines[startLine].trim() || /^(?:pagina\s+\d+(?:\s+van\s+\d+)?|\d{1,3})$/i.test(lines[startLine].trim()))
      ) {
        startLine++;
      }
    }

    let inCodeFence = false;
    for (let i = startLine; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();

      if (/^(?:```|~~~)/.test(trimmed)) {
        inCodeFence = !inCodeFence;
        keptLines.push(line);
        continue;
      }

      if (inCodeFence) {
        keptLines.push(line);
        continue;
      }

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
    if (!cleanedPart) continue;

    if (
      stitchedParts.length > 0 &&
      prevTrailingHeader &&
      cleanedPart.startsWith('|') &&
      !PDF_TABLE_SEPARATOR_REGEX.test(cleanedPart.split('\n')[1]?.trim() ?? '')
    ) {
      // Join continuation table rows directly without blank line so Markdown table stays intact
      stitchedParts[stitchedParts.length - 1] = `${stitchedParts[stitchedParts.length - 1]}\n${cleanedPart}`;
    } else if (
      stitchedParts.length > 0 &&
      !inBibliographySection &&
      endsMidSentence(prevPart)
    ) {
      const partLines = cleanedPart.split('\n');
      if (isSentenceContinuationLine(partLines[0] ?? '')) {
        const continuationFragments: string[] = [];
        let splitIdx = 0;
        while (splitIdx < partLines.length) {
          const curTrimmed = partLines[splitIdx].trim();
          if (!curTrimmed) {
            splitIdx++;
            break;
          }
          if (splitIdx > 0 && PDF_CONTINUATION_STOP_REGEX.test(curTrimmed)) {
            break;
          }
          continuationFragments.push(curTrimmed);
          splitIdx++;
        }
        const joinedCont = continuationFragments.join(' ');
        stitchedParts[stitchedParts.length - 1] = `${stitchedParts[stitchedParts.length - 1].trimEnd()} ${joinedCont}`;
        const remainder = partLines.slice(splitIdx).join('\n').trim();
        if (remainder) {
          stitchedParts.push(remainder);
        }
      } else {
        stitchedParts.push(cleanedPart);
      }
    } else {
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

