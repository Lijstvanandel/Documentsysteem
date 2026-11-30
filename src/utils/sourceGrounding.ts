import type {
  BlockedCitationRecord,
  EvidenceQuote,
  ReportData,
  ReportTable,
} from '../types/report.ts';
import type { DocumentSkeleton } from './documentSkeleton.ts';
import {
  deduplicateBibliographyEntries,
  evaluateEvidenceQuoteGrounding,
  extractSignificantNumericTokens,
  isCaptionJustHeaderList,
  isPriorityBulletGrounded,
  isQuoteSubstringInSource,
  META_NARRATIVE_QUOTE_REGEX,
  normalizeForSourceMatch,
  sanitizeCoverChapterLabel,
  SELF_CITATION_REGEX,
  SYNTHETIC_SOURCE_REGEX,
  validateSectionSequence,
} from './groundingRules.ts';

export {
  deduplicateBibliographyEntries,
  evaluateEvidenceQuoteGrounding,
  extractSignificantNumericTokens,
  isPriorityBulletGrounded,
  isQuoteSubstringInSource,
  normalizeForSourceMatch,
};

/**
 * Extracts strictly literal, source-verifiable takeaways for Kernprioriteiten
 * when AI-generated bullets were missing or blocked for hallucination.
 */
export function buildLiteralVerifiedPriorities(
  report: ReportData,
  rawSource: string,
  skeleton?: DocumentSkeleton,
  existingValid: string[] = [],
): string[] {
  const normalizedSource = normalizeForSourceMatch(rawSource);
  const candidates: string[] = [...existingValid];
  const seen = new Set(existingValid.map((p) => p.toLowerCase()));

  const tryAdd = (rawCandidate: string) => {
    if (candidates.length >= 3) return;
    const cleaned = rawCandidate
      .replace(/^[-*•]\s+/, '')
      .replace(/\*\*/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length < 18 || cleaned.length > 220) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    if (isPriorityBulletGrounded(cleaned, rawSource, normalizedSource)) {
      seen.add(key);
      candidates.push(cleaned);
    }
  };

  if (skeleton?.introductionMarkdown) {
    for (const line of skeleton.introductionMarkdown.split('\n')) {
      const m = line.trim().match(/^[-*•]\s+(.+)$/);
      if (m) tryAdd(m[1]);
    }
  }

  for (const para of report.introduction.paragraphs) {
    if (/^\[\[OS_TABLE_\d+\]\]$/.test(para.trim())) continue;
    const firstSentence = para.split(/(?<=[.!?])\s+/)[0]?.trim();
    if (firstSentence) tryAdd(firstSentence);
  }

  for (const item of report.items) {
    if (candidates.length >= 3) break;
    const firstProse = item.proseParagraphs.find((p) => !/^\[\[OS_TABLE_\d+\]\]$/.test(p.trim()));
    const firstSentence = firstProse?.split(/(?<=[.!?])\s+/)[0]?.trim();
    if (firstSentence) {
      tryAdd(`${item.title}: ${firstSentence}`);
    }
  }

  return candidates.slice(0, 3);
}

export interface GroundingEnforcementOutput {
  report: ReportData;
  blockedCitations: BlockedCitationRecord[];
  unverifiedPriorities: string[];
  repairedPriorities: boolean;
  strippedLeakMarkers: string[];
  captionFixesCount: number;
  lockedTableCount: number;
  intactTableCount: number;
  sectionOrderValid: boolean;
  sectionOrderIssues: string[];
}

export interface AuditGroundingOptions {
  preserveOriginalOnly?: boolean;
}

/**
 * Pass 3 Gatekeeper: Enforces zero-hallucination grounding across quotes, Kernprioriteiten,
 * cover chunk leaks, tables, section numbering, and bibliography entries.
 */
export function auditAndEnforceSourceGrounding(
  rawSource: string,
  report: ReportData,
  skeleton?: DocumentSkeleton,
  options: AuditGroundingOptions = {},
): GroundingEnforcementOutput {
  const normalizedSource = normalizeForSourceMatch(rawSource);
  const blockedCitations: BlockedCitationRecord[] = [];
  const strippedLeakMarkers: string[] = [];
  let captionFixesCount = 0;

  const fallbackLabel = skeleton?.cover.chapterLabel || 'Onderzoeksdossier';
  const cleanLabel = sanitizeCoverChapterLabel(report.cover.chapterLabel, fallbackLabel);
  if (cleanLabel !== report.cover.chapterLabel.trim() && report.cover.chapterLabel.trim()) {
    strippedLeakMarkers.push(report.cover.chapterLabel.trim());
  }

  let intactTableCount = 0;
  const lockedTableCount = skeleton?.lockedTableCount ?? 0;

  const normalizedSkeletonSections = (skeleton?.sections ?? []).map((s) => ({
    number: s.number,
    normText: normalizeForSourceMatch(s.rawMarkdown),
  }));

  const auditedItems = report.items.map((item, idx) => {
    const skeletonMatch =
      skeleton?.sections.find((s) => s.number === item.number) ?? skeleton?.sections[idx];
    const sectionNormText = skeletonMatch
      ? normalizeForSourceMatch(skeletonMatch.rawMarkdown)
      : '';

    let nextTables: ReportTable[] = item.tables.map((t) => ({ ...t }));
    if (skeletonMatch && skeletonMatch.lockedTables.length > 0) {
      const mergedTables = skeletonMatch.lockedTables.map((lockedTbl, tIdx) => {
        const candidate = nextTables[tIdx];
        if (
          !candidate ||
          candidate.headers.length < lockedTbl.headers.length ||
          candidate.rows.length < lockedTbl.rows.length
        ) {
          return {
            caption: candidate?.caption?.trim() || lockedTbl.caption,
            headers: [...lockedTbl.headers],
            rows: lockedTbl.rows.map((r) => [...r]),
            unitAndSource: candidate?.unitAndSource || lockedTbl.unitAndSource,
          };
        }
        intactTableCount++;
        return candidate;
      });
      for (let extraIdx = skeletonMatch.lockedTables.length; extraIdx < nextTables.length; extraIdx++) {
        mergedTables.push(nextTables[extraIdx]);
      }
      nextTables = mergedTables;
    }

    nextTables = nextTables.map((tbl) => {
      if (isCaptionJustHeaderList(tbl.caption, tbl.headers)) {
        captionFixesCount++;
        return {
          ...tbl,
          caption: `${item.title} — kernoverzicht`,
        };
      }
      return tbl;
    });

    const verifiedQuotes: EvidenceQuote[] = [];
    for (const eq of item.evidenceQuotes) {
      const verdict = evaluateEvidenceQuoteGrounding(eq, rawSource, normalizedSource);
      if (!verdict.valid) {
        blockedCitations.push({
          sectionNumber: item.number,
          sectionTitle: item.title,
          quote: eq.quote,
          apaCitation: eq.apaCitation,
          reason: verdict.reason,
        });
        continue;
      }

      if (
        eq.quote.trim() &&
        sectionNormText.length > 60 &&
        normalizedSkeletonSections.length > 1 &&
        !isQuoteSubstringInSource(eq.quote, sectionNormText)
      ) {
        const foundInOtherSection = normalizedSkeletonSections.some(
          (other) =>
            other.number !== skeletonMatch?.number &&
            other.normText.length > 40 &&
            isQuoteSubstringInSource(eq.quote, other.normText),
        );
        if (foundInOtherSection) {
          blockedCitations.push({
            sectionNumber: item.number,
            sectionTitle: item.title,
            quote: eq.quote,
            apaCitation: eq.apaCitation,
            reason: 'no_source_match',
          });
          continue;
        }
      }

      verifiedQuotes.push(eq);
    }

    const safeMarginNotes = item.marginNotes.filter((note) => {
      if (note.kind === 'apa' && (SELF_CITATION_REGEX.test(note.text) || SYNTHETIC_SOURCE_REGEX.test(note.text))) {
        return false;
      }
      if (note.kind === 'quote' && META_NARRATIVE_QUOTE_REGEX.test(note.text)) {
        return false;
      }
      return true;
    });

    return {
      ...item,
      tables: nextTables,
      evidenceQuotes: verifiedQuotes,
      marginNotes: safeMarginNotes,
    };
  });

  const validPriorities: string[] = [];
  const unverifiedPriorities: string[] = [];
  for (const p of report.introduction.prioritiesBox) {
    if (isPriorityBulletGrounded(p, rawSource, normalizedSource)) {
      validPriorities.push(p);
    } else {
      unverifiedPriorities.push(p);
    }
  }

  let repairedPriorities = false;
  let finalPriorities = validPriorities;
  const introHasExplicitBullets = Boolean(
    skeleton?.introductionMarkdown &&
      /^\s*[-*•]\s+\S/m.test(skeleton.introductionMarkdown),
  );
  const shouldBuildPriorities =
    unverifiedPriorities.length > 0 ||
    (finalPriorities.length === 0 && (!options.preserveOriginalOnly || introHasExplicitBullets));

  if (shouldBuildPriorities) {
    const tempReport: ReportData = {
      ...report,
      items: auditedItems,
    };
    const rebuilt = buildLiteralVerifiedPriorities(tempReport, rawSource, skeleton, validPriorities);
    if (unverifiedPriorities.length > 0) {
      repairedPriorities = true;
    }
    finalPriorities = rebuilt;
  }

  const dedupedBibliography = deduplicateBibliographyEntries(report.bibliography);
  const seqValidation = validateSectionSequence(auditedItems);

  const finalReport: ReportData = {
    ...report,
    cover: {
      ...report.cover,
      chapterLabel: cleanLabel,
    },
    introduction: {
      ...report.introduction,
      prioritiesBox: finalPriorities,
    },
    items: auditedItems,
    bibliography: dedupedBibliography,
  };

  return {
    report: finalReport,
    blockedCitations,
    unverifiedPriorities,
    repairedPriorities,
    strippedLeakMarkers,
    captionFixesCount,
    lockedTableCount,
    intactTableCount: Math.max(
      intactTableCount,
      Math.min(lockedTableCount, auditedItems.reduce((sum, s) => sum + s.tables.length, 0)),
    ),
    sectionOrderValid: seqValidation.valid,
    sectionOrderIssues: seqValidation.issues,
  };
}

export interface RawAuditMarkers {
  blockedCitations: BlockedCitationRecord[];
  strippedLeakMarkers: string[];
  captionFixesCount: number;
}

/**
 * Inspects a raw/pre-normalized report payload before normalizeReportData strips
 * invalid quotes, chunk leaks, or header-copied captions so Quality Control still
 * reports every intercepted hallucination or repair.
 */
export function collectRawAuditMarkers(rawCandidate: unknown, rawSource: string): RawAuditMarkers {
  const blockedCitations: BlockedCitationRecord[] = [];
  const strippedLeakMarkers: string[] = [];
  let captionFixesCount = 0;

  if (!rawCandidate || typeof rawCandidate !== 'object') {
    return { blockedCitations, strippedLeakMarkers, captionFixesCount };
  }

  const obj = rawCandidate as Record<string, unknown>;
  const rawCover = obj.cover && typeof obj.cover === 'object' ? (obj.cover as Record<string, unknown>) : null;
  if (rawCover && typeof rawCover.chapterLabel === 'string') {
    const trimmedLabel = rawCover.chapterLabel.trim();
    if (trimmedLabel && sanitizeCoverChapterLabel(trimmedLabel, 'Dossier') !== trimmedLabel) {
      strippedLeakMarkers.push(trimmedLabel);
    }
  }

  const normalizedSource = normalizeForSourceMatch(rawSource);
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Record<string, unknown>;
    const secNum = typeof item.number === 'string' ? item.number.trim() : '';
    const secTitle = typeof item.title === 'string' ? item.title.trim() : '';

    if (Array.isArray(item.tables)) {
      for (const rawTable of item.tables) {
        if (!rawTable || typeof rawTable !== 'object') continue;
        const tbl = rawTable as Record<string, unknown>;
        const caption = typeof tbl.caption === 'string' ? tbl.caption.trim() : '';
        const headers = Array.isArray(tbl.headers)
          ? tbl.headers.map((h) => String(h ?? '').trim())
          : [];
        if (caption && isCaptionJustHeaderList(caption, headers)) {
          captionFixesCount++;
        }
      }
    }

    if (Array.isArray(item.evidenceQuotes)) {
      for (const rawEq of item.evidenceQuotes) {
        if (!rawEq || typeof rawEq !== 'object') continue;
        const eqObj = rawEq as Record<string, unknown>;
        const quote = typeof eqObj.quote === 'string' ? eqObj.quote.trim() : '';
        const apaCitation = typeof eqObj.apaCitation === 'string' ? eqObj.apaCitation.trim() : '';
        if (!quote && !apaCitation) continue;
        const verdict = evaluateEvidenceQuoteGrounding({ quote, apaCitation }, rawSource, normalizedSource);
        if (!verdict.valid) {
          blockedCitations.push({
            sectionNumber: secNum,
            sectionTitle: secTitle,
            quote,
            apaCitation,
            reason: verdict.reason,
          });
        }
      }
    }
  }

  return { blockedCitations, strippedLeakMarkers, captionFixesCount };
}

export function mergeAuditMarkers(
  pre: RawAuditMarkers,
  post: GroundingEnforcementOutput,
): RawAuditMarkers {
  const seenBlocked = new Set<string>();
  const blockedCitations: BlockedCitationRecord[] = [];
  for (const entry of [...pre.blockedCitations, ...post.blockedCitations]) {
    const key = `${entry.sectionNumber}::${entry.quote.toLowerCase()}::${entry.apaCitation.toLowerCase()}`;
    if (!seenBlocked.has(key)) {
      seenBlocked.add(key);
      blockedCitations.push(entry);
    }
  }
  const strippedLeakMarkers = Array.from(
    new Set([...pre.strippedLeakMarkers, ...post.strippedLeakMarkers]),
  );
  const captionFixesCount = Math.max(pre.captionFixesCount, post.captionFixesCount);
  return { blockedCitations, strippedLeakMarkers, captionFixesCount };
}

