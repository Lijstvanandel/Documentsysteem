import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBurstiness,
  extractNumbersAndYears,
  findBlacklistMatches,
  normalizeTypography,
  verifyReportIntegrity,
} from './editorialPipeline';
import { normalizeReportData } from './reportHelpers';

test('normalizeTypography converts straight quotes and double hyphens cleanly', () => {
  assert.equal(
    normalizeTypography('De raad zegt "ja" op alinea\'s -- met gevolgen.'),
    'De raad zegt “ja” op alinea’s – met gevolgen.',
  );
});

test('findBlacklistMatches detects prohibited Dutch AI clichés', () => {
  const hits = findBlacklistMatches(
    'Bovendien is dit een stap in de goede richting. Het is cruciaal voor de kern.',
  );
  assert.ok(hits.includes('bovendien'));
  assert.ok(hits.includes('een stap in de goede richting'));
  assert.ok(hits.includes('cruciaal'));
  assert.equal(findBlacklistMatches('De lasten stijgen met 4,2% sinds 2024.').length, 0);
});

test('checkBurstiness flags 5 consecutive uniform sentences and passes varied cadence', () => {
  const uniform =
    'Dit beleid kost veel geld vandaag. De gemeente betaalt een hoge prijs. Alle dorpen merken dit direct weer. Elke bewoner voelt deze stijging meteen. De raad beslist hierover volgende week.';
  assert.equal(checkBurstiness(uniform).warning, true);

  const varied =
    'De lasten stijgen snel. Waar de gemeentelijke ramingen uitgaan van stabilisatie vanaf 2026, laten regiocijfers een toename van 4,2% zien. Dat wringt. In de praktijk drukt het tekort direct op de investeringsruimte voor dorpskernen.';
  assert.equal(checkBurstiness(varied).warning, false);
});

test('extractNumbersAndYears and verifyReportIntegrity catch missing source numbers', () => {
  const raw = 'In 2024 werd 1,8 miljoen vrijgemaakt met 83% steun van 24 zetels.';
  const nums = extractNumbersAndYears(raw);
  assert.ok(nums.includes('2024'));
  assert.ok(nums.includes('83%'));

  const incompleteReport = normalizeReportData({
    introduction: { title: 'Inleiding', subtitle: '', paragraphs: ['In 2024 werd geld vrijgemaakt.'] },
    items: [],
    conclusion: { title: 'Conclusie', paragraphs: [] },
    bibliography: [],
  });

  const result = verifyReportIntegrity(raw, incompleteReport);
  assert.ok(result.missingNumbers.includes('83%'));
  assert.ok(result.missingNumbers.includes('24'));
});
