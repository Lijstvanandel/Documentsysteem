import assert from 'node:assert/strict';
import test from 'node:test';
import { DEMO_REPORT_DATA } from '../data/demoReport';
import {
  buildOslAuthorizeUrl,
  buildOslLogoutUrl,
  computePkceS256Challenge,
  createPkcePair,
  normalizeOslUserClaims,
  OSL_SSO_ISSUER,
  OSL_SSO_SCOPE,
  serializeReportDatasetToCsv,
} from './oslSso';

test('computePkceS256Challenge produces RFC 7636 S256 base64url challenge', async () => {
  const rfcVerifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const challenge = await computePkceS256Challenge(rfcVerifier);
  assert.equal(challenge, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

test('createPkcePair and buildOslAuthorizeUrl generate valid OSL SSO PKCE S256 URLs for standalone and web_message embed modes', async () => {
  const pkce = await createPkcePair();
  assert.ok(pkce.codeVerifier.length >= 40);
  assert.ok(pkce.codeChallenge.length >= 40);
  assert.ok(pkce.state.length >= 24);

  const standaloneUrl = buildOslAuthorizeUrl({
    clientId: 'rapportage-studio',
    redirectUri: 'https://rapportage.onafhankelijksteenwijkerland.nl/sso/callback',
    state: pkce.state,
    codeChallenge: pkce.codeChallenge,
    useWebMessageMode: false,
  });

  const parsedStandalone = new URL(standaloneUrl);
  assert.equal(parsedStandalone.origin, OSL_SSO_ISSUER);
  assert.equal(parsedStandalone.pathname, '/authorize');
  assert.equal(parsedStandalone.searchParams.get('response_type'), 'code');
  assert.equal(parsedStandalone.searchParams.get('client_id'), 'rapportage-studio');
  assert.equal(parsedStandalone.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(parsedStandalone.searchParams.get('code_challenge'), pkce.codeChallenge);
  assert.equal(parsedStandalone.searchParams.get('state'), pkce.state);
  assert.equal(parsedStandalone.searchParams.get('scope'), OSL_SSO_SCOPE);
  assert.equal(parsedStandalone.searchParams.get('response_mode'), null);

  const embedUrl = buildOslAuthorizeUrl({
    clientId: 'rapportage-studio',
    redirectUri: 'https://rapportage.onafhankelijksteenwijkerland.nl/sso/callback',
    state: pkce.state,
    codeChallenge: pkce.codeChallenge,
    useWebMessageMode: true,
  });
  const parsedEmbed = new URL(embedUrl);
  assert.equal(parsedEmbed.searchParams.get('response_mode'), 'web_message');

  const logoutUrl = buildOslLogoutUrl({
    redirectUri: 'https://rapportage.onafhankelijksteenwijkerland.nl/',
  });
  assert.equal(
    logoutUrl,
    'https://onafhankelijksteenwijkerland.nl/sso/logout?redirect_uri=https%3A%2F%2Frapportage.onafhankelijksteenwijkerland.nl%2F',
  );
});

test('normalizeOslUserClaims extracts OSL token claims and export scopes', () => {
  const claims = normalizeOslUserClaims({
    sub: 'user-42',
    id: 42,
    username: 'sammy',
    email: 'sammy@onafhankelijksteenwijkerland.nl',
    name: 'Sammy van Andel',
    role: 'fractievoorzitter',
    is_member: true,
    membership_state: 'active',
    scopes: ['openid', 'profile', 'email', 'export:csv', 'export:json'],
  });

  assert.equal(claims.sub, 'user-42');
  assert.equal(claims.name, 'Sammy van Andel');
  assert.equal(claims.is_member, true);
  assert.ok(claims.scopes?.includes('export:csv'));
  assert.ok(claims.scopes?.includes('export:json'));
});

test('serializeReportDatasetToCsv serializes report tables into semicolon-separated CSV', () => {
  const csv = serializeReportDatasetToCsv(DEMO_REPORT_DATA);
  assert.ok(csv.includes('Sectie;Tabel;'));
  assert.ok(csv.split('\n').length >= 4);
});
