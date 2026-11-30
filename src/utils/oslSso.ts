import type { ReportData } from '../types/report';

export const OSL_SSO_ISSUER = 'https://onafhankelijksteenwijkerland.nl';
export const OSL_SSO_DEFAULT_CLIENT_ID = 'rapportage-studio';
export const OSL_SSO_SCOPE = 'openid profile email export:csv export:json';

export interface OslSsoUserClaims {
  sub: string;
  id?: string | number;
  username?: string;
  email?: string;
  name?: string;
  role?: string;
  is_member?: boolean;
  membership_state?: string;
  scope?: string;
  scopes?: string[];
}

export interface OslSsoTokenResponse {
  access_token: string;
  token_type: string;
  expires_in?: number;
  id_token?: string;
  refresh_token?: string;
  scope?: string;
  user?: Partial<OslSsoUserClaims>;
}

export type PendingExportAction = 'csv' | 'json' | 'html' | 'pdf' | null;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generateRandomUrlSafeString(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLength; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return toBase64Url(bytes);
}

export async function computePkceS256Challenge(codeVerifier: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(codeVerifier);
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
    return toBase64Url(new Uint8Array(digest));
  }
  const nodeCrypto = await import('crypto');
  const hash = nodeCrypto.createHash('sha256').update(data).digest();
  return toBase64Url(new Uint8Array(hash));
}

export async function createPkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
  state: string;
}> {
  const codeVerifier = generateRandomUrlSafeString(32);
  const codeChallenge = await computePkceS256Challenge(codeVerifier);
  const state = generateRandomUrlSafeString(24);
  return { codeVerifier, codeChallenge, state };
}

export function isEmbeddedContext(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('embed') === 'true') return true;
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function buildOslAuthorizeUrl(params: {
  issuer?: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scope?: string;
  useWebMessageMode?: boolean;
}): string {
  const baseIssuer = (params.issuer || OSL_SSO_ISSUER).replace(/\/+$/, '');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
    scope: params.scope || OSL_SSO_SCOPE,
  });
  if (params.useWebMessageMode) {
    query.set('response_mode', 'web_message');
  }
  return `${baseIssuer}/authorize?${query.toString()}`;
}

export function buildOslLogoutUrl(params: {
  issuer?: string;
  redirectUri: string;
}): string {
  const baseIssuer = (params.issuer || OSL_SSO_ISSUER).replace(/\/+$/, '');
  const query = new URLSearchParams({
    redirect_uri: params.redirectUri,
  });
  return `${baseIssuer}/sso/logout?${query.toString()}`;
}

export function decodeJwtPayloadUnsafe(token: string): Record<string, unknown> | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const jsonStr =
      typeof atob === 'function'
        ? decodeURIComponent(
            Array.from(atob(padded))
              .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
              .join(''),
          )
        : Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(jsonStr);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function normalizeOslUserClaims(
  raw: Record<string, unknown> | null | undefined,
  fallbackUser?: Partial<OslSsoUserClaims> | null,
): OslSsoUserClaims {
  const src = { ...(fallbackUser ?? {}), ...(raw ?? {}) } as Record<string, unknown>;
  const scopeStr =
    typeof src.scope === 'string'
      ? src.scope
      : Array.isArray(src.scopes)
        ? src.scopes.filter((s): s is string => typeof s === 'string').join(' ')
        : OSL_SSO_SCOPE;
  const scopesList = Array.isArray(src.scopes)
    ? src.scopes.filter((s): s is string => typeof s === 'string')
    : scopeStr
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);

  return {
    sub: String(src.sub ?? src.id ?? src.email ?? src.username ?? 'osl-user'),
    id:
      typeof src.id === 'string' || typeof src.id === 'number'
        ? src.id
        : undefined,
    username: typeof src.username === 'string' ? src.username : undefined,
    email: typeof src.email === 'string' ? src.email : undefined,
    name:
      typeof src.name === 'string'
        ? src.name
        : typeof src.username === 'string'
          ? src.username
          : typeof src.email === 'string'
            ? src.email
            : 'OSL Gebruiker',
    role: typeof src.role === 'string' ? src.role : 'member',
    is_member: typeof src.is_member === 'boolean' ? src.is_member : true,
    membership_state:
      typeof src.membership_state === 'string' ? src.membership_state : 'active',
    scope: scopeStr,
    scopes: scopesList,
  };
}

function escapeCsvField(value: string): string {
  const cleaned = String(value ?? '')
    .replace(/\r\n/g, ' ')
    .replace(/\n/g, ' ')
    .trim();
  if (/[;"\n\r]/.test(cleaned)) {
    return `"${cleaned.replace(/"/g, '""')}"`;
  }
  return cleaned;
}

/**
 * Serializes all report tables (or section overview rows when no tables exist)
 * into a semicolon-delimited UTF-8 CSV dataset ready for Excel / beleidsanalyse.
 */
export function serializeReportDatasetToCsv(report: ReportData): string {
  const lines: string[] = [];
  let exportedTableRows = 0;

  for (const item of report.items) {
    for (let tIdx = 0; tIdx < item.tables.length; tIdx++) {
      const table = item.tables[tIdx];
      const sectionLabel = `${item.number} ${item.title}`.trim();
      const tableCaption = table.caption || `Tabel ${tIdx + 1}`;
      const headerRow = [
        'Sectie',
        'Tabel',
        ...table.headers.map((h) => h.replace(/\*\*/g, '').trim()),
      ];
      lines.push(headerRow.map(escapeCsvField).join(';'));

      for (const row of table.rows) {
        const csvRow = [
          sectionLabel,
          tableCaption,
          ...table.headers.map((_h, cIdx) => (row[cIdx] ?? '').replace(/\*\*/g, '').trim()),
        ];
        lines.push(csvRow.map(escapeCsvField).join(';'));
        exportedTableRows++;
      }
      lines.push('');
    }
  }

  if (exportedTableRows === 0) {
    lines.push(
      ['Hoofdstuk', 'Titel', 'Archetype', 'Consensus_%', 'Alineas', 'Kernpunten']
        .map(escapeCsvField)
        .join(';'),
    );
    for (const item of report.items) {
      lines.push(
        [
          item.number,
          item.title,
          item.archetype,
          item.consensusPercentage !== null ? String(item.consensusPercentage) : '',
          String(item.proseParagraphs.length),
          String(item.analysisBullets.length),
        ]
          .map(escapeCsvField)
          .join(';'),
      );
    }
  }

  return lines.join('\n').trim() + '\n';
}
