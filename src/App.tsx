import { useCallback, useMemo, useState } from 'react';
import { A4Preview } from './components/A4Preview';
import { EditorPanel } from './components/EditorPanel';
import { getBlockingIssuesCount } from './components/QualityControlPanel';
import { StudioHeader } from './components/StudioHeader';
import {
  DEMO_PARTY_MANIFESTO,
  DEMO_RAW_RESEARCH,
  DEMO_REPORT_DATA,
} from './data/demoReport';
import type { PipelineAuditMetadata, ReportData } from './types/report';
import {
  cleanDeepResearchArtifacts,
  normalizeReportTypography,
  verifyReportIntegrity,
} from './utils/editorialPipeline';
import { extractDocumentSkeleton } from './utils/documentSkeleton';
import { auditAndEnforceSourceGrounding } from './utils/sourceGrounding';
import {
  generateStandaloneWebHtml,
  normalizeReportData,
} from './utils/reportHelpers';
import {
  MAX_PDF_UPLOAD_BYTES,
  mergeExtractedMarkdownIntoResearch,
  resolveImportMimeType,
} from './utils/pdfExtraction';
import { parseMarkdownLocally } from './utils/localMarkdownParser';

export default function App() {
  const [report, setReport] = useState<ReportData>(DEMO_REPORT_DATA);
  const [rawResearch, setRawResearch] = useState<string>(DEMO_RAW_RESEARCH);
  const [partyManifesto, setPartyManifesto] = useState<string>(DEMO_PARTY_MANIFESTO);
  const [pipelineMode, setPipelineMode] = useState<'multipass' | 'verbatim' | 'local'>('local');
  const [zoom, setZoom] = useState<number>(0.75);
  const [showEditor, setShowEditor] = useState<boolean>(true);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [isRepairing, setIsRepairing] = useState<boolean>(false);
  const [isExtractingPdf, setIsExtractingPdf] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [copiedHtml, setCopiedHtml] = useState<boolean>(false);
  const [htmlFallbackModal, setHtmlFallbackModal] = useState<string | null>(null);
  const [exportConfirmOpen, setExportConfirmOpen] = useState<boolean>(false);
  const [auditMeta, setAuditMeta] = useState<PipelineAuditMetadata | null>(null);
  const [paginationSync, setPaginationSync] = useState<
    { totalPages: number; overflowDetected: boolean } | undefined
  >(undefined);

  const handlePaginationMeasured = useCallback(
    (sync: { totalPages: number; overflowDetected: boolean }) => {
      setPaginationSync(sync);
    },
    [],
  );

  const integrityCheck = useMemo(() => {
    const mergedMeta: PipelineAuditMetadata | undefined =
      auditMeta || paginationSync
        ? {
            ...(auditMeta ?? {}),
            ...(paginationSync ? { paginationSync } : {}),
          }
        : undefined;
    return verifyReportIntegrity(rawResearch, report, mergedMeta);
  }, [rawResearch, report, auditMeta, paginationSync]);

  const blockingIssuesCount = getBlockingIssuesCount(integrityCheck, pipelineMode);

  const pollAsyncJob = async <T,>(
    jobId: string,
    onProgress?: (progress: string) => void,
  ): Promise<T> => {
    const deadline = Date.now() + 15 * 60 * 1000;
    let consecutivePollFailures = 0;

    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1800));
      let res: Response;
      let text: string;
      try {
        res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`);
        text = await res.text();
      } catch (networkErr) {
        consecutivePollFailures++;
        if (consecutivePollFailures >= 4) {
          throw networkErr;
        }
        continue;
      }

      if (res.status >= 500) {
        consecutivePollFailures++;
        if (consecutivePollFailures >= 4) {
          throw new Error(`Tijdelijke serverfout tijdens statuscontrole (HTTP ${res.status}).`);
        }
        continue;
      }

      let data: {
        status?: 'pending' | 'completed' | 'failed';
        progress?: string;
        result?: T;
        error?: string;
      } = {};
      try {
        data = text ? (JSON.parse(text) as typeof data) : {};
      } catch {
        consecutivePollFailures++;
        if (consecutivePollFailures >= 4) {
          throw new Error(`Ongeldig antwoord tijdens statuscontrole (HTTP ${res.status}).`);
        }
        continue;
      }

      if (!res.ok) {
        throw new Error(data.error || `Statuscontrole mislukt (HTTP ${res.status}).`);
      }

      consecutivePollFailures = 0;
      if (data.progress && onProgress) {
        onProgress(data.progress);
      }
      if (data.status === 'completed' && data.result !== undefined) {
        return data.result;
      }
      if (data.status === 'failed') {
        throw new Error(data.error || 'De verwerking op de server is mislukt.');
      }
    }

    throw new Error('De verwerking duurde langer dan 15 minuten. Probeer het met een kleiner document of per hoofdstuk.');
  };

  const stripUntouchedDemoCover = (
    cover: ReportData['cover'],
    researchText: string,
  ): ReportData['cover'] => {
    if (researchText.trim() === DEMO_RAW_RESEARCH.trim()) {
      return cover;
    }
    return {
      ...cover,
      title: cover.title === DEMO_REPORT_DATA.cover.title ? '' : cover.title,
      chapterLabel:
        cover.chapterLabel === DEMO_REPORT_DATA.cover.chapterLabel ? '' : cover.chapterLabel,
      subtitle: cover.subtitle === DEMO_REPORT_DATA.cover.subtitle ? '' : cover.subtitle,
      dossierCode:
        cover.dossierCode === DEMO_REPORT_DATA.cover.dossierCode ? '' : cover.dossierCode,
    };
  };

  const resetDemoDefaultsOnCustomInput = () => {
    if (partyManifesto.trim() === DEMO_PARTY_MANIFESTO.trim()) {
      setPartyManifesto('');
    }
    setReport((prev) => ({
      ...prev,
      cover: {
        ...prev.cover,
        title: prev.cover.title === DEMO_REPORT_DATA.cover.title ? '' : prev.cover.title,
        chapterLabel:
          prev.cover.chapterLabel === DEMO_REPORT_DATA.cover.chapterLabel
            ? ''
            : prev.cover.chapterLabel,
        subtitle:
          prev.cover.subtitle === DEMO_REPORT_DATA.cover.subtitle ? '' : prev.cover.subtitle,
        dossierCode:
          prev.cover.dossierCode === DEMO_REPORT_DATA.cover.dossierCode
            ? ''
            : prev.cover.dossierCode,
      },
    }));
  };

  const buildLocalReportFromMarkdown = (
    sourceMarkdown: string,
    manifestoText: string,
    fallbackCover: ReportData['cover'],
  ) => {
    const sanitizedRaw = cleanDeepResearchArtifacts(sourceMarkdown);
    const skeleton = extractDocumentSkeleton(sanitizedRaw);
    const localReport = parseMarkdownLocally(sourceMarkdown, manifestoText, fallbackCover);
    const normalized = normalizeReportData(localReport, fallbackCover, {
      hasPartyManifesto: Boolean(manifestoText.trim()),
    });
    const grounding = auditAndEnforceSourceGrounding(sanitizedRaw, normalized, skeleton, {
      preserveOriginalOnly: true,
    });
    const finalLocal = normalizeReportTypography(grounding.report);
    setReport(finalLocal);
    setAuditMeta({
      lockedTableCount: grounding.lockedTableCount,
      intactTableCount: grounding.intactTableCount,
      captionFixesCount: grounding.captionFixesCount,
      autoRepairedClichesCount: 0,
      repairedPriorities: grounding.repairedPriorities,
      strippedLeakMarkers: grounding.strippedLeakMarkers,
      blockedCitations: grounding.blockedCitations,
      sectionOrderValid: grounding.sectionOrderValid,
      sectionOrderIssues: grounding.sectionOrderIssues,
    });
    return finalLocal;
  };

  const handleRawResearchChange = (nextValue: string) => {
    const wasDemo = rawResearch.trim() === DEMO_RAW_RESEARCH.trim();
    if (wasDemo && nextValue.trim() !== DEMO_RAW_RESEARCH.trim()) {
      resetDemoDefaultsOnCustomInput();
    }
    setAuditMeta(null);
    setRawResearch(nextValue);
  };

  const handleGenerateReport = async () => {
    setErrorMessage(null);
    setStatusMessage(null);

    if (!rawResearch.trim()) {
      setErrorMessage(
        'Plak eerst de ruwe Gemini Deep Research output in het tekstvak voordat u de rapportstructuur genereert.',
      );
      return;
    }

    const fallbackCover = stripUntouchedDemoCover(report.cover, rawResearch);
    const effectiveManifesto =
      rawResearch.trim() !== DEMO_RAW_RESEARCH.trim() &&
      partyManifesto.trim() === DEMO_PARTY_MANIFESTO.trim()
        ? ''
        : partyManifesto;

    // Both 'local' and 'verbatim' with structured Markdown run 100% locally in the browser at €0 API cost.
    if (pipelineMode === 'local' || pipelineMode === 'verbatim') {
      const sanitizedPreview = cleanDeepResearchArtifacts(rawResearch);
      const previewSkeleton = extractDocumentSkeleton(sanitizedPreview);
      if (pipelineMode === 'local' || previewSkeleton.sections.length > 0) {
        const finalLocal = buildLocalReportFromMarkdown(
          rawResearch,
          effectiveManifesto,
          fallbackCover,
        );
        const meterCount = finalLocal.items.filter(
          (item) => item.showConsensusMeter && item.consensusPercentage !== null,
        ).length;
        setStatusMessage(
          `Rapport lokaal in de browser opgebouwd (€ 0,00 API-kosten): ${finalLocal.items.length} hoofdstukken, ${meterCount} datagebonden meter(s) en ${finalLocal.bibliography.length} bronnen.`,
        );
        return;
      }
    }

    setIsGenerating(true);
    try {
      const response = await fetch('/api/parse-report/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawResearch,
          partyManifesto: effectiveManifesto,
          metadata: fallbackCover,
          pipelineMode,
        }),
      });

      const rawResponseText = await response.text();
      let startPayload: {
        immediate?: boolean;
        jobId?: string;
        report?: unknown;
        auditMeta?: PipelineAuditMetadata;
        modeUsed?: string;
        fallbackReason?: string;
        error?: string;
      } = {};
      try {
        startPayload = rawResponseText ? (JSON.parse(rawResponseText) as typeof startPayload) : {};
      } catch {
        startPayload = {
          error: `De server gaf een ongeldig antwoord terug (HTTP ${response.status}). Probeer het opnieuw.`,
        };
      }

      if (!response.ok) {
        setErrorMessage(
          startPayload.error || 'Het starten van de verwerking is mislukt. Probeer het opnieuw.',
        );
        return;
      }

      type ParseResultPayload = {
        report: unknown;
        auditMeta?: PipelineAuditMetadata;
        modeUsed?: string;
        fallbackReason?: string;
      };

      let finalPayload: ParseResultPayload;
      if (startPayload.immediate && startPayload.report) {
        finalPayload = {
          report: startPayload.report,
          auditMeta: startPayload.auditMeta,
          modeUsed: startPayload.modeUsed,
          fallbackReason: startPayload.fallbackReason,
        };
      } else if (startPayload.jobId) {
        setStatusMessage('Verwerking gestart op de server...');
        finalPayload = await pollAsyncJob<ParseResultPayload>(startPayload.jobId, (progress) =>
          setStatusMessage(progress),
        );
      } else {
        setErrorMessage(
          startPayload.error || 'Het parsen van de tekst is mislukt. Probeer het opnieuw.',
        );
        return;
      }

      const normalized = normalizeReportData(finalPayload.report, fallbackCover, {
        hasPartyManifesto: Boolean(effectiveManifesto.trim()),
      });
      setReport(normalized);
      setAuditMeta(finalPayload.auditMeta ?? null);
      const meterCount = normalized.items.filter(
        (item) => item.showConsensusMeter && item.consensusPercentage !== null,
      ).length;

      if (finalPayload.modeUsed === 'local' && finalPayload.fallbackReason === 'no_api_key') {
        setStatusMessage(
          `Geen Gemini API-sleutel op server: rapport automatisch lokaal vormgegeven (zonder AI) met ${normalized.items.length} hoofdstukken, ${meterCount} datagebonden meter(s) en ${normalized.bibliography.length} bronnen.`,
        );
      } else if (pipelineMode === 'verbatim') {
        setStatusMessage(
          `Rapport woordelijk vormgegeven in huisstijl: ${normalized.items.length} hoofdstukken, ${meterCount} datagebonden meter(s) en ${normalized.bibliography.length} APA-bronnen.`,
        );
      } else {
        setStatusMessage(
          `Rapport redactioneel verwerkt (optionele AI-herschrijving): ${normalized.items.length} standpunten, ${meterCount} datagebonden meter(s) en ${normalized.bibliography.length} APA-bronnen.`,
        );
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Er kon geen verbinding worden gemaakt met de server.',
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const applyDeterministicLocalRepair = () => {
    const sanitizedRaw = cleanDeepResearchArtifacts(rawResearch);
    const skeleton = sanitizedRaw.trim() ? extractDocumentSkeleton(sanitizedRaw) : undefined;
    const grounding = auditAndEnforceSourceGrounding(sanitizedRaw, report, skeleton, {
      preserveOriginalOnly: pipelineMode !== 'multipass',
    });
    const repaired = normalizeReportTypography(grounding.report);
    setReport(repaired);
    setAuditMeta({
      lockedTableCount: grounding.lockedTableCount,
      intactTableCount: grounding.intactTableCount,
      captionFixesCount: grounding.captionFixesCount,
      autoRepairedClichesCount: auditMeta?.autoRepairedClichesCount ?? 0,
      repairedPriorities: grounding.repairedPriorities,
      strippedLeakMarkers: grounding.strippedLeakMarkers,
      blockedCitations: grounding.blockedCitations,
      sectionOrderValid: grounding.sectionOrderValid,
      sectionOrderIssues: grounding.sectionOrderIssues,
    });
    return grounding;
  };

  const handleRepairReport = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setIsRepairing(true);
    try {
      if (pipelineMode === 'local' || pipelineMode === 'verbatim') {
        const grounding = applyDeterministicLocalRepair();
        setStatusMessage(
          `Kwaliteitsherstel lokaal afgerond (€ 0,00 API-kosten): ${grounding.blockedCitations.length} ongegronde citaatvermelding(en) geblokkeerd en typografie/tabellen genormaliseerd.`,
        );
        return;
      }

      const response = await fetch('/api/repair-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawResearch,
          report,
          pipelineMode,
        }),
      });
      const rawText = await response.text();
      let payload: {
        report?: unknown;
        auditMeta?: PipelineAuditMetadata;
        error?: string;
      } = {};
      try {
        payload = rawText ? (JSON.parse(rawText) as typeof payload) : {};
      } catch {
        payload = {};
      }

      if (!response.ok || !payload.report) {
        const grounding = applyDeterministicLocalRepair();
        setStatusMessage(
          `Lokaal kwaliteitsherstel toegepast (${grounding.blockedCitations.length} blokkades, ${grounding.captionFixesCount} tabeltitels hersteld).`,
        );
        return;
      }

      const normalized = normalizeReportData(payload.report, report.cover);
      setReport(normalized);
      setAuditMeta(payload.auditMeta ?? null);
      setStatusMessage(
        'Kwaliteitscontrole opnieuw uitgevoerd en herstelbare knelpunten bijgewerkt.',
      );
    } catch {
      const grounding = applyDeterministicLocalRepair();
      setStatusMessage(
        `Lokaal kwaliteitsherstel toegepast (${grounding.blockedCitations.length} blokkades verwerkt).`,
      );
    } finally {
      setIsRepairing(false);
    }
  };

  const handleImportPdfFile = async (file: File) => {
    setErrorMessage(null);
    setStatusMessage(null);

    const isPlainMarkdownOrText =
      /\.(?:md|markdown|txt)$/i.test(file.name.trim()) ||
      file.type === 'text/markdown' ||
      file.type === 'text/plain';

    if (isPlainMarkdownOrText) {
      if (file.size > MAX_PDF_UPLOAD_BYTES) {
        setErrorMessage(
          'Het bestand is groter dan 20 MB. Splits het document of upload een kleiner bestand.',
        );
        return;
      }
      try {
        const textContent = (await file.text()).replace(/^\uFEFF/, '');
        if (!textContent.trim()) {
          setErrorMessage(`Het bestand '${file.name}' is leeg.`);
          return;
        }
        const fallbackCover = stripUntouchedDemoCover(report.cover, textContent);
        const effectiveManifesto =
          partyManifesto.trim() === DEMO_PARTY_MANIFESTO.trim() ? '' : partyManifesto;
        resetDemoDefaultsOnCustomInput();
        setRawResearch(textContent);
        const finalLocal = buildLocalReportFromMarkdown(
          textContent,
          effectiveManifesto,
          fallbackCover,
        );
        setStatusMessage(
          `Bestand '${file.name}' direct lokaal in de browser omgezet (€ 0,00 API-kosten): ${finalLocal.items.length} hoofdstukken en ${finalLocal.bibliography.length} bronnen.`,
        );
      } catch {
        setErrorMessage(`Kon het bestand '${file.name}' niet lezen.`);
      }
      return;
    }

    const mimeType = resolveImportMimeType(file.name, file.type);
    if (!mimeType) {
      setErrorMessage(
        'Niet-ondersteund bestandstype. Kies een Markdown-bestand (.md/.txt), een .pdf-bestand of een afbeelding (.png, .jpg, .webp).',
      );
      return;
    }

    if (file.size > MAX_PDF_UPLOAD_BYTES) {
      setErrorMessage(
        'Het bestand is groter dan 20 MB. Splits het document of upload een kleiner bestand.',
      );
      return;
    }

    setIsExtractingPdf(true);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = typeof reader.result === 'string' ? reader.result : '';
          resolve(result);
        };
        reader.onerror = () => reject(new Error('Kon het lokale bestand niet lezen.'));
        reader.readAsDataURL(file);
      });

      const response = await fetch('/api/extract-pdf/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: file.name,
          mimeType,
          base64Data,
        }),
      });

      const rawResponseText = await response.text();
      let startPayload: { jobId?: string; error?: string } = {};
      try {
        startPayload = rawResponseText ? (JSON.parse(rawResponseText) as typeof startPayload) : {};
      } catch {
        startPayload = {
          error: `De server gaf een ongeldig antwoord terug bij PDF-extractie (HTTP ${response.status}).`,
        };
      }

      if (!response.ok || !startPayload.jobId) {
        setErrorMessage(
          startPayload.error || 'Het uitlezen van de PDF-statistieken is mislukt. Probeer het opnieuw.',
        );
        return;
      }

      setStatusMessage(`Bestand '${file.name}' geüpload. Gemini leest alle pagina's en grafieken uit...`);
      const payload = await pollAsyncJob<{ markdown: string; truncated?: boolean }>(
        startPayload.jobId,
        (progress) => setStatusMessage(progress),
      );

      resetDemoDefaultsOnCustomInput();
      setRawResearch((prev) =>
        mergeExtractedMarkdownIntoResearch(prev, payload.markdown || '', DEMO_RAW_RESEARCH, file.name),
      );
      setStatusMessage(
        payload.truncated
          ? `Bestand '${file.name}' grotendeels uitgelezen en in het brontekstvak geplaatst (let op: zeer groot document, controleer het slot).`
          : `Bestand '${file.name}' uitgelezen (tekst, tabellen en visuele grafieken) en in het brontekstvak geplaatst.`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? `Fout bij importeren van '${file.name}': ${err.message}`
          : 'Kon het bestand niet importeren.',
      );
    } finally {
      setIsExtractingPdf(false);
    }
  };

  const handleCopyWebHtml = async () => {
    const html = generateStandaloneWebHtml(report);
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(html);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = html;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(textarea);
        if (!ok) {
          throw new Error('Clipboard niet beschikbaar');
        }
      }
      setCopiedHtml(true);
      setTimeout(() => setCopiedHtml(false), 2500);
    } catch {
      setHtmlFallbackModal(html);
    }
  };

  const handlePrintPdf = () => {
    if (blockingIssuesCount > 0) {
      setExportConfirmOpen(true);
      return;
    }
    window.print();
  };

  const handleLoadDemo = () => {
    setRawResearch(DEMO_RAW_RESEARCH);
    setPartyManifesto(DEMO_PARTY_MANIFESTO);
    setReport(DEMO_REPORT_DATA);
    setAuditMeta(null);
    setErrorMessage(null);
    setStatusMessage('Voorbeeldrapport en brontekst opnieuw geladen.');
  };

  const handleClearInputs = () => {
    setRawResearch('');
    setPartyManifesto('');
    setReport((prev) => ({
      ...prev,
      cover: stripUntouchedDemoCover(prev.cover, ''),
    }));
    setAuditMeta(null);
    setErrorMessage(null);
    setStatusMessage(null);
  };

  return (
    <div className="min-h-screen lg:h-screen flex flex-col bg-[#F2F6F4] print-reset-layout">
      <StudioHeader
        zoom={zoom}
        onZoomChange={setZoom}
        showEditor={showEditor}
        onToggleEditor={() => setShowEditor((prev) => !prev)}
        onPrintPdf={handlePrintPdf}
        onCopyWebHtml={handleCopyWebHtml}
        copiedHtml={copiedHtml}
        qualityIssueCount={blockingIssuesCount}
      />

      <div className="flex-1 flex flex-col lg:flex-row min-h-0 print-reset-layout">
        {showEditor && (
          <EditorPanel
            report={report}
            onChangeReport={setReport}
            rawResearch={rawResearch}
            onChangeRawResearch={handleRawResearchChange}
            partyManifesto={partyManifesto}
            onChangePartyManifesto={setPartyManifesto}
            pipelineMode={pipelineMode}
            onChangePipelineMode={setPipelineMode}
            onGenerateReport={handleGenerateReport}
            onRepairReport={handleRepairReport}
            onImportFile={handleImportPdfFile}
            isGenerating={isGenerating}
            isRepairing={isRepairing}
            isExtractingPdf={isExtractingPdf}
            errorMessage={errorMessage}
            statusMessage={statusMessage}
            integrityCheck={integrityCheck}
            onLoadDemo={handleLoadDemo}
            onClearInputs={handleClearInputs}
          />
        )}

        <A4Preview
          report={report}
          zoom={zoom}
          onPaginationMeasured={handlePaginationMeasured}
        />
      </div>

      {/* Pre-export quality gate modal when blocking issues remain */}
      {exportConfirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="export-gate-title"
          className="print:hidden fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-[#D9E2DD] rounded-md shadow-xl max-w-lg w-full p-5 space-y-4">
            <div className="space-y-1">
              <h2 id="export-gate-title" className="text-sm font-bold text-[#143627]">
                Kwaliteitscontrole vóór A4 PDF-export ({blockingIssuesCount} knelpunt(en))
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                Er staan nog openstaande aandachtspunten in het rapport. Herstel deze eerst of
                controleer of ze bewust zijn toegestaan voordat u de A4 PDF exporteert.
              </p>
            </div>

            <ul className="space-y-1.5 text-xs text-slate-800 bg-[#F8FAFC] border border-[#E2E8F0] rounded p-3">
              {integrityCheck.missingNumbers.length > 0 && (
                <li>
                  • <strong className="font-semibold">Ontbrekende broncijfers:</strong>{' '}
                  {integrityCheck.missingNumbers.slice(0, 6).join(', ')}
                </li>
              )}
              {integrityCheck.unverifiedPriorities.length > 0 && (
                <li>
                  • <strong className="font-semibold">Kernprioriteiten:</strong>{' '}
                  {integrityCheck.unverifiedPriorities.length} niet-brongebonden punt(en)
                </li>
              )}
              {!integrityCheck.sectionOrderValid && (
                <li>
                  • <strong className="font-semibold">Hoofdstukvolgorde:</strong>{' '}
                  {integrityCheck.sectionOrderIssues[0]}
                </li>
              )}
              {pipelineMode === 'multipass' && integrityCheck.blacklistHits.length > 0 && (
                <li>
                  • <strong className="font-semibold">Verboden AI-clichés:</strong>{' '}
                  {integrityCheck.blacklistHits.join(', ')}
                </li>
              )}
              {integrityCheck.overflowDetected && (
                <li>
                  • <strong className="font-semibold">Printbreedte:</strong> horizontale
                  tabel-overloop gedetecteerd (verkleint schaal in PDF).
                </li>
              )}
            </ul>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setExportConfirmOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Annuleren
              </button>
              <button
                type="button"
                onClick={() => {
                  setExportConfirmOpen(false);
                  void handleRepairReport();
                }}
                className="px-3 py-1.5 text-xs font-semibold text-[#143627] bg-[#F2F6F4] border border-[#143627] rounded hover:bg-[#E7EEEA]"
              >
                Eerst herstellen
              </button>
              <button
                type="button"
                onClick={() => {
                  setExportConfirmOpen(false);
                  setTimeout(() => window.print(), 60);
                }}
                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-[#143627] rounded hover:bg-[#0e281d]"
              >
                Toch exporteren als PDF
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fallback dialog if browser blocks clipboard access */}
      {htmlFallbackModal !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="html-modal-title"
          className="print:hidden fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-[#D9E2DD] rounded-md shadow-xl max-w-2xl w-full p-5 space-y-3">
            <div className="flex items-center justify-between gap-4">
              <h2 id="html-modal-title" className="text-sm font-bold text-[#143627]">
                Zelfstandige Web-HTML voor Onafhankelijksteenwijkerland.nl
              </h2>
              <button
                type="button"
                onClick={() => setHtmlFallbackModal(null)}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900"
              >
                Sluiten
              </button>
            </div>
            <textarea
              readOnly
              rows={14}
              value={htmlFallbackModal}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full p-3 text-xs font-mono border border-[#D9E2DD] rounded bg-[#F8FAFC]"
            />
          </div>
        </div>
      )}
    </div>
  );
}
