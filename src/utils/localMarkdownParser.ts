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

function parseBibliographyLines(lines: string[]): string[] {
  const entries: string[] = [];
  let current = '';

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (current) {
        entries.push(current);
        current = '';
      }
      continue;
    }
    const numbered = trimmed.match(/^(?:\d+\.|[-*•])\s+(.+)$/);
    if (numbered) {
      if (current) entries.push(current);
      current = numbered[1].trim();
    } else if (current) {
      current = `${current} ${trimmed}`;
    } else {
      entries.push(trimmed);
    }
  }
  if (current) entries.push(current);
  return entries.filter(Boolean);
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
  const lines = rawMarkdown.replace(/\r\n/g, '\n').split('\n');
  const manifestoMap = parsePartyManifestoMap(partyManifesto);

  let inferredTitle = '';
  let inferredChapter = '';

  interface RawSection {
    heading: string;
    lines: string[];
  }

  const preambleLines: string[] = [];
  const sections: RawSection[] = [];
  let currentSection: RawSection | null = null;
  let inCodeFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      if (currentSection) {
        currentSection.lines.push(line);
      } else {
        preambleLines.push(line);
      }
      continue;
    }

    if (inCodeFence) {
      if (currentSection) {
        currentSection.lines.push(line);
      } else {
        preambleLines.push(line);
      }
      continue;
    }

    const h1 = line.match(/^#\s+(.+)$/);
    if (h1 && !inferredTitle && sections.length === 0 && !currentSection) {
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
    if (h2) {
      if (currentSection) sections.push(currentSection);
      currentSection = { heading: h2[1].trim(), lines: [] };
      continue;
    }

    // Support top-level numbered section headings when no `##` is used (e.g. `10.1 Titel`)
    const bareNumberedHeading: RegExpMatchArray | null =
      !line.includes('|') && !line.trim().endsWith('.')
        ? line.match(/^(\d+\.\d+\s+[A-ZÀ-ÖØ-Þ][^\n]{3,90})$/)
        : null;
    if (bareNumberedHeading) {
      if (currentSection) sections.push(currentSection);
      currentSection = { heading: bareNumberedHeading[1].trim(), lines: [] };
      continue;
    }

    if (currentSection) {
      currentSection.lines.push(line);
    } else {
      preambleLines.push(line);
    }
  }
  if (currentSection) sections.push(currentSection);

  let introTitle = 'Inleiding';
  let introSubtitle = '';
  let introParagraphs: string[] = [];
  let prioritiesBox: string[] = [];
  let conclusionTitle = 'Conclusie';
  let conclusionParagraphs: string[] = [];
  let bibliography: string[] = [];
  const items: ReportItem[] = [];

  if (preambleLines.some((l) => l.trim().length > 0)) {
    const preParsed = parseSectionBody(preambleLines, 'Inleiding');
    if (preParsed.proseParagraphs.length > 0) {
      introParagraphs = preParsed.proseParagraphs;
    }
  }

  let autoItemCounter = 1;

  for (const sec of sections) {
    const headingLower = sec.heading.toLowerCase();

    if (/^(?:\d+\.?\s*)?(?:inleiding|introductie|samenvatting|managementsamenvatting)\b/.test(headingLower)) {
      introTitle = sec.heading.replace(/^\d+\.?\s*/, '').trim() || 'Inleiding';
      const parsed = parseSectionBody(sec.lines, introTitle);
      introParagraphs = [...introParagraphs, ...parsed.proseParagraphs];
      if (parsed.analysisBullets.length > 0 && prioritiesBox.length === 0) {
        prioritiesBox = parsed.analysisBullets
          .slice(0, 3)
          .map((b) => `${b.boldLead}: ${b.text}`);
      }
      continue;
    }

    if (/^(?:\d+\.?\s*)?(?:conclusie|aanbevelingen|slotbeschouwing)\b/.test(headingLower)) {
      conclusionTitle = sec.heading.replace(/^\d+\.?\s*/, '').trim() || 'Conclusie';
      const parsed = parseSectionBody(sec.lines, conclusionTitle);
      conclusionParagraphs = parsed.proseParagraphs;
      continue;
    }

    if (/^(?:\d+\.?\s*)?(?:literatuurlijst|bronnen|bronvermelding|geciteerd werk|referenties)\b/.test(headingLower)) {
      bibliography = [...bibliography, ...parseBibliographyLines(sec.lines)];
      continue;
    }

    // Standpunt / sectie
    const numMatch = sec.heading.match(/^(\d+(?:\.\d+)*)[.:)]?\s+(.+)$/);
    const number = numMatch ? numMatch[1].trim() : String(autoItemCounter);
    const title = numMatch ? numMatch[2].trim() : sec.heading.trim();
    autoItemCounter++;

    const parsed = parseSectionBody(sec.lines, title);
    const partyQuote = manifestoMap.get(number) ?? '';

    items.push({
      number,
      title,
      archetype: chooseArchetype(title, parsed),
      partyManifestoQuote: partyQuote,
      showConsensusMeter: parsed.showConsensusMeter,
      consensusPercentage: parsed.consensusPercentage,
      consensusContext: parsed.consensusContext,
      proseParagraphs: parsed.proseParagraphs,
      analysisBullets: parsed.analysisBullets,
      marginNotes: parsed.marginNotes,
      tables: parsed.tables,
      evidenceQuotes: parsed.evidenceQuotes,
      concreteAction: null,
    });
  }

  // Fallback if raw text had no ## sections at all
  if (items.length === 0 && introParagraphs.length === 0) {
    const fullParsed = parseSectionBody(lines, inferredTitle || 'Analyse');
    items.push({
      number: '1',
      title: inferredTitle || 'Kernanalyse',
      archetype: chooseArchetype(inferredTitle, fullParsed),
      partyManifestoQuote: manifestoMap.get('1') ?? '',
      showConsensusMeter: fullParsed.showConsensusMeter,
      consensusPercentage: fullParsed.consensusPercentage,
      consensusContext: fullParsed.consensusContext,
      proseParagraphs: fullParsed.proseParagraphs,
      analysisBullets: fullParsed.analysisBullets,
      marginNotes: fullParsed.marginNotes,
      tables: fullParsed.tables,
      evidenceQuotes: fullParsed.evidenceQuotes,
      concreteAction: null,
    });
  }

  // Build up to 3 automatic priority takeaways if none provided explicitly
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
  if (fallbackBib.length > bibliography.length) {
    bibliography = fallbackBib;
  }

  const rawReport: ReportData = {
    cover: {
      title: metadata.title?.trim() || inferredTitle || 'Onderzoeksrapport',
      chapterLabel: metadata.chapterLabel?.trim() || inferredChapter || 'Dossier',
      subtitle: metadata.subtitle?.trim() || 'Onafhankelijk Steenwijkerland',
      author: metadata.author?.trim() || 'Sammy van Andel',
      locationDate: metadata.locationDate?.trim() || 'Steenwijkerland',
      website: metadata.website?.trim() || 'Onafhankelijksteenwijkerland.nl',
      dossierCode: metadata.dossierCode?.trim() || 'OS-2026',
      colofon:
        metadata.colofon?.trim() ||
        'Samengesteld en inhoudelijk geverifieerd door de fractie Onafhankelijk Steenwijkerland.',
    },
    introduction: {
      title: introTitle,
      subtitle: introSubtitle,
      prioritiesBox,
      paragraphs: introParagraphs,
    },
    items,
    conclusion: {
      title: conclusionTitle,
      paragraphs: conclusionParagraphs,
      concreteAction: null,
    },
    bibliography,
  };

  const guarded = normalizeReportData(rawReport, metadata, {
    hasPartyManifesto: Boolean(partyManifesto.trim()),
  });

  return normalizeReportTypography(guarded);
}
