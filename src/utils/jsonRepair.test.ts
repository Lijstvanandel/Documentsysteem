import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeControlCharsInJsonStrings,
  parseGeminiJson,
  repairTruncatedJson,
} from './jsonRepair.ts';

test('parseGeminiJson parses valid JSON and strips markdown fences cleanly', () => {
  const fenced = '```json\n{"title": "Hoofdstuk 10", "items": [1, 2]}\n```';
  const result = parseGeminiJson<{ title: string; items: number[] }>(fenced);
  assert.equal(result.repaired, false);
  assert.equal(result.data.title, 'Hoofdstuk 10');
  assert.deepEqual(result.data.items, [1, 2]);
});

test('escapeControlCharsInJsonStrings escapes literal newlines and tabs inside string values', () => {
  const broken = '{"quote": "Eerste regel\nTweede regel\tmet tab"}';
  const escaped = escapeControlCharsInJsonStrings(broken);
  const parsed = JSON.parse(escaped) as { quote: string };
  assert.equal(parsed.quote, 'Eerste regel\nTweede regel\tmet tab');
});

test('parseGeminiJson recovers from unterminated string mid-value due to MAX_TOKENS truncation', () => {
  const truncated =
    '{"cover": {"title": "Consensusanalyse"}, "items": [{"number": "10.1", "text": "Volledig"}, {"number": "10.2", "text": "Afgebroken tekst zond';
  const result = parseGeminiJson<{
    cover: { title: string };
    items: Array<{ number: string; text: string }>;
  }>(truncated);
  assert.equal(result.repaired, true);
  assert.equal(result.data.cover.title, 'Consensusanalyse');
  assert.equal(result.data.items.length, 2);
  assert.equal(result.data.items[1].text, 'Afgebroken tekst zond');
});

test('repairTruncatedJson recovers when truncated right after object key, colon, comma, or backslash', () => {
  const afterColon = '{"items": [{"number": "10.1"}], "conclusion":';
  const r1 = JSON.parse(repairTruncatedJson(afterColon)) as { items: unknown[] };
  assert.equal(r1.items.length, 1);

  const midKey = '{"items": [{"number": "10.1"}], "conclu';
  const r2 = JSON.parse(repairTruncatedJson(midKey)) as { items: unknown[] };
  assert.equal(r2.items.length, 1);

  const danglingBackslash = '{"text": "Citaat met trailing slash\\';
  const r3 = JSON.parse(repairTruncatedJson(danglingBackslash)) as { text: string };
  assert.equal(r3.text, 'Citaat met trailing slash');
});
