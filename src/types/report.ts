export type PageArchetype =
  | 'A2_OPENING'
  | 'A3_ANALYSIS_MARGIN'
  | 'A4_DATA_EVIDENCE'
  | 'A5_DECISION_ACTION';

export interface ReportMetadata {
  title: string;
  chapterLabel: string;
  subtitle: string;
  author: string;
  locationDate: string;
  website: string;
  dossierCode: string;
  colofon: string;
}

export interface ReportIntroduction {
  title: string;
  subtitle: string;
  prioritiesBox: string[];
  paragraphs: string[];
  bullets?: AnalysisBullet[];
  tables?: ReportTable[];
}

export interface AnalysisBullet {
  boldLead: string;
  text: string;
}

export interface MarginNote {
  kind: 'quote' | 'apa' | 'begrip';
  text: string;
}

export interface ReportTable {
  caption: string;
  headers: string[];
  rows: string[][];
  unitAndSource?: string;
}

export interface EvidenceQuote {
  quote: string;
  apaCitation: string;
}

export interface ConcreteAction {
  headline: string;
  proposedInstrument: string;
  summary: string;
}

export interface ReportItem {
  number: string;
  title: string;
  archetype: PageArchetype;
  partyManifestoQuote: string;
  showConsensusMeter: boolean;
  consensusPercentage: number | null;
  consensusContext: string;
  proseParagraphs: string[];
  analysisBullets: AnalysisBullet[];
  marginNotes: MarginNote[];
  tables: ReportTable[];
  evidenceQuotes: EvidenceQuote[];
  concreteAction?: ConcreteAction | null;
}

export interface ReportConclusion {
  title: string;
  paragraphs: string[];
  bullets?: AnalysisBullet[];
  tables?: ReportTable[];
  concreteAction?: ConcreteAction | null;
}

export interface ReportData {
  cover: ReportMetadata;
  introduction: ReportIntroduction;
  items: ReportItem[];
  conclusion: ReportConclusion;
  bibliography: string[];
}

export interface TocEntry {
  numberLabel: string;
  title: string;
  anchorId: string;
  kind: 'item' | 'conclusion' | 'bibliography';
  pageHint: number;
}

export type CitationBlockReason =
  | 'no_source_match'
  | 'meta_narrative'
  | 'self_citation'
  | 'invented_year'
  | 'missing_source';

export interface BlockedCitationRecord {
  sectionNumber: string;
  sectionTitle: string;
  quote: string;
  apaCitation: string;
  reason: CitationBlockReason;
}

export interface PipelineAuditMetadata {
  lockedTableCount?: number;
  intactTableCount?: number;
  captionFixesCount?: number;
  autoRepairedClichesCount?: number;
  repairedPriorities?: boolean;
  strippedLeakMarkers?: string[];
  blockedCitations?: BlockedCitationRecord[];
  sectionOrderValid?: boolean;
  sectionOrderIssues?: string[];
  paginationSync?: {
    totalPages: number;
    overflowDetected: boolean;
  };
}

export interface IntegrityCheckResult {
  blacklistHits: string[];
  missingNumbers: string[];
  uniformBurstinessParagraphs: number;
  totalSourceNumbers: number;
  verifiedQuoteCount: number;
  blockedCitations: BlockedCitationRecord[];
  unverifiedPriorities: string[];
  repairedPriorities: boolean;
  strippedLeakMarkers: string[];
  sectionOrderValid: boolean;
  sectionOrderIssues: string[];
  lockedTableCount: number;
  intactTableCount: number;
  captionFixesCount: number;
  autoRepairedClichesCount: number;
  overflowDetected?: boolean;
  measuredTotalPages?: number;
}

