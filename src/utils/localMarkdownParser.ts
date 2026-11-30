import type {
  AnalysisBullet,
  EvidenceQuote,
  MarginNote,
  PageArchetype,
  ReportData,
  ReportItem,
  ReportMetadata,
  ReportTable,
} from '../types/report.ts';
import {
  extractBibliographyFromMarkdown,
  normalizeReportTypography,
} from './editorialPipeline.ts';
import { normalizeReportData } from './reportHelpers.ts';
import { extractDocumentSkeleton } from './documentSkeleton.ts';
import { auditAndEnforceSourceGrounding } from './sourceGrounding.ts';

function parsePartyManifestoMap(partyManifesto: string): Map<string, string> {
  const map = new Map<string, string>();
  const trimmed = partyManifesto.trim();
  if (!trimmed) return map;

  const lines = trimmed.split('\n');
  let currentKey: string | null = null;
  let currentBuffer: string[] = [];

  const flush = () => {
    if (currentKey && currentBuffer.length > 0) {
      map.set(currentKey, currentBuffer.join(' ').trim());
    }
    currentKey = null;
    currentBuffer = [];
  };

  for (const line of lines) {
    const match = line.match(/^\s*(\d+(?:\.\d+)*)\s*[:\-–]\s*(.+)$/);
    if (match) {
      flush();
      currentKey = match[1].trim();
      currentBuffer.push(match[2].trim());
    } else if (currentKey && line.trim()) {
      currentBuffer.push(line.trim());
    } else if (!line.trim()) {
      flush();
    }
  }
  flush();
  return map;
}

function isTableSeparatorRow(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
}

function splitMarkdownTableRow(line: string): string[] {
  const stripped = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return stripped.split('|').map((cell) => cell.trim());
}

interface ParsedSectionBody {
  proseParagraphs: string[];
  analysisBullets: AnalysisBullet[];
  tables: ReportTable[];
  evidenceQuotes: EvidenceQuote[];
  marginNotes: MarginNote[];
  consensusPercentage: number | null;
  consensusContext: string;
  showConsensusMeter: boolean;
}

function parseSectionBody(bodyLines: string[], fallbackTitle: string): ParsedSectionBody {
  const tables: ReportTable[] = [];
  const evidenceQuotes: EvidenceQuote[] = [];
  const analysisBullets: AnalysisBullet[] = [];
  const proseLines: string[] = [];
  let consensusPercentage: number | null = null;
  let consensusContext = '';
  let showConsensusMeter = false;

  let i = 0;
  let lastHeadingOrCaption = '';
  let inCodeFence = false;

  while (i < bodyLines.length) {
    const line = bodyLines[i];
    const trimmed = line.trim();

    if (/^(?:```|~~~)/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      if (inCodeFence) {
        proseLines.push('');
      } else {
        proseLines.push('');
      }
      i++;
      continue;
    }

    if (inCodeFence) {
      proseLines.push(line);
      i++;
      continue;
    }

    if (!trimmed) {
      proseLines.push('');
      i++;
      continue;
    }

    // Consensus line: "Consensus: 83% (context)" or "Draagvlak: 83% (context)"
    const consensusMatch = trimmed.match(
      /^(?:consensus|draagvlak|steun)\s*:\s*(\d{1,3}(?:[.,]\d+)?)\s*%?\s*(?:\(([^)]+)\)|[-–—]\s*(.+))?$/i,
    );
    if (consensusMatch && consensusPercentage === null) {
      const parsedNum = Number(consensusMatch[1].replace(',', '.'));
      if (Number.isFinite(parsedNum) && parsedNum >= 0 && parsedNum <= 100) {
        consensusPercentage = Math.round(parsedNum * 10) / 10;
        consensusContext = (consensusMatch[2] || consensusMatch[3] || '').trim();
        showConsensusMeter = true;
        i++;
        continue;
      }
    }

    // Visual infographic annotation line preceding a table
    if (/^\[(?:visuele statistiek|infographic|tabel)/i.test(trimmed)) {
      lastHeadingOrCaption = trimmed.replace(/^\[|\]$/g, '').trim();
      i++;
      continue;
    }

    // Subheading inside section (### ...)
    const subMatch = trimmed.match(/^#{3,6}\s+(.+)$/);
    if (subMatch) {
      lastHeadingOrCaption = subMatch[1].trim();
      proseLines.push('');
      proseLines.push(subMatch[1].trim());
      proseLines.push('');
      i++;
      continue;
    }

    // Markdown table detection
    if (
      trimmed.includes('|') &&
      i + 1 < bodyLines.length &&
      isTableSeparatorRow(bodyLines[i + 1])
    ) {
      const headers = splitMarkdownTableRow(trimmed);
      i += 2; // skip header + separator
      const rows: string[][] = [];
      while (i < bodyLines.length) {
        const rowTrimmed = bodyLines[i].trim();
        if (!rowTrimmed || !rowTrimmed.includes('|')) break;
        if (!isTableSeparatorRow(rowTrimmed)) {
          const cells = splitMarkdownTableRow(rowTrimmed);
          while (cells.length < headers.length) cells.push('');
          rows.push(cells.slice(0, headers.length));
        }
        i++;
      }

      // Check optional "Bron: ..." line immediately after table
      let unitAndSource: string | undefined;
      if (i < bodyLines.length && /^(?:bron|eenheid|data)\s*:/i.test(bodyLines[i].trim())) {
        unitAndSource = bodyLines[i].trim();
        i++;
      }

      tables.push({
        caption: lastHeadingOrCaption || `${fallbackTitle} — kerncijfers`,
        headers,
        rows,
        unitAndSource,
      });
      lastHeadingOrCaption = '';
      continue;
    }

    // Literal quote + APA citation: `"..." — Author (Year)...`
    const quoteApaMatch = trimmed.match(
      /^(?:>\s*)?[“"„](.+?)[”"“]\s*[—–-]{1,2}\s*(.+)$/,
    );
    if (quoteApaMatch) {
      evidenceQuotes.push({
        quote: quoteApaMatch[1].trim(),
        apaCitation: quoteApaMatch[2].trim(),
      });
      i++;
      continue;
    }

    // Bold-lead bullet item: `- **Kopje:** tekst` or `* **Kopje** tekst`
    const boldBulletMatch = trimmed.match(
      /^[-*•]\s+\*\*(.+?)\*\*\s*[:\-–]?\s*(.+)$/,
    );
    if (boldBulletMatch) {
      analysisBullets.push({
        boldLead: boldBulletMatch[1].replace(/:$/, '').trim(),
        text: boldBulletMatch[2].trim(),
      });
      i++;
      continue;
    }

    // Plain bullet item
    const plainBulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (plainBulletMatch) {
      proseLines.push(plainBulletMatch[1].trim());
      i++;
      continue;
    }

    lastHeadingOrCaption = trimmed.length <= 90 && !trimmed.endsWith('.') ? trimmed : '';
    proseLines.push(trimmed);
    i++;
  }

  // Group proseLines into clean paragraphs
  const proseParagraphs: string[] = [];
  let paraBuffer: string[] = [];
  for (const l of proseLines) {
    if (!l) {
      if (paraBuffer.length > 0) {
        proseParagraphs.push(paraBuffer.join(' '));
        paraBuffer = [];
      }
    } else {
      paraBuffer.push(l);
    }
  }
  if (paraBuffer.length > 0) {
    proseParagraphs.push(paraBuffer.join(' '));
  }

  // Derive up to 2 concise margin notes from quotes/APA
  const marginNotes: MarginNote[] = [];
  if (evidenceQuotes.length > 0) {
    const first = evidenceQuotes[0];
    if (first.quote) {
      const words = first.quote.split(/\s+/);
      const shortQuote =
        words.length > 22 ? `${words.slice(0, 22).join(' ')}…` : first.quote;
      marginNotes.push({ kind: 'quote', text: `“${shortQuote}”` });
    }
    if (first.apaCitation) {
      marginNotes.push({ kind: 'apa', text: first.apaCitation });
    }
  }

  return {
    proseParagraphs,
    analysisBullets,
    tables,
    evidenceQuotes,
    marginNotes,
    consensusPercentage,
    consensusContext,
    showConsensusMeter,
  };
}



function chooseArchetype(
  title: string,
  parsed: ParsedSectionBody,
): PageArchetype {
  if (parsed.tables.length > 0) return 'A4_DATA_EVIDENCE';
  if (/\b(?:actie|stappenplan|motie|amendement|besluit|raadsopdracht|lobby)\b/i.test(title)) {
    return 'A5_DECISION_ACTION';
  }
  return 'A3_ANALYSIS_MARGIN';
}

export function parseMarkdownLocally(
  rawMarkdown: string,
  partyManifesto = '',
  metadata: Partial<ReportMetadata> = {},
): ReportData {
  const skeleton = extractDocumentSkeleton(rawMarkdown, partyManifesto, metadata);
  const manifestoMap = parsePartyManifestoMap(partyManifesto);

  let introParagraphs: string[] = [];
  let prioritiesBox: string[] = [];
  if (skeleton.introductionMarkdown) {
    const parsedIntro = parseSectionBody(skeleton.introductionMarkdown.split('\n'), 'Inleiding');
    introParagraphs = parsedIntro.proseParagraphs;
    if (parsedIntro.analysisBullets.length > 0) {
      prioritiesBox = parsedIntro.analysisBullets
        .slice(0, 3)
        .map((b) => `${b.boldLead}: ${b.text}`);
    }
  }

  let conclusionParagraphs: string[] = [];
  if (skeleton.conclusionMarkdown) {
    const parsedConc = parseSectionBody(skeleton.conclusionMarkdown.split('\n'), 'Conclusie');
    conclusionParagraphs = parsedConc.proseParagraphs;
  }

  const items: ReportItem[] = skeleton.sections.map((sec) => {
    const parsed = parseSectionBody(sec.rawMarkdown.split('\n'), sec.title);
    const tables: ReportTable[] =
      sec.lockedTables.length > 0
        ? sec.lockedTables.map((lt, idx) => ({
            caption: parsed.tables[idx]?.caption || lt.caption,
            headers: [...lt.headers],
            rows: lt.rows.map((r) => [...r]),
            unitAndSource: parsed.tables[idx]?.unitAndSource || lt.unitAndSource,
          }))
        : parsed.tables;

    const partyQuote = manifestoMap.get(sec.number) ?? '';

    return {
      number: sec.number,
      title: sec.title,
      archetype: chooseArchetype(sec.title, { ...parsed, tables }),
      partyManifestoQuote: partyQuote,
      showConsensusMeter: parsed.showConsensusMeter,
      consensusPercentage: parsed.consensusPercentage,
      consensusContext: parsed.consensusContext,
      proseParagraphs: parsed.proseParagraphs,
      analysisBullets: parsed.analysisBullets,
      marginNotes: parsed.marginNotes,
      tables,
      evidenceQuotes: parsed.evidenceQuotes,
      concreteAction: null,
    };
  });

  if (prioritiesBox.length === 0 && items.length > 0) {
    prioritiesBox = items
      .slice(0, 3)
      .map((item) => {
        const firstSentence = item.proseParagraphs[0]?.split(/(?<=[.!?])\s+/)[0] ?? item.title;
        return `${item.number} ${item.title}: ${firstSentence}`;
      })
      .slice(0, 3);
  }

  const fallbackBib = extractBibliographyFromMarkdown(rawMarkdown);
  const bibliography =
    skeleton.bibliography.length >= fallbackBib.length ? skeleton.bibliography : fallbackBib;

  const rawReport: ReportData = {
    cover: {
      title: metadata.title?.trim() || skeleton.cover.title,
      chapterLabel: metadata.chapterLabel?.trim() || skeleton.cover.chapterLabel || 'Dossier',
      subtitle: metadata.subtitle?.trim() || skeleton.cover.subtitle || 'Onafhankelijk Steenwijkerland',
      author: metadata.author?.trim() || 'Sammy van Andel',
      locationDate: metadata.locationDate?.trim() || 'Steenwijkerland',
      website: metadata.website?.trim() || 'Onafhankelijksteenwijkerland.nl',
      dossierCode: metadata.dossierCode?.trim() || skeleton.cover.dossierCode || 'OS-2026',
      colofon:
        metadata.colofon?.trim() ||
        'Samengesteld en inhoudelijk geverifieerd door de fractie Onafhankelijk Steenwijkerland.',
    },
    introduction: {
      title: 'Inleiding',
      subtitle: '',
      prioritiesBox,
      paragraphs: introParagraphs,
    },
    items,
    conclusion: {
      title: 'Conclusie',
      paragraphs: conclusionParagraphs,
      concreteAction: null,
    },
    bibliography,
  };

  const guarded = normalizeReportData(rawReport, metadata, {
    hasPartyManifesto: Boolean(partyManifesto.trim()),
  });

  const grounded = auditAndEnforceSourceGrounding(rawMarkdown, guarded, skeleton);
  return normalizeReportTypography(grounded.report);
}
