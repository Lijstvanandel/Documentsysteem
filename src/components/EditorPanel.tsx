import { useState, type Dispatch, type SetStateAction } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  Layers,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  IntegrityCheckResult,
  PageArchetype,
  ReportData,
  ReportItem,
  ReportMetadata,
} from '../types/report';
import { normalizeConsensusPercentage, normalizeReportData } from '../utils/reportHelpers';

interface EditorPanelProps {
  report: ReportData;
  onChangeReport: Dispatch<SetStateAction<ReportData>>;
  rawResearch: string;
  onChangeRawResearch: (value: string) => void;
  partyManifesto: string;
  onChangePartyManifesto: (value: string) => void;
  pipelineMode: 'multipass' | 'verbatim' | 'local';
  onChangePipelineMode: (mode: 'multipass' | 'verbatim' | 'local') => void;
  onGenerateReport: () => Promise<void>;
  onImportFile: (file: File) => Promise<void>;
  isGenerating: boolean;
  isExtractingPdf: boolean;
  errorMessage: string | null;
  statusMessage: string | null;
  integrityCheck: IntegrityCheckResult;
  onLoadDemo: () => void;
  onClearInputs: () => void;
}

export function EditorPanel({
  report,
  onChangeReport,
  rawResearch,
  onChangeRawResearch,
  partyManifesto,
  onChangePartyManifesto,
  pipelineMode,
  onChangePipelineMode,
  onGenerateReport,
  onImportFile,
  isGenerating,
  isExtractingPdf,
  errorMessage,
  statusMessage,
  integrityCheck,
  onLoadDemo,
  onClearInputs,
}: EditorPanelProps) {
  const [isDraggingFile, setIsDraggingFile] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'input' | 'refine'>('input');
  const [refineMode, setRefineMode] = useState<'form' | 'json'>('form');
  const [expandedItemIdx, setExpandedItemIdx] = useState<number>(0);
  const [jsonDraft, setJsonDraft] = useState<string>('');
  const [jsonError, setJsonError] = useState<string | null>(null);

  const updateCover = (field: keyof ReportMetadata, value: string) => {
    onChangeReport((prev) => ({
      ...prev,
      cover: { ...prev.cover, [field]: value },
    }));
  };

  const updateItem = (index: number, updater: (item: ReportItem) => ReportItem) => {
    onChangeReport((prev) => ({
      ...prev,
      items: prev.items.map((item, idx) => (idx === index ? updater(item) : item)),
    }));
  };

  const addItem = () => {
    const nextNum = `${report.items.length + 1}`;
    const newItem: ReportItem = {
      number: nextNum,
      title: 'Nieuw standpunt',
      archetype: 'A3_ANALYSIS_MARGIN',
      partyManifestoQuote: '',
      showConsensusMeter: false,
      consensusPercentage: null,
      consensusContext: '',
      proseParagraphs: ['Vul hier de kernanalyse voor Steenwijkerland in.'],
      analysisBullets: [],
      marginNotes: [],
      tables: [],
      evidenceQuotes: [],
      concreteAction: null,
    };
    onChangeReport((prev) => ({
      ...prev,
      items: [...prev.items, newItem],
    }));
    setExpandedItemIdx(report.items.length);
  };

  const removeItem = (index: number) => {
    onChangeReport((prev) => ({
      ...prev,
      items: prev.items.filter((_, idx) => idx !== index),
    }));
    setExpandedItemIdx((prev) => Math.max(0, prev - 1));
  };

  const openJsonEditor = () => {
    setJsonDraft(JSON.stringify(report, null, 2));
    setJsonError(null);
    setRefineMode('json');
  };

  const applyJsonDraft = () => {
    try {
      const parsed = JSON.parse(jsonDraft);
      const normalized = normalizeReportData(parsed);
      onChangeReport(normalized);
      setJsonError(null);
      setRefineMode('form');
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : 'Ongeldige JSON-syntaxis.');
    }
  };

  return (
    <aside
      aria-label="Invoer en redactie"
      className="print:hidden w-full lg:w-[450px] xl:w-[490px] shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-[#D9E2DD] flex flex-col lg:h-full overflow-hidden"
    >
      {/* Tab switcher */}
      <div className="px-4 pt-3 pb-2 border-b border-[#D9E2DD] bg-[#F8FAFC] flex items-center justify-between gap-2 shrink-0">
        <div role="tablist" aria-label="Redactiemodus" className="flex items-center gap-1 p-1 bg-[#E7EEEA] rounded-md">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'input'}
            onClick={() => setActiveTab('input')}
            className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
              activeTab === 'input'
                ? 'bg-white text-[#143627] shadow-xs'
                : 'text-slate-600 hover:text-[#143627]'
            }`}
          >
            1. Broninvoer &amp; AI
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'refine'}
            onClick={() => setActiveTab('refine')}
            className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
              activeTab === 'refine'
                ? 'bg-white text-[#143627] shadow-xs'
                : 'text-slate-600 hover:text-[#143627]'
            }`}
          >
            2. Redactie &amp; Bijstellen ({report.items.length})
          </button>
        </div>

        <button
          type="button"
          onClick={onLoadDemo}
          title="Voorbeeldtekst en demorapport laden"
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#143627] hover:bg-[#E7EEEA] rounded transition-colors whitespace-nowrap shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Voorbeeld</span>
        </button>
      </div>

      {/* Scrollable editor body */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-5">
        {activeTab === 'input' ? (
          <>
            {/* Metadata fields */}
            <section aria-labelledby="meta-heading" className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 id="meta-heading" className="text-xs font-bold text-[#143627]">
                  Rapportmetadata &amp; Colofon (Omslag)
                </h2>
                <span className="text-[11px] text-slate-500">Live op Pagina 1</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label htmlFor="meta-title" className="block text-xs font-medium text-slate-700 mb-1">
                    Hoofdtitel
                  </label>
                  <input
                    id="meta-title"
                    type="text"
                    value={report.cover.title}
                    onChange={(e) => updateCover('title', e.target.value)}
                    placeholder="bijv. Consensusanalyse 2022–2026"
                    className="w-full px-3 py-1.5 text-sm border border-[#D9E2DD] rounded-md bg-white focus:outline-none focus:border-[#143627] focus:ring-1 focus:ring-[#143627]"
                  />
                </div>

                <div>
                  <label htmlFor="meta-chapter" className="block text-xs font-medium text-slate-700 mb-1">
                    Hoofdstuk / Label
                  </label>
                  <input
                    id="meta-chapter"
                    type="text"
                    value={report.cover.chapterLabel}
                    onChange={(e) => updateCover('chapterLabel', e.target.value)}
                    placeholder="bijv. Hoofdstuk 10"
                    className="w-full px-3 py-1.5 text-xs border border-[#D9E2DD] rounded-md bg-white focus:outline-none focus:border-[#143627] focus:ring-1 focus:ring-[#143627]"
                  />
                </div>

                <div>
                  <label htmlFor="meta-dossier" className="block text-xs font-medium text-slate-700 mb-1">
                    Dossiercode
                  </label>
                  <input
                    id="meta-dossier"
                    type="text"
                    value={report.cover.dossierCode}
                    onChange={(e) => updateCover('dossierCode', e.target.value)}
                    placeholder="OS-2026-H10"
                    className="w-full px-3 py-1.5 text-xs font-mono border border-[#D9E2DD] rounded-md bg-white focus:outline-none focus:border-[#143627] focus:ring-1 focus:ring-[#143627]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="meta-subtitle" className="block text-xs font-medium text-slate-700 mb-1">
                    Ondertitel
                  </label>
                  <textarea
                    id="meta-subtitle"
                    rows={2}
                    value={report.cover.subtitle}
                    onChange={(e) => updateCover('subtitle', e.target.value)}
                    placeholder="Thema en afbakening van het onderzoek"
                    className="w-full px-3 py-1.5 text-xs leading-relaxed border border-[#D9E2DD] rounded-md bg-white focus:outline-none focus:border-[#143627] focus:ring-1 focus:ring-[#143627]"
                  />
                </div>

                <div>
                  <label htmlFor="meta-author" className="block text-xs font-medium text-slate-700 mb-1">
                    Auteur
                  </label>
                  <input
                    id="meta-author"
                    type="text"
                    value={report.cover.author}
                    onChange={(e) => updateCover('author', e.target.value)}
                    placeholder="Sammy van Andel"
                    className="w-full px-3 py-1.5 text-xs border border-[#D9E2DD] rounded-md bg-white focus:outline-none focus:border-[#143627] focus:ring-1 focus:ring-[#143627]"
                  />
                </div>

                <div>
                  <label htmlFor="meta-date" className="block text-xs font-medium text-slate-700 mb-1">
                    Plaats &amp; Datum
                  </label>
                  <input
                    id="meta-date"
                    type="text"
                    value={report.cover.locationDate}
                    onChange={(e) => updateCover('locationDate', e.target.value)}
                    placeholder="Oldemarkt, 29 november 2026"
                    className="w-full px-3 py-1.5 text-xs border border-[#D9E2DD] rounded-md bg-white focus:outline-none focus:border-[#143627] focus:ring-1 focus:ring-[#143627]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="meta-website" className="block text-xs font-medium text-slate-700 mb-1">
                    Website
                  </label>
                  <input
                    id="meta-website"
                    type="text"
                    value={report.cover.website}
                    onChange={(e) => updateCover('website', e.target.value)}
                    placeholder="Onafhankelijksteenwijkerland.nl"
                    className="w-full px-3 py-1.5 text-xs border border-[#D9E2DD] rounded-md bg-white focus:outline-none focus:border-[#143627] focus:ring-1 focus:ring-[#143627]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="meta-colofon" className="block text-xs font-medium text-slate-700 mb-1">
                    Colofon &amp; menselijke eindverantwoordelijkheid
                  </label>
                  <textarea
                    id="meta-colofon"
                    rows={3}
                    value={report.cover.colofon}
                    onChange={(e) => updateCover('colofon', e.target.value)}
                    className="w-full px-3 py-1.5 text-[11px] leading-relaxed border border-[#D9E2DD] rounded-md bg-white focus:outline-none focus:border-[#143627] focus:ring-1 focus:ring-[#143627]"
                  />
                </div>
              </div>
            </section>

            <hr className="border-[#E7EEEA]" />

            {/* Textarea 1: Raw Deep Research + PDF/Chart Import */}
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="raw-research-input" className="text-xs font-bold text-[#143627]">
                  Plak ruwe Gemini Deep Research output (Markdown)
                </label>
                {rawResearch && (
                  <button
                    type="button"
                    onClick={onClearInputs}
                    className="text-xs text-slate-500 hover:text-red-700 transition-colors"
                  >
                    Velden legen
                  </button>
                )}
              </div>

              {/* PDF / Visual Statistics Import Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingFile(true);
                }}
                onDragLeave={() => setIsDraggingFile(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingFile(false);
                  const droppedFile = e.dataTransfer.files?.[0];
                  if (droppedFile && !isExtractingPdf && !isGenerating) {
                    void onImportFile(droppedFile);
                  }
                }}
                className={`flex items-center justify-between gap-3 px-3 py-2.5 rounded-md border border-dashed transition-colors ${
                  isDraggingFile
                    ? 'border-[#EAB308] bg-amber-50/60'
                    : 'border-[#CBD8D1] bg-[#F2F6F4]'
                }`}
              >
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold text-[#143627]">
                    PDF of grafiek-afbeelding meenemen
                  </p>
                  <p className="text-[10.5px] text-slate-600 leading-snug">
                    Leest tekst, tabellen én visuele statistieken uit naar het tekstvak hieronder.
                  </p>
                </div>
                <label
                  htmlFor="pdf-import-input"
                  className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded border transition-colors whitespace-nowrap ${
                    isExtractingPdf || isGenerating
                      ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                      : 'bg-white text-[#143627] border-[#143627] hover:bg-[#E7EEEA] cursor-pointer'
                  }`}
                >
                  {isExtractingPdf ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#EAB308]" />
                      <span>Uitlezen...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-3.5 h-3.5 text-[#143627]" />
                      <span>PDF / foto kiezen</span>
                    </>
                  )}
                  <input
                    id="pdf-import-input"
                    type="file"
                    accept=".pdf,application/pdf,image/png,image/jpeg,image/webp"
                    disabled={isExtractingPdf || isGenerating}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) {
                        void onImportFile(file);
                      }
                    }}
                    className="sr-only"
                  />
                </label>
              </div>

              <textarea
                id="raw-research-input"
                rows={7}
                value={rawResearch}
                onChange={(e) => onChangeRawResearch(e.target.value)}
                placeholder="Plak hier de volledige ruwe onderzoekstekst met inleiding, genummerde standpunten, tabellen, letterlijke citaten, conclusie en APA-literatuurlijst..."
                className="w-full px-3 py-2 text-xs font-mono leading-relaxed border border-[#D9E2DD] rounded-md bg-[#F8FAFC] focus:bg-white focus:outline-none focus:border-[#143627] focus:ring-1 focus:ring-[#143627]"
              />
            </section>

            {/* Textarea 2: Optional Party Manifesto Quotes */}
            <section className="space-y-2">
              <label htmlFor="manifesto-input" className="block text-xs font-bold text-[#143627]">
                Plak bijbehorende verkiezingsprogramma-standpunten{' '}
                <span className="font-normal text-slate-500">(optioneel)</span>
              </label>
              <textarea
                id="manifesto-input"
                rows={4}
                value={partyManifesto}
                onChange={(e) => onChangePartyManifesto(e.target.value)}
                placeholder="Plak hier per nummer (bijv. 10.1: ...) het exacte partijstandpunt. Wordt in het cursieve gouden kader geplaatst."
                className="w-full px-3 py-2 text-xs leading-relaxed border border-[#D9E2DD] rounded-md bg-[#F8FAFC] focus:bg-white focus:outline-none focus:border-[#143627] focus:ring-1 focus:ring-[#143627]"
              />
            </section>

            {/* Pipeline mode selection */}
            <section className="space-y-1.5">
              <span className="block text-xs font-bold text-[#143627]">
                Conversiepijplijn
              </span>
              <div className="grid grid-cols-3 gap-1 p-1 bg-[#F2F6F4] border border-[#D9E2DD] rounded-md">
                <button
                  type="button"
                  onClick={() => onChangePipelineMode('multipass')}
                  className={`px-2 py-1.5 text-[11.5px] font-semibold rounded transition-colors ${
                    pipelineMode === 'multipass'
                      ? 'bg-white text-[#143627] shadow-xs'
                      : 'text-slate-600 hover:text-[#143627]'
                  }`}
                >
                  3-Pass (AI)
                </button>
                <button
                  type="button"
                  onClick={() => onChangePipelineMode('verbatim')}
                  className={`px-2 py-1.5 text-[11.5px] font-semibold rounded transition-colors ${
                    pipelineMode === 'verbatim'
                      ? 'bg-white text-[#143627] shadow-xs'
                      : 'text-slate-600 hover:text-[#143627]'
                  }`}
                >
                  Direct (AI)
                </button>
                <button
                  type="button"
                  onClick={() => onChangePipelineMode('local')}
                  className={`px-2 py-1.5 text-[11.5px] font-semibold rounded transition-colors ${
                    pipelineMode === 'local'
                      ? 'bg-white text-[#143627] shadow-xs'
                      : 'text-slate-600 hover:text-[#143627]'
                  }`}
                >
                  Lokaal (geen API)
                </button>
              </div>
              <p className="text-[11px] text-slate-500 leading-normal">
                {pipelineMode === 'local'
                  ? 'Zet Markdown, tabellen, citaten, partijstandpunten en literatuurlijst direct in de browser om — zonder Gemini API-sleutel.'
                  : pipelineMode === 'multipass'
                    ? 'Pass 1 vergrendelt cijfers/citaten/APA; Pass 2 verwijdert AI-clichés & verdeelt archetypen; Pass 3 verifieert typografie en getallen.'
                    : 'Zet de brontekst rechtstreeks zonder redactionele herschrijving over in het strakke A4-ontwerp.'}
              </p>
            </section>

            {/* Validation / API Error or Status */}
            {errorMessage && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-3 text-xs text-red-900 bg-red-50 border border-red-200 rounded-md"
              >
                <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
            )}

            {statusMessage && !errorMessage && (
              <div
                role="status"
                className="flex items-start gap-2 p-3 text-xs text-[#143627] bg-[#F2F6F4] border border-[#D9E2DD] rounded-md"
              >
                <FileText className="w-4 h-4 text-[#143627] shrink-0 mt-0.5" />
                <span>{statusMessage}</span>
              </div>
            )}

            {/* Primary AI Parse CTA */}
            <div className="pt-1">
              <button
                type="button"
                onClick={onGenerateReport}
                disabled={isGenerating || isExtractingPdf}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#143627] rounded-md hover:bg-[#0e281d] disabled:opacity-60 disabled:cursor-not-allowed transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#EAB308]"
              >
                {isGenerating ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-[#EAB308]" />
                    <span>Pijplijn draait (Gemini 2.5 Flash)...</span>
                  </>
                ) : (
                  <>
                    <Layers className="w-4 h-4 text-[#EAB308]" />
                    <span>Genereer Rapportstructuur</span>
                  </>
                )}
              </button>
            </div>
          </>
        ) : (
          /* Tab 2: Compact Form / JSON Refinement Editor + Deterministic Pass 3 Check */
          <div className="space-y-4">
            {/* Deterministic Pass 3 Check Summary */}
            <div
              className={`p-3 rounded-md border text-xs space-y-1 ${
                integrityCheck.blacklistHits.length > 0 ||
                integrityCheck.missingNumbers.length > 0
                  ? 'bg-amber-50 border-amber-300 text-amber-950'
                  : 'bg-[#F2F6F4] border-[#D9E2DD] text-[#143627]'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold">
                {integrityCheck.blacklistHits.length === 0 &&
                integrityCheck.missingNumbers.length === 0 ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                    <span>Pass 3 Controle: geen AI-clichés, brondata intact</span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span>Pass 3 Controle: redactionele aandachtspunten</span>
                  </>
                )}
              </div>
              {integrityCheck.blacklistHits.length > 0 && (
                <p className="text-[11px]">
                  Verboden AI-clichés gevonden:{' '}
                  <span className="font-mono font-semibold">
                    {integrityCheck.blacklistHits.join(', ')}
                  </span>
                </p>
              )}
              {integrityCheck.missingNumbers.length > 0 && (
                <p className="text-[11px]">
                  Getallen uit ruwe invoer nog niet in rapport:{' '}
                  <span className="font-mono font-semibold">
                    {integrityCheck.missingNumbers.slice(0, 8).join(', ')}
                  </span>
                </p>
              )}
              {integrityCheck.uniformBurstinessParagraphs > 0 && (
                <p className="text-[11px]">
                  {integrityCheck.uniformBurstinessParagraphs} alinea(&apos;s) met 5+ zinnen van gelijke lengte (overweeg kortere stootzinnen).
                </p>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 p-1 bg-[#F2F6F4] border border-[#D9E2DD] rounded-md">
                <button
                  type="button"
                  onClick={() => setRefineMode('form')}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                    refineMode === 'form' ? 'bg-white text-[#143627] shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Formulier-editor
                </button>
                <button
                  type="button"
                  onClick={openJsonEditor}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                    refineMode === 'json' ? 'bg-white text-[#143627] shadow-xs' : 'text-slate-600'
                  }`}
                >
                  JSON-editor
                </button>
              </div>

              {refineMode === 'form' && (
                <button
                  type="button"
                  onClick={addItem}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-[#143627] border border-[#143627] rounded-md hover:bg-[#F2F6F4] transition-colors whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Standpunt</span>
                </button>
              )}
            </div>

            {refineMode === 'json' ? (
              <div className="space-y-3">
                <label htmlFor="raw-json-editor" className="block text-xs font-medium text-slate-700">
                  Bewerk de volledige rapportstructuur als JSON
                </label>
                <textarea
                  id="raw-json-editor"
                  rows={20}
                  value={jsonDraft}
                  onChange={(e) => setJsonDraft(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono leading-relaxed border border-[#D9E2DD] rounded-md bg-[#F8FAFC] focus:bg-white focus:outline-none focus:border-[#143627]"
                />
                {jsonError && (
                  <p role="alert" className="text-xs text-red-700">
                    {jsonError}
                  </p>
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={applyJsonDraft}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#143627] rounded-md hover:bg-[#0e281d] transition-colors"
                  >
                    JSON toepassen op preview
                  </button>
                  <button
                    type="button"
                    onClick={() => setRefineMode('form')}
                    className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
                  >
                    Annuleren
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Introduction & Priorities quick edit */}
                <div className="border border-[#D9E2DD] rounded-md p-3 space-y-2.5 bg-[#F8FAFC]">
                  <h3 className="text-xs font-bold text-[#143627]">Inleiding &amp; Prioriteiten-kader (Pagina 2)</h3>
                  <div>
                    <label htmlFor="intro-subtitle" className="block text-[11px] font-medium text-slate-600 mb-1">
                      Subtitel inleiding
                    </label>
                    <input
                      id="intro-subtitle"
                      type="text"
                      value={report.introduction.subtitle}
                      onChange={(e) =>
                        onChangeReport((prev) => ({
                          ...prev,
                          introduction: { ...prev.introduction, subtitle: e.target.value },
                        }))
                      }
                      className="w-full px-2.5 py-1 text-xs border border-[#D9E2DD] rounded bg-white"
                    />
                  </div>
                  <div>
                    <label htmlFor="intro-priorities" className="block text-[11px] font-medium text-slate-600 mb-1">
                      Prioriteiten-box (max. 3 punten, 1 per regel)
                    </label>
                    <textarea
                      id="intro-priorities"
                      rows={3}
                      value={report.introduction.prioritiesBox.join('\n')}
                      onChange={(e) =>
                        onChangeReport((prev) => ({
                          ...prev,
                          introduction: {
                            ...prev.introduction,
                            prioritiesBox: e.target.value
                              .split('\n')
                              .map((l) => l.trim())
                              .filter(Boolean)
                              .slice(0, 3),
                          },
                        }))
                      }
                      className="w-full px-2.5 py-1.5 text-xs border border-[#D9E2DD] rounded bg-white leading-relaxed"
                    />
                  </div>
                  <div>
                    <label htmlFor="intro-paragraphs" className="block text-[11px] font-medium text-slate-600 mb-1">
                      Alinea&apos;s (gescheiden door lege regel)
                    </label>
                    <textarea
                      id="intro-paragraphs"
                      rows={4}
                      value={report.introduction.paragraphs.join('\n\n')}
                      onChange={(e) =>
                        onChangeReport((prev) => ({
                          ...prev,
                          introduction: {
                            ...prev.introduction,
                            paragraphs: e.target.value
                              .split(/\n\s*\n/)
                              .map((p) => p.trim())
                              .filter(Boolean),
                          },
                        }))
                      }
                      className="w-full px-2.5 py-1.5 text-xs border border-[#D9E2DD] rounded bg-white leading-relaxed"
                    />
                  </div>
                </div>

                {/* Items accordion */}
                <div className="space-y-2.5">
                  {report.items.map((item, idx) => {
                    const isOpen = expandedItemIdx === idx;
                    return (
                      <div key={`${item.number}-${idx}`} className="border border-[#D9E2DD] rounded-md bg-white overflow-hidden">
                        <div className="flex items-center justify-between gap-2 px-3 py-2 bg-[#F8FAFC]">
                          <button
                            type="button"
                            onClick={() => setExpandedItemIdx(isOpen ? -1 : idx)}
                            aria-expanded={isOpen}
                            className="flex items-center gap-2 text-left min-w-0 flex-1"
                          >
                            {isOpen ? (
                              <ChevronUp className="w-4 h-4 text-[#143627] shrink-0" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                            )}
                            <span className="text-xs font-bold text-[#A16207] font-mono tabular-nums shrink-0">
                              {item.number}
                            </span>
                            <span className="text-xs font-semibold text-[#143627] truncate">
                              {item.title}
                            </span>
                          </button>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                              {item.showConsensusMeter && item.consensusPercentage !== null
                                ? `${item.consensusPercentage}%`
                                : 'Geen meter'}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeItem(idx)}
                              aria-label={`Verwijder standpunt ${item.number}`}
                              className="p-1 text-slate-400 hover:text-red-700 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {isOpen && (
                          <div className="p-3 space-y-3 border-t border-[#E7EEEA]">
                            <div className="grid grid-cols-4 gap-2">
                              <div className="col-span-1">
                                <label
                                  htmlFor={`item-num-${idx}`}
                                  className="block text-[11px] font-medium text-slate-600 mb-1"
                                >
                                  Nr.
                                </label>
                                <input
                                  id={`item-num-${idx}`}
                                  type="text"
                                  value={item.number}
                                  onChange={(e) =>
                                    updateItem(idx, (prev) => ({ ...prev, number: e.target.value }))
                                  }
                                  className="w-full px-2 py-1 text-xs font-mono border border-[#D9E2DD] rounded"
                                />
                              </div>
                              <div className="col-span-3">
                                <label
                                  htmlFor={`item-title-${idx}`}
                                  className="block text-[11px] font-medium text-slate-600 mb-1"
                                >
                                  Titel (Layer-Cake kop)
                                </label>
                                <input
                                  id={`item-title-${idx}`}
                                  type="text"
                                  value={item.title}
                                  onChange={(e) =>
                                    updateItem(idx, (prev) => ({ ...prev, title: e.target.value }))
                                  }
                                  className="w-full px-2 py-1 text-xs border border-[#D9E2DD] rounded"
                                />
                              </div>
                            </div>

                            <div>
                              <label
                                htmlFor={`item-archetype-${idx}`}
                                className="block text-[11px] font-medium text-slate-600 mb-1"
                              >
                                Pagina-archetype
                              </label>
                              <select
                                id={`item-archetype-${idx}`}
                                value={item.archetype}
                                onChange={(e) =>
                                  updateItem(idx, (prev) => ({
                                    ...prev,
                                    archetype: e.target.value as PageArchetype,
                                  }))
                                }
                                className="w-full px-2 py-1 text-xs border border-[#D9E2DD] rounded bg-white"
                              >
                                <option value="A3_ANALYSIS_MARGIN">A3: Analyse met margekolom (114mm + 50mm)</option>
                                <option value="A4_DATA_EVIDENCE">A4: Data- en bewijsvoering (172mm tabel)</option>
                                <option value="A5_DECISION_ACTION">A5: Bestuurlijk besluit &amp; Actie-kader</option>
                              </select>
                            </div>

                            {/* Conditional Consensus / Impact Meter */}
                            <div className="p-2.5 bg-[#F2F6F4] rounded border border-[#D9E2DD] space-y-2">
                              <label className="flex items-center justify-between gap-2 cursor-pointer">
                                <span className="text-[11px] font-semibold text-[#143627]">
                                  Toon datagebonden consensusmeter op dit punt
                                </span>
                                <input
                                  type="checkbox"
                                  checked={item.showConsensusMeter}
                                  onChange={(e) =>
                                    updateItem(idx, (prev) => ({
                                      ...prev,
                                      showConsensusMeter: e.target.checked,
                                      consensusPercentage:
                                        e.target.checked && prev.consensusPercentage === null
                                          ? 50
                                          : prev.consensusPercentage,
                                    }))
                                  }
                                  className="rounded border-slate-300 text-[#143627]"
                                />
                              </label>

                              {item.showConsensusMeter && (
                                <>
                                  <div className="flex items-center gap-2">
                                    <input
                                      aria-label={`Consensus schuifregelaar voor ${item.title}`}
                                      type="range"
                                      min={0}
                                      max={100}
                                      value={item.consensusPercentage ?? 0}
                                      onChange={(e) =>
                                        updateItem(idx, (prev) => ({
                                          ...prev,
                                          consensusPercentage: normalizeConsensusPercentage(e.target.value),
                                        }))
                                      }
                                      className="flex-1 accent-[#143627]"
                                    />
                                    <input
                                      aria-label={`Consensuspercentage voor ${item.title}`}
                                      type="number"
                                      min={0}
                                      max={100}
                                      value={item.consensusPercentage ?? 0}
                                      onChange={(e) =>
                                        updateItem(idx, (prev) => ({
                                          ...prev,
                                          consensusPercentage: normalizeConsensusPercentage(e.target.value),
                                        }))
                                      }
                                      className="w-16 px-2 py-1 text-xs font-mono text-right border border-[#D9E2DD] rounded bg-white tabular-nums"
                                    />
                                  </div>
                                  <div>
                                    <label
                                      htmlFor={`item-context-${idx}`}
                                      className="block text-[11px] font-medium text-slate-600 mb-1"
                                    >
                                      Bronverhouding / duiding
                                    </label>
                                    <input
                                      id={`item-context-${idx}`}
                                      type="text"
                                      value={item.consensusContext}
                                      onChange={(e) =>
                                        updateItem(idx, (prev) => ({
                                          ...prev,
                                          consensusContext: e.target.value,
                                        }))
                                      }
                                      className="w-full px-2 py-1 text-xs border border-[#D9E2DD] rounded bg-white"
                                    />
                                  </div>
                                </>
                              )}
                            </div>

                            {/* Party Manifesto Quote */}
                            <div>
                              <label
                                htmlFor={`item-manifesto-${idx}`}
                                className="block text-[11px] font-medium text-slate-600 mb-1"
                              >
                                Partijstandpunt (cursief gouden kader)
                              </label>
                              <textarea
                                id={`item-manifesto-${idx}`}
                                rows={2}
                                value={item.partyManifestoQuote}
                                onChange={(e) =>
                                  updateItem(idx, (prev) => ({
                                    ...prev,
                                    partyManifestoQuote: e.target.value,
                                  }))
                                }
                                placeholder="Laat leeg om het gouden kader te verbergen"
                                className="w-full px-2 py-1.5 text-xs border border-[#D9E2DD] rounded leading-relaxed"
                              />
                            </div>

                            {/* Lopende analyseproza */}
                            <div>
                              <label
                                htmlFor={`item-prose-${idx}`}
                                className="block text-[11px] font-medium text-slate-600 mb-1"
                              >
                                Analyseproza (hoofdkolom, alinea&apos;s scheiden met lege regel)
                              </label>
                              <textarea
                                id={`item-prose-${idx}`}
                                rows={4}
                                value={item.proseParagraphs.join('\n\n')}
                                onChange={(e) =>
                                  updateItem(idx, (prev) => ({
                                    ...prev,
                                    proseParagraphs: e.target.value
                                      .split(/\n\s*\n/)
                                      .map((p) => p.trim())
                                      .filter(Boolean),
                                  }))
                                }
                                className="w-full px-2 py-1.5 text-xs border border-[#D9E2DD] rounded leading-relaxed"
                              />
                            </div>

                            {/* Marge-annotaties & Pull-quotes */}
                            {item.marginNotes.length > 0 && (
                              <div className="space-y-1.5">
                                <span className="block text-[11px] font-semibold text-[#143627]">
                                  Margekolom (50 mm zijnoten / pull-quotes)
                                </span>
                                {item.marginNotes.map((note, mIdx) => (
                                  <div key={mIdx} className="flex gap-1.5">
                                    <select
                                      aria-label={`Type marge-annotatie ${mIdx + 1}`}
                                      value={note.kind}
                                      onChange={(e) =>
                                        updateItem(idx, (prev) => ({
                                          ...prev,
                                          marginNotes: prev.marginNotes.map((entry, i) =>
                                            i === mIdx
                                              ? {
                                                  ...entry,
                                                  kind: e.target.value as 'quote' | 'apa' | 'begrip',
                                                }
                                              : entry,
                                          ),
                                        }))
                                      }
                                      className="px-1.5 py-1 text-[11px] border border-[#D9E2DD] rounded bg-[#F8FAFC]"
                                    >
                                      <option value="quote">Quote</option>
                                      <option value="apa">APA</option>
                                      <option value="begrip">Begrip</option>
                                    </select>
                                    <input
                                      aria-label={`Tekst marge-annotatie ${mIdx + 1}`}
                                      type="text"
                                      value={note.text}
                                      onChange={(e) =>
                                        updateItem(idx, (prev) => ({
                                          ...prev,
                                          marginNotes: prev.marginNotes.map((entry, i) =>
                                            i === mIdx ? { ...entry, text: e.target.value } : entry,
                                          ),
                                        }))
                                      }
                                      className="flex-1 px-2 py-1 text-xs border border-[#D9E2DD] rounded"
                                    />
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* Evidence quotes quick edit */}
                            {item.evidenceQuotes.length > 0 && (
                              <div className="space-y-2">
                                <span className="block text-[11px] font-semibold text-[#143627]">
                                  Citaten &amp; APA-verwijzingen
                                </span>
                                {item.evidenceQuotes.map((eq, qIdx) => (
                                  <div key={qIdx} className="p-2 bg-[#F8FAFC] border border-[#E7EEEA] rounded space-y-1.5">
                                    <textarea
                                      aria-label={`Citaat ${qIdx + 1}`}
                                      rows={2}
                                      value={eq.quote}
                                      onChange={(e) =>
                                        updateItem(idx, (prev) => ({
                                          ...prev,
                                          evidenceQuotes: prev.evidenceQuotes.map((entry, i) =>
                                            i === qIdx ? { ...entry, quote: e.target.value } : entry,
                                          ),
                                        }))
                                      }
                                      className="w-full px-2 py-1 text-xs border border-[#D9E2DD] rounded bg-white"
                                    />
                                    <input
                                      aria-label={`APA-verwijzing ${qIdx + 1}`}
                                      type="text"
                                      value={eq.apaCitation}
                                      onChange={(e) =>
                                        updateItem(idx, (prev) => ({
                                          ...prev,
                                          evidenceQuotes: prev.evidenceQuotes.map((entry, i) =>
                                            i === qIdx ? { ...entry, apaCitation: e.target.value } : entry,
                                          ),
                                        }))
                                      }
                                      className="w-full px-2 py-1 text-[11px] border border-[#D9E2DD] rounded bg-white text-slate-600"
                                    />
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Conclusion & Action box quick edit */}
                <div className="border border-[#D9E2DD] rounded-md p-3 space-y-2 bg-[#F8FAFC]">
                  <h3 className="text-xs font-bold text-[#143627]">Conclusie &amp; Actiekader</h3>
                  <textarea
                    aria-label="Conclusie alinea's"
                    rows={4}
                    value={report.conclusion.paragraphs.join('\n\n')}
                    onChange={(e) =>
                      onChangeReport((prev) => ({
                        ...prev,
                        conclusion: {
                          ...prev.conclusion,
                          paragraphs: e.target.value
                            .split(/\n\s*\n/)
                            .map((p) => p.trim())
                            .filter(Boolean),
                        },
                      }))
                    }
                    className="w-full px-2.5 py-1.5 text-xs border border-[#D9E2DD] rounded bg-white leading-relaxed"
                  />
                  {report.conclusion.concreteAction && (
                    <div className="space-y-1.5 pt-1">
                      <input
                        aria-label="Raadsinstrument conclusie"
                        type="text"
                        value={report.conclusion.concreteAction.proposedInstrument}
                        onChange={(e) =>
                          onChangeReport((prev) => ({
                            ...prev,
                            conclusion: {
                              ...prev.conclusion,
                              concreteAction: prev.conclusion.concreteAction
                                ? {
                                    ...prev.conclusion.concreteAction,
                                    proposedInstrument: e.target.value,
                                  }
                                : null,
                            },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs border border-[#D9E2DD] rounded bg-white"
                      />
                      <input
                        aria-label="Actiekop conclusie"
                        type="text"
                        value={report.conclusion.concreteAction.headline}
                        onChange={(e) =>
                          onChangeReport((prev) => ({
                            ...prev,
                            conclusion: {
                              ...prev.conclusion,
                              concreteAction: prev.conclusion.concreteAction
                                ? {
                                    ...prev.conclusion.concreteAction,
                                    headline: e.target.value,
                                  }
                                : null,
                            },
                          }))
                        }
                        className="w-full px-2 py-1 text-xs font-semibold border border-[#D9E2DD] rounded bg-white"
                      />
                    </div>
                  )}
                </div>

                {/* Bibliography quick edit */}
                <div className="border border-[#D9E2DD] rounded-md p-3 space-y-2 bg-[#F8FAFC]">
                  <h3 className="text-xs font-bold text-[#143627]">Literatuurlijst (1 APA-bron per regel)</h3>
                  <textarea
                    aria-label="Literatuurlijst APA-bronnen"
                    rows={4}
                    value={report.bibliography.join('\n')}
                    onChange={(e) =>
                      onChangeReport((prev) => ({
                        ...prev,
                        bibliography: e.target.value
                          .split('\n')
                          .map((line) => line.trim())
                          .filter(Boolean),
                      }))
                    }
                    className="w-full px-2.5 py-1.5 text-xs border border-[#D9E2DD] rounded bg-white leading-relaxed"
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
