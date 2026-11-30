import { useMemo, useState } from 'react';
import { A4Preview } from './components/A4Preview';
import { EditorPanel } from './components/EditorPanel';
import { StudioHeader } from './components/StudioHeader';
import {
  DEMO_PARTY_MANIFESTO,
  DEMO_RAW_RESEARCH,
  DEMO_REPORT_DATA,
} from './data/demoReport';
import type { ReportData } from './types/report';
import { verifyReportIntegrity } from './utils/editorialPipeline';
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
  const [pipelineMode, setPipelineMode] = useState<'multipass' | 'verbatim' | 'local'>('multipass');
  const [zoom, setZoom] = useState<number>(0.75);
  const [showEditor, setShowEditor] = useState<boolean>(true);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [isExtractingPdf, setIsExtractingPdf] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [copiedHtml, setCopiedHtml] = useState<boolean>(false);
  const [htmlFallbackModal, setHtmlFallbackModal] = useState<string | null>(null);

  const integrityCheck = useMemo(
    () => verifyReportIntegrity(rawResearch, report),
    [rawResearch, report],
  );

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

  const handleRawResearchChange = (nextValue: string) => {
    const wasDemo = rawResearch.trim() === DEMO_RAW_RESEARCH.trim();
    if (wasDemo && nextValue.trim() && nextValue.trim() !== DEMO_RAW_RESEARCH.trim()) {
      resetDemoDefaultsOnCustomInput();
    }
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

    if (pipelineMode === 'local') {
      const localReport = parseMarkdownLocally(rawResearch, effectiveManifesto, fallbackCover);
      const normalized = normalizeReportData(localReport, fallbackCover, {
        hasPartyManifesto: Boolean(effectiveManifesto.trim()),
      });
      setReport(normalized);
      const meterCount = normalized.items.filter(
        (item) => item.showConsensusMeter && item.consensusPercentage !== null,
      ).length;
      setStatusMessage(
        `Rapport lokaal opgebouwd (zonder API-key): ${normalized.items.length} standpunten, ${meterCount} datagebonden meter(s) en ${normalized.bibliography.length} bronnen.`,
      );
      return;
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
        modeUsed?: string;
        fallbackReason?: string;
      };

      let finalPayload: ParseResultPayload;
      if (startPayload.immediate && startPayload.report) {
        finalPayload = {
          report: startPayload.report,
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
      const meterCount = normalized.items.filter(
        (item) => item.showConsensusMeter && item.consensusPercentage !== null,
      ).length;

      if (finalPayload.modeUsed === 'local' && finalPayload.fallbackReason === 'no_api_key') {
        setStatusMessage(
          `Geen Gemini API-sleutel op server: rapport automatisch lokaal verwerkt (zonder AI) met ${normalized.items.length} standpunten, ${meterCount} datagebonden meter(s) en ${normalized.bibliography.length} bronnen.`,
        );
      } else {
        setStatusMessage(
          `Rapport verwerkt (${pipelineMode === 'multipass' ? '3-pass de-AI-ficatie' : 'directe extractie'}): ${normalized.items.length} standpunten, ${meterCount} datagebonden meter(s) en ${normalized.bibliography.length} APA-bronnen.`,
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

  const handleImportPdfFile = async (file: File) => {
    setErrorMessage(null);
    setStatusMessage(null);

    const mimeType = resolveImportMimeType(file.name, file.type);
    if (!mimeType) {
      setErrorMessage(
        'Niet-ondersteund bestandstype. Kies een .pdf-bestand of een afbeelding (.png, .jpg, .webp) van uw statistieken.',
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
    window.print();
  };

  const handleLoadDemo = () => {
    setRawResearch(DEMO_RAW_RESEARCH);
    setPartyManifesto(DEMO_PARTY_MANIFESTO);
    setReport(DEMO_REPORT_DATA);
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
            onImportFile={handleImportPdfFile}
            isGenerating={isGenerating}
            isExtractingPdf={isExtractingPdf}
            errorMessage={errorMessage}
            statusMessage={statusMessage}
            integrityCheck={integrityCheck}
            onLoadDemo={handleLoadDemo}
            onClearInputs={handleClearInputs}
          />
        )}

        <A4Preview report={report} zoom={zoom} />
      </div>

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
