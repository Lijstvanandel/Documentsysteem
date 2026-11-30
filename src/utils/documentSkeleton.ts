import type { ReportMetadata, ReportTable } from '../types/report.ts';
import { stripBibliographyForLlmPass } from './editorialPipeline.ts';
import {
  isCaptionJustHeaderList,
  isLeakedChunkLabel,
  sanitizeCoverChapterLabel,
  validateSectionSequence,
} from './groundingRules.ts';

export {
  isCaptionJustHeaderList,
  isLeakedChunkLabel,
  sanitizeCoverChapterLabel,
  validateSectionSequence,
};

export interface LockedSkeletonTable extends ReportTable {
  tableChecksum: string;
}

export interface SkeletonSection {
  number: string;
  title: string;
  rawMarkdown: string;
  proseMarkdown: string;
  lockedTables: LockedSkeletonTable[];
}

export interface DocumentSkeleton {
  cover: {
    title: string;
    chapterLabel: string;
    subtitle: string;
    dossierCode: string;
  };
  introductionMarkdown: string;
  sections: SkeletonSection[];
  conclusionMarkdown: string;
  bibliography: string[];
  bodyMarkdownWithoutBib: string;
  nestedPromotionsPrevented: number;
  lockedTableCount: number;
}

const TABLE_SEP_REGEX = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

export function isTableSeparatorLine(line: string): boolean {
  return TABLE_SEP_REGEX.test(line);
}

export function splitMarkdownPipeRow(line: string): string[] {
  const trimmed = line.trim();
  const withoutOuter = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  return withoutOuter.split('|').map((cell) => cell.trim());
}

export function computeTableChecksum(headers: string[], rows: string[][]): string {
  const normHeaders = headers.map((h) => h.trim().toLowerCase()).join('|');
  return `${headers.length}c:${rows.length}r:${normHeaders}`;
}

function isChartAxisTickRow(row: string[]): boolean {
  const nonEmpty = row.map((c) => c.trim()).filter(Boolean);
  if (nonEmpty.length < 3) return false;
  const tickValues: number[] = [];
  for (let idx = 0; idx < nonEmpty.length; idx++) {
    const cell = nonEmpty[idx];
    const match = cell.match(/^(\d{1,3}(?:\.\d{3})*(?:,\d+)?)(?:\s*(?:stemmen|procent|%|zetels|punten))?$/i);
    if (match) {
      const numeric = Number(match[1].replace(/\./g, '').replace(',', '.'));
      if (!Number.isFinite(numeric)) return false;
      tickValues.push(numeric);
      continue;
    }
    if (idx === nonEmpty.length - 1 && /^(?:stemmen|procent|%|zetels|punten|aantal)$/i.test(cell)) {
      continue;
    }
    return false;
  }
  if (tickValues.length < 3) return false;
  for (let i = 1; i < tickValues.length; i++) {
    if (tickValues[i] <= tickValues[i - 1]) return false;
  }
  return tickValues[0] === 0 || (tickValues[1] - tickValues[0] >= 5 && tickValues.every((v) => v % 5 === 0));
}

function isStubOrNoisePipeTable(headers: string[], rows: string[][]): boolean {
  if (rows.length === 0) return true;
  if (headers.length > 0 && headers.every((h) => !h.trim() || /^(?:kolom|column)(?:\s*\d+)?$/i.test(h.trim()))) {
    return true;
  }
  const totalCells = rows.reduce((sum, r) => sum + r.length, 0);
  if (totalCells === 0) return true;
  const nonEmpty = rows.reduce((sum, r) => sum + r.filter((c) => c.trim().length > 0).length, 0);
  const emptyRatio = 1 - nonEmpty / totalCells;
  const looksLikeUiChrome = /\b(?:legenda|alle\s+stations|filter(?:s|en|optie)?|navigatie)\b/i.test(
    headers.join(' '),
  );
  if (looksLikeUiChrome && (emptyRatio >= 0.35 || headers.length <= 2)) {
    return true;
  }
  return emptyRatio >= 0.7 && rows.length <= 6;
}

/**
 * Deterministically extracts all Markdown pipe tables inside a section body
 * while respecting fenced code blocks and avoiding header-as-caption bugs.
 */
export function extractLockedTablesFromMarkdown(
  sectionMarkdown: string,
  sectionTitle: string,
): { lockedTables: LockedSkeletonTable[]; proseMarkdown: string } {
  const lines = sectionMarkdown.replace(/\r\n/g, '\n').split('\n');
  const lockedTables: LockedSkeletonTable[] = [];
  const proseLines: string[] = [];

  let i = 0;
  let lastHeadingOrCaption = '';
  let inCodeFence = false;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^(?:```|~~~)/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      proseLines.push(line);
      i++;
      continue;
    }

    if (inCodeFence) {
      proseLines.push(line);
      i++;
      continue;
    }

    if (/^\[(?:visuele\s+statistiek|infographic|tabel)/i.test(trimmed)) {
      lastHeadingOrCaption = trimmed.replace(/^\[|\]$/g, '').trim();
      i++;
      continue;
    }

    const subMatch = trimmed.match(/^#{3,6}\s+(.+)$/);
    if (subMatch) {
      lastHeadingOrCaption = subMatch[1].trim();
      proseLines.push(line);
      i++;
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = splitMarkdownPipeRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowTrimmed = lines[i].trim();
        if (!rowTrimmed || !rowTrimmed.includes('|')) break;
        if (!isTableSeparatorLine(rowTrimmed)) {
          const cells = splitMarkdownPipeRow(rowTrimmed);
          while (cells.length < headers.length) cells.push('');
          const padded = cells.slice(0, headers.length);
          if (padded.some((c) => c.length > 0) && !isChartAxisTickRow(padded)) {
            rows.push(padded);
          }
        }
        i++;
      }

      let unitAndSource: string | undefined;
      if (i < lines.length && /^(?:bron|eenheid|data)\s*:/i.test(lines[i].trim())) {
        unitAndSource = lines[i].trim();
        i++;
      }

      if (!isStubOrNoisePipeTable(headers, rows)) {
        const cleanCaption =
          lastHeadingOrCaption && !isCaptionJustHeaderList(lastHeadingOrCaption, headers)
            ? lastHeadingOrCaption
            : `${sectionTitle} — kernoverzicht`;
        lockedTables.push({
          caption: cleanCaption,
          headers,
          rows,
          unitAndSource,
          tableChecksum: computeTableChecksum(headers, rows),
        });
      }
      lastHeadingOrCaption = '';
      continue;
    }

    lastHeadingOrCaption =
      trimmed.length > 0 && trimmed.length <= 95 && !trimmed.endsWith('.') && !trimmed.startsWith('-')
        ? trimmed.replace(/^\*\*|\*\*$/g, '').trim()
        : '';
    proseLines.push(line);
    i++;
  }

  return {
    lockedTables,
    proseMarkdown: proseLines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
  };
}

function parseNumericVersionParts(rawNumber: string): number[] {
  return rawNumber
    .trim()
    .replace(/\.$/, '')
    .split('.')
    .map((part) => Number(part))
    .filter((n) => Number.isFinite(n) && n >= 0);
}

function compareNumberParts(a: number[], b: number[]): number {
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

const INTRO_HEADING_REGEX =
  /^(?:\d+\.?\s*)?(?:inleiding|introductie|samenvatting|managementsamenvatting)\b/i;
const CONCLUSION_HEADING_REGEX =
  /^(?:\d+\.?\s*)?(?:conclusie(?:\s+en\s+aanbevelingen)?|aanbevelingen|slotbeschouwing)\b/i;
const SUBCARD_HEADING_HINT_REGEX =
  /^(?:concept|infokaart|kaart|visualisatie|figuur|stap|onderdeel)\s+\d+\b/i;

/**
 * Deterministically extracts a locked chapter & table skeleton BEFORE AI passes run.
 * Prevents internal sub-cards / infographics from promoting into chaotic top-level chapters
 * (e.g. 1, 2, 3, ..., 7, 4, 1, 2, 5, 3) and locks all Markdown tables intact.
 */
export function extractDocumentSkeleton(
  rawMarkdown: string,
  _partyManifesto = '',
  metadata: Partial<ReportMetadata> = {},
): DocumentSkeleton {
  const { bodyMarkdown, extractedBibliography } = stripBibliographyForLlmPass(rawMarkdown);
  const lines = bodyMarkdown.replace(/\r\n/g, '\n').split('\n');

  let inferredTitle = '';
  let inferredChapter = '';
  let inferredSubtitle = '';

  interface RawSlot {
    kind: 'intro' | 'conclusion' | 'section';
    number: string;
    title: string;
    lines: string[];
  }

  const preambleLines: string[] = [];
  const slots: RawSlot[] = [];
  let activeSlot: RawSlot | null = null;
  let inCodeFence = false;

  let highestTopChapter = 0;
  let lastExplicitParts: number[] | null = null;
  const seenSectionNumbers = new Set<string>();
  let autoCounter = 1;
  let nestedPromotionsPrevented = 0;

  for (const line of lines) {
    const trimmed = line.trim();

    if (/^(?:```|~~~)/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      if (activeSlot) activeSlot.lines.push(line);
      else preambleLines.push(line);
      continue;
    }

    if (inCodeFence) {
      if (activeSlot) activeSlot.lines.push(line);
      else preambleLines.push(line);
      continue;
    }

    // Top H1 title before first chapter
    const h1 = line.match(/^#\s+(.+)$/);
    if (h1 && !inferredTitle && slots.length === 0 && !activeSlot) {
      const h1Text = h1[1].trim();
      const chapterMatch = h1Text.match(/^(Hoofdstuk\s+\d+)\s*[:\-–]\s*(.+)$/i);
      if (chapterMatch) {
        inferredChapter = chapterMatch[1].trim();
        inferredTitle = chapterMatch[2].trim();
      } else {
        inferredTitle = h1Text;
      }
      continue;
    }

    const h2 = line.match(/^##\s+(.+)$/);
    const bareNumberedHeading =
      !h2 && !line.includes('|') && !trimmed.endsWith('.')
        ? line.match(/^(\d+\.\d+\s+[A-ZÀ-ÖØ-Þ][^\n]{3,90})$/)
        : null;

    const candidateHeading = h2 ? h2[1].trim() : bareNumberedHeading ? bareNumberedHeading[1].trim() : null;

    if (candidateHeading) {
      // Check intro or conclusion first
      if (INTRO_HEADING_REGEX.test(candidateHeading) && !slots.some((s) => s.kind === 'intro')) {
        if (activeSlot) slots.push(activeSlot);
        activeSlot = {
          kind: 'intro',
          number: '',
          title: candidateHeading.replace(/^\d+\.?\s*/, '').trim() || 'Inleiding',
          lines: [],
        };
        continue;
      }

      if (CONCLUSION_HEADING_REGEX.test(candidateHeading)) {
        if (activeSlot) slots.push(activeSlot);
        activeSlot = {
          kind: 'conclusion',
          number: '',
          title: candidateHeading.replace(/^\d+\.?\s*/, '').trim() || 'Conclusie',
          lines: [],
        };
        continue;
      }

      // Check whether candidateHeading is a genuine chapter or a nested subcard/backwards jump
      const numMatch = candidateHeading.match(/^(\d+(?:\.\d+)*)[.:)]?\s+(.+)$/);
      if (numMatch) {
        const rawNum = numMatch[1].trim();
        const rawTitle = numMatch[2].trim();
        const parts = parseNumericVersionParts(rawNum);
        const topNum = parts[0] ?? 0;

        const isRegression =
          activeSlot?.kind === 'section' &&
          parts.length > 0 &&
          ((topNum < highestTopChapter) ||
            seenSectionNumbers.has(rawNum) ||
            (lastExplicitParts !== null && compareNumberParts(parts, lastExplicitParts) <= 0));

        if (isRegression && activeSlot) {
          // Keep inside active parent section as nested subheading instead of creating chaotic jump!
          activeSlot.lines.push(`### ${candidateHeading}`);
          nestedPromotionsPrevented++;
          continue;
        }

        if (activeSlot) slots.push(activeSlot);
        highestTopChapter = Math.max(highestTopChapter, topNum);
        lastExplicitParts = parts;
        seenSectionNumbers.add(rawNum);
        autoCounter = Math.max(autoCounter, topNum + 1);
        activeSlot = {
          kind: 'section',
          number: rawNum,
          title: rawTitle,
          lines: [],
        };
        continue;
      }

      // Unnumbered ## heading
      if (activeSlot?.kind === 'section' && SUBCARD_HEADING_HINT_REGEX.test(candidateHeading)) {
        activeSlot.lines.push(`### ${candidateHeading}`);
        nestedPromotionsPrevented++;
        continue;
      }

      if (activeSlot) slots.push(activeSlot);
      const assignedNum = String(autoCounter);
      highestTopChapter = Math.max(highestTopChapter, autoCounter);
      lastExplicitParts = [autoCounter];
      seenSectionNumbers.add(assignedNum);
      autoCounter++;
      activeSlot = {
        kind: 'section',
        number: assignedNum,
        title: candidateHeading,
        lines: [],
      };
      continue;
    }

    if (activeSlot) {
      activeSlot.lines.push(line);
    } else {
      preambleLines.push(line);
    }
  }

  if (activeSlot) {
    slots.push(activeSlot);
  }

  // Extract optional subtitle line from preamble if non-prose metadata
  const nonEmptyPreamble: string[] = [];
  for (const pLine of preambleLines) {
    const t = pLine.trim();
    if (!inferredSubtitle && t && t.length <= 130 && !t.includes('|') && nonEmptyPreamble.length === 0 && !t.endsWith('.')) {
      inferredSubtitle = t.replace(/^\*\*|\*\*$/g, '').trim();
    } else {
      nonEmptyPreamble.push(pLine);
    }
  }

  const introChunks: string[] = [];
  const preText = nonEmptyPreamble.join('\n').trim();
  if (preText && !/^<!--/.test(preText)) {
    introChunks.push(preText);
  }

  const conclusionChunks: string[] = [];
  const sections: SkeletonSection[] = [];
  let lockedTableCount = 0;

  for (const slot of slots) {
    const rawMd = slot.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (slot.kind === 'intro') {
      if (rawMd) introChunks.push(rawMd);
      continue;
    }
    if (slot.kind === 'conclusion') {
      if (rawMd) conclusionChunks.push(rawMd);
      continue;
    }
    const { lockedTables, proseMarkdown } = extractLockedTablesFromMarkdown(rawMd, slot.title);
    lockedTableCount += lockedTables.length;
    sections.push({
      number: slot.number,
      title: slot.title,
      rawMarkdown: rawMd,
      proseMarkdown,
      lockedTables,
    });
  }

  // Fallback if document had no ## headings at all
  if (sections.length === 0 && introChunks.length > 0) {
    const combined = introChunks.join('\n\n');
    const { lockedTables, proseMarkdown } = extractLockedTablesFromMarkdown(
      combined,
      inferredTitle || 'Kernanalyse',
    );
    lockedTableCount += lockedTables.length;
    sections.push({
      number: '1',
      title: inferredTitle || 'Kernanalyse',
      rawMarkdown: combined,
      proseMarkdown,
      lockedTables,
    });
    introChunks.length = 0;
  }

  const cleanChapterLabel = sanitizeCoverChapterLabel(
    metadata.chapterLabel?.trim() || inferredChapter || 'Onderzoeksdossier',
  );

  return {
    cover: {
      title: metadata.title?.trim() || inferredTitle || 'Onderzoeksrapport',
      chapterLabel: cleanChapterLabel,
      subtitle: metadata.subtitle?.trim() || inferredSubtitle || 'Onafhankelijk Steenwijkerland',
      dossierCode: metadata.dossierCode?.trim() || 'OS-2026',
    },
    introductionMarkdown: introChunks.join('\n\n').trim(),
    sections,
    conclusionMarkdown: conclusionChunks.join('\n\n').trim(),
    bibliography: extractedBibliography,
    bodyMarkdownWithoutBib: bodyMarkdown,
    nestedPromotionsPrevented,
    lockedTableCount,
  };
}

