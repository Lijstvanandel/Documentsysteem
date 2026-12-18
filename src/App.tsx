import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { A4Preview } from './components/A4Preview';
import { EditorPanel } from './components/EditorPanel';
import { OslSsoLoginGate } from './components/OslSsoLoginGate';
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
import {
  buildOslAuthorizeUrl,
  buildOslLogoutUrl,
  clearPendingPkceFlow,
  createPkcePair,
  decodeJwtPayloadUnsafe,
  exchangeOslAuthorizationCode,
  isEmbeddedContext,
  normalizeOslUserClaims,
  OSL_SSO_DEFAULT_CLIENT_ID,
  OSL_SSO_ISSUER,
  OSL_SSO_SCOPE,
  readPendingPkceFlow,
  refreshOslAccessToken,
  resolveOslRedirectUri,
  revokeOslSession,
  savePendingPkceFlow,
  type OslSsoUserClaims,
  type PendingExportAction,
} from './utils/oslSso';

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
  const [isExportingDataset, setIsExportingDataset] = useState<'csv' | 'json' | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [copiedHtml, setCopiedHtml] = useState<boolean>(false);
  const [htmlFallbackModal, setHtmlFallbackModal] = useState<string | null>(null);
  const [exportConfirmOpen, setExportConfirmOpen] = useState<boolean>(false);
  const [auditMeta, setAuditMeta] = useState<PipelineAuditMetadata | null>(null);
  const [paginationSync, setPaginationSync] = useState<
    { totalPages: number; overflowDetected: boolean } | undefined
  >(undefined);

  // Centrale OSL SSO state (Bearer & refresh tokens kept strictly in React memory)
  const [ssoAccessToken, setSsoAccessToken] = useState<string | null>(null);
  const [ssoUser, setSsoUser] = useState<OslSsoUserClaims | null>(null);
  const [ssoIssuer, setSsoIssuer] = useState<string>(OSL_SSO_ISSUER);
  const [ssoClientId, setSsoClientId] = useState<string>(OSL_SSO_DEFAULT_CLIENT_ID);
  const [ssoRedirectUri, setSsoRedirectUri] = useState<string>(() => resolveOslRedirectUri());
  const [isSsoLoggingIn, setIsSsoLoggingIn] = useState<boolean>(false);
  const [ssoErrorMessage, setSsoErrorMessage] = useState<string | null>(null);

  const ssoRefreshTokenRef = useRef<string | null>(null);
  const popupRef = useRef<Window | null>(null);
  const popupPollTimerRef = useRef<number | null>(null);
  const handledUrlCallbackRef = useRef<boolean>(false);
  const pendingExportAfterAuthRef = useRef<PendingExportAction>(null);

  const stopPopupPolling = useCallback(() => {
    if (popupPollTimerRef.current !== null) {
      window.clearInterval(popupPollTimerRef.current);
      popupPollTimerRef.current = null;
    }
  }, []);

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

  const getAuthHeaders = useCallback(
    (extraHeaders?: Record<string, string>, tokenOverride?: string): Record<string, string> => {
      const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
      const token = tokenOverride ?? ssoAccessToken;
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      return headers;
    },
    [ssoAccessToken],
  );

  const applyTokenResponse = useCallback(
    (data: {
      access_token: string;
      refresh_token?: string;
      scope?: string;
      user?: Partial<OslSsoUserClaims>;
    }) => {
      const jwtClaims = decodeJwtPayloadUnsafe(data.access_token);
      const mergedRaw: Record<string, unknown> = {
        ...(jwtClaims ?? {}),
        ...(typeof data.scope === 'string' ? { scope: data.scope } : {}),
        ...(data.user && typeof data.user === 'object' ? data.user : {}),
      };
      const claims = normalizeOslUserClaims(mergedRaw);
      setSsoAccessToken(data.access_token);
      setSsoUser(claims);
      if (typeof data.refresh_token === 'string' && data.refresh_token.trim()) {
        ssoRefreshTokenRef.current = data.refresh_token.trim();
      }
      setSsoErrorMessage(null);
      return claims;
    },
    [],
  );

  const tryRefreshOslSession = useCallback(async (): Promise<string | null> => {
    const refreshToken = ssoRefreshTokenRef.current;
    if (!refreshToken) return null;
    try {
      const refreshed = await refreshOslAccessToken({
        refreshToken,
        clientId: ssoClientId || OSL_SSO_DEFAULT_CLIENT_ID,
        issuer: ssoIssuer,
      });
      applyTokenResponse(refreshed);
      return refreshed.access_token;
    } catch {
      ssoRefreshTokenRef.current = null;
      return null;
    }
  }, [applyTokenResponse, ssoClientId, ssoIssuer]);

  const exchangeAuthorizationCode = useCallback(
    async (params: {
      code: string;
      state: string;
    }) => {
      const activeFlow = readPendingPkceFlow();
      if (!activeFlow) {
        setSsoErrorMessage(
          'PKCE-sessie ontbreekt of is verlopen. Klik opnieuw op "Inloggen met OSL SSO-account".',
        );
        setIsSsoLoggingIn(false);
        return;
      }

      if (params.state !== activeFlow.state) {
        clearPendingPkceFlow();
        setSsoErrorMessage(
          'Ongeldige OAuth state-parameter ontvangen. Start het inloggen opnieuw.',
        );
        setIsSsoLoggingIn(false);
        return;
      }

      // Single-use PKCE handshake consumption before exchanging code
      clearPendingPkceFlow();
      setIsSsoLoggingIn(true);
      setSsoErrorMessage(null);

      try {
        const tokenData = await exchangeOslAuthorizationCode({
          code: params.code,
          codeVerifier: activeFlow.codeVerifier,
          redirectUri: activeFlow.redirectUri || ssoRedirectUri,
          clientId: activeFlow.clientId || ssoClientId,
          issuer: ssoIssuer,
        });

        applyTokenResponse(tokenData);
        if (activeFlow.pendingAction) {
          pendingExportAfterAuthRef.current = activeFlow.pendingAction;
        }
      } catch (err) {
        setSsoErrorMessage(
          err instanceof Error
            ? err.message
            : 'Verbinding met OSL SSO token-endpoint mislukt.',
        );
      } finally {
        setIsSsoLoggingIn(false);
      }
    },
    [applyTokenResponse, ssoClientId, ssoIssuer, ssoRedirectUri],
  );

  // Load runtime OSL SSO config from server
  useEffect(() => {
    let mounted = true;
    fetch('/api/auth/config')
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          cfg: {
            issuer?: string;
            clientId?: string;
            redirectUri?: string;
            explicitRedirectUri?: boolean;
          } | null,
        ) => {
          if (!mounted || !cfg) return;
          if (cfg.issuer) setSsoIssuer(cfg.issuer);
          if (cfg.clientId) setSsoClientId(cfg.clientId);
          if (cfg.explicitRedirectUri && cfg.redirectUri) {
            setSsoRedirectUri(cfg.redirectUri);
          } else if (typeof window !== 'undefined' && window.location?.origin) {
            setSsoRedirectUri(resolveOslRedirectUri());
          } else if (cfg.redirectUri) {
            setSsoRedirectUri(cfg.redirectUri);
          }
        },
      )
      .catch(() => {
        // Keep client defaults
      });
    return () => {
      mounted = false;
    };
  }, []);

  // Process standalone redirect callback (?code=...&state=... on /sso/callback or /)
  useEffect(() => {
    if (handledUrlCallbackRef.current || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const ssoError = params.get('sso_error') || params.get('error');
    const ssoErrorDesc =
      params.get('sso_error_description') || params.get('error_description');

    if (!code && !ssoError) return;
    handledUrlCallbackRef.current = true;

    // Strip OAuth callback parameters from the browser address bar immediately
    const cleanParams = new URLSearchParams(window.location.search);
    for (const key of [
      'code',
      'state',
      'iss',
      'error',
      'error_description',
      'sso_error',
      'sso_error_description',
    ]) {
      cleanParams.delete(key);
    }
    const cleanPath = window.location.pathname.startsWith('/sso/callback')
      ? '/'
      : window.location.pathname;
    const cleanQuery = cleanParams.toString();
    window.history.replaceState({}, '', cleanQuery ? `${cleanPath}?${cleanQuery}` : cleanPath);

    if (ssoError) {
      clearPendingPkceFlow();
      setSsoErrorMessage(ssoErrorDesc || `OSL SSO fout: ${ssoError}`);
      setIsSsoLoggingIn(false);
      return;
    }

    if (code && state) {
      void exchangeAuthorizationCode({ code, state });
    }
  }, [exchangeAuthorizationCode]);

  // Listen for web_message / popup postMessage callback from https://onafhankelijksteenwijkerland.nl or own callback route
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const expectedIssuerOrigin = ssoIssuer.replace(/\/+$/, '');
      const ownOrigin = window.location.origin;
      if (event.origin !== expectedIssuerOrigin && event.origin !== ownOrigin) {
        return;
      }
      if (popupRef.current && event.source && event.source !== popupRef.current) {
        return;
      }

      const payload = event.data as {
        type?: string;
        code?: string;
        state?: string;
        iss?: string;
        error?: string;
        error_description?: string;
      } | null;

      if (!payload || payload.type !== 'osl-sso-callback') {
        return;
      }

      stopPopupPolling();
      if (popupRef.current && !popupRef.current.closed) {
        try {
          popupRef.current.close();
        } catch {
          // Ignore cross-origin close restrictions
        }
      }
      popupRef.current = null;

      if (payload.iss && payload.iss.replace(/\/+$/, '') !== expectedIssuerOrigin) {
        clearPendingPkceFlow();
        setSsoErrorMessage(`Onbekende OSL SSO issuer ontvangen (${payload.iss}).`);
        setIsSsoLoggingIn(false);
        return;
      }

      if (payload.error) {
        clearPendingPkceFlow();
        setSsoErrorMessage(
          payload.error_description || `OSL SSO fout: ${payload.error}`,
        );
        setIsSsoLoggingIn(false);
        return;
      }

      if (payload.code && payload.state) {
        void exchangeAuthorizationCode({
          code: payload.code,
          state: payload.state,
        });
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPopupPolling();
    };
  }, [exchangeAuthorizationCode, ssoIssuer, stopPopupPolling]);

  const startOslSsoLogin = useCallback(
    async (options?: {
      pendingAction?: PendingExportAction;
      clientIdOverride?: string;
      forcePopup?: boolean;
    }) => {
      setSsoErrorMessage(null);
      setIsSsoLoggingIn(true);
      try {
        const pkce = await createPkcePair();
        const activeClientId =
          options?.clientIdOverride?.trim() || ssoClientId || OSL_SSO_DEFAULT_CLIENT_ID;
        if (options?.clientIdOverride?.trim()) {
          setSsoClientId(activeClientId);
        }

        const redirectUri = ssoRedirectUri || resolveOslRedirectUri();
        if (!ssoRedirectUri) {
          setSsoRedirectUri(redirectUri);
        }
        savePendingPkceFlow({
          codeVerifier: pkce.codeVerifier,
          state: pkce.state,
          redirectUri,
          clientId: activeClientId,
          pendingAction: options?.pendingAction ?? null,
        });

        const usePopup = Boolean(options?.forcePopup || isEmbeddedContext());
        const authorizeUrl = buildOslAuthorizeUrl({
          issuer: ssoIssuer,
          clientId: activeClientId,
          redirectUri,
          state: pkce.state,
          codeChallenge: pkce.codeChallenge,
          scope: OSL_SSO_SCOPE,
          useWebMessageMode: usePopup,
        });

        if (!usePopup) {
          window.location.assign(authorizeUrl);
          return;
        }

        const popup = window.open(
          authorizeUrl,
          'osl_sso_popup',
          'width=560,height=720,menubar=no,toolbar=no,location=yes,status=no',
        );

        if (!popup) {
          clearPendingPkceFlow();
          setIsSsoLoggingIn(false);
          setSsoErrorMessage(
            'Het inlogvenster werd geblokkeerd door de browser. Sta pop-ups toe voor deze pagina en probeer het opnieuw.',
          );
          return;
        }

        popupRef.current = popup;
        stopPopupPolling();
        popupPollTimerRef.current = window.setInterval(() => {
          if (!popup.closed) return;
          stopPopupPolling();
          popupRef.current = null;
          setIsSsoLoggingIn(false);
        }, 500);
      } catch (err) {
        clearPendingPkceFlow();
        setIsSsoLoggingIn(false);
        setSsoErrorMessage(
          err instanceof Error
            ? `Kon PKCE S256 aanmelding niet voorbereiden: ${err.message}`
            : 'Kon OSL SSO niet starten.',
        );
      }
    },
    [ssoClientId, ssoIssuer, ssoRedirectUri, stopPopupPolling],
  );

  const handleSsoLogout = useCallback(async () => {
    const tokenToRevoke = ssoAccessToken;
    stopPopupPolling();
    popupRef.current = null;
    ssoRefreshTokenRef.current = null;
    clearPendingPkceFlow();
    setSsoAccessToken(null);
    setSsoUser(null);
    if (tokenToRevoke) {
      await revokeOslSession({
        accessToken: tokenToRevoke,
        issuer: ssoIssuer,
      });
    }
  }, [ssoAccessToken, ssoIssuer, stopPopupPolling]);

  const handleCentralSsoLogout = useCallback(async () => {
    await handleSsoLogout();
    if (typeof window === 'undefined') return;
    const returnUrl = `${window.location.origin}/`;
    const logoutUrl = buildOslLogoutUrl({
      issuer: ssoIssuer,
      redirectUri: returnUrl,
    });
    if (isEmbeddedContext()) {
      window.open(logoutUrl, 'osl_sso_logout', 'width=560,height=640,noopener');
    } else {
      window.location.assign(logoutUrl);
    }
  }, [handleSsoLogout, ssoIssuer]);

  const handleExportDataset = useCallback(
    async (format: 'csv' | 'json') => {
      setErrorMessage(null);
      setStatusMessage(null);

      if (!ssoAccessToken) {
        void startOslSsoLogin({ pendingAction: format });
        return;
      }

      setIsExportingDataset(format);
      try {
        let res = await fetch(`/api/export/${format}`, {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ report }),
        });

        if (res.status === 401) {
          const refreshedToken = await tryRefreshOslSession();
          if (refreshedToken) {
            res = await fetch(`/api/export/${format}`, {
              method: 'POST',
              headers: getAuthHeaders({ 'Content-Type': 'application/json' }, refreshedToken),
              body: JSON.stringify({ report }),
            });
          }
        }

        if (res.status === 401) {
          setSsoAccessToken(null);
          setSsoUser(null);
          void startOslSsoLogin({ pendingAction: format });
          return;
        }

        if (!res.ok) {
          const errText = await res.text();
          let errMsg = `Export naar .${format.toUpperCase()} geweigerd (HTTP ${res.status}).`;
          try {
            const parsed = JSON.parse(errText) as { error?: string };
            if (parsed.error) errMsg = parsed.error;
          } catch {
            // Keep default message
          }
          setErrorMessage(errMsg);
          return;
        }

        const blob = await res.blob();
        const slug = (report.cover.dossierCode || 'OS-2026-RAPPORT')
          .toLowerCase()
          .replace(/[^a-z0-9-_]+/g, '-');
        const fileName =
          format === 'csv' ? `${slug}-dataset.csv` : `${slug}-rapport.json`;

        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = fileName;
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);

        setStatusMessage(
          `Dataset succesvol geëxporteerd als ${fileName} (geverifieerd via OSL SSO Bearer token).`,
        );
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? `Fout tijdens .${format.toUpperCase()}-export: ${err.message}`
            : `Kon .${format.toUpperCase()}-export niet voltooien.`,
        );
      } finally {
        setIsExportingDataset(null);
      }
    },
    [getAuthHeaders, report, ssoAccessToken, startOslSsoLogin, tryRefreshOslSession],
  );

  // Resume pending export action right after OSL SSO callback completes
  useEffect(() => {
    if (!ssoAccessToken || !pendingExportAfterAuthRef.current) return;
    const action = pendingExportAfterAuthRef.current;
    pendingExportAfterAuthRef.current = null;
    if (action === 'csv' || action === 'json') {
      void handleExportDataset(action);
    } else if (action === 'pdf') {
      window.print();
    }
  }, [handleExportDataset, ssoAccessToken]);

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
        res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
          headers: getAuthHeaders(),
        });
        text = await res.text();
      } catch (networkErr) {
        consecutivePollFailures++;
        if (consecutivePollFailures >= 4) {
          throw networkErr;
        }
        continue;
      }

      if (res.status === 401) {
        setSsoAccessToken(null);
        setSsoUser(null);
        throw new Error('Uw OSL SSO-sessie is verlopen. Log opnieuw in.');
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

    throw new Error(
      'De verwerking duurde langer dan 15 minuten. Probeer het met een kleiner document of per hoofdstuk.',
    );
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
    const hasExplicitSourceTitle =
      Boolean(skeleton.cover.title.trim()) &&
      skeleton.cover.title !== 'Onderzoeksrapport';
    const effectiveCover: ReportData['cover'] = hasExplicitSourceTitle
      ? {
          ...fallbackCover,
          title: skeleton.cover.title,
          chapterLabel:
            skeleton.cover.chapterLabel &&
            skeleton.cover.chapterLabel !== 'Onderzoeksdossier'
              ? skeleton.cover.chapterLabel
              : fallbackCover.chapterLabel,
          subtitle:
            skeleton.cover.subtitle &&
            skeleton.cover.subtitle !== 'Onafhankelijk Steenwijkerland'
              ? skeleton.cover.subtitle
              : fallbackCover.subtitle,
        }
      : fallbackCover;
    const localReport = parseMarkdownLocally(sourceMarkdown, manifestoText, effectiveCover);
    const normalized = normalizeReportData(localReport, effectiveCover, {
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
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          rawResearch,
          partyManifesto: effectiveManifesto,
          metadata: fallbackCover,
          pipelineMode,
        }),
      });

      if (response.status === 401) {
        setSsoAccessToken(null);
        setSsoUser(null);
        return;
      }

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
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          rawResearch,
          report,
          pipelineMode,
        }),
      });
      if (response.status === 401) {
        setSsoAccessToken(null);
        setSsoUser(null);
        return;
      }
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
        const freshImportCover: ReportData['cover'] = {
          ...stripUntouchedDemoCover(report.cover, textContent),
          title: '',
          chapterLabel: '',
          subtitle: '',
        };
        const effectiveManifesto =
          partyManifesto.trim() === DEMO_PARTY_MANIFESTO.trim() ? '' : partyManifesto;
        resetDemoDefaultsOnCustomInput();
        setRawResearch(textContent);
        const finalLocal = buildLocalReportFromMarkdown(
          textContent,
          effectiveManifesto,
          freshImportCover,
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
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          fileName: file.name,
          mimeType,
          base64Data,
        }),
      });

      if (response.status === 401) {
        setSsoAccessToken(null);
        setSsoUser(null);
        return;
      }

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
    if (!ssoAccessToken) {
      void startOslSsoLogin({ pendingAction: 'html' });
      return;
    }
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
    if (!ssoAccessToken) {
      void startOslSsoLogin({ pendingAction: 'pdf' });
      return;
    }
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
      cover: {
        ...prev.cover,
        title: '',
        chapterLabel: '',
        subtitle: '',
        dossierCode: '',
      },
    }));
    setAuditMeta(null);
    setErrorMessage(null);
    setStatusMessage(null);
  };

  // Top-level OSL SSO authentication gate: requires login before accessing the Studio
  if (!ssoAccessToken || !ssoUser) {
    return (
      <OslSsoLoginGate
        clientId={ssoClientId}
        redirectUri={ssoRedirectUri}
        isLoggingIn={isSsoLoggingIn}
        errorMessage={ssoErrorMessage}
        onStartLogin={(opts) => {
          void startOslSsoLogin({
            clientIdOverride: opts?.clientIdOverride,
          });
        }}
      />
    );
  }

  return (
    <div className="min-h-screen lg:h-screen flex flex-col bg-[#F2F6F4] print-reset-layout">
      <StudioHeader
        zoom={zoom}
        onZoomChange={setZoom}
        showEditor={showEditor}
        onToggleEditor={() => setShowEditor((prev) => !prev)}
        onPrintPdf={handlePrintPdf}
        onCopyWebHtml={handleCopyWebHtml}
        onExportCsv={() => {
          void handleExportDataset('csv');
        }}
        onExportJson={() => {
          void handleExportDataset('json');
        }}
        isExportingDataset={isExportingDataset}
        copiedHtml={copiedHtml}
        qualityIssueCount={blockingIssuesCount}
        ssoUser={ssoUser}
        onLogout={() => {
          void handleSsoLogout();
        }}
        onCentralLogout={() => {
          void handleCentralSsoLogout();
        }}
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
                Zelfstandige Web-HTML (kopieer handmatig met Ctrl+C / Cmd+C)
              </h2>
              <button
                type="button"
                onClick={() => setHtmlFallbackModal(null)}
                className="px-2.5 py-1 text-xs font-semibold text-slate-700 bg-[#F2F6F4] rounded hover:bg-[#E2E8F0]"
              >
                Sluiten
              </button>
            </div>
            <textarea
              readOnly
              rows={12}
              value={htmlFallbackModal}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full p-2.5 text-xs font-mono border border-[#D9E2DD] rounded bg-[#F8FAFC] text-slate-800"
            />
          </div>
        </div>
      )}
    </div>
  );
}
