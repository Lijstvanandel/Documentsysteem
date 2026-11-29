import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncJobStore } from './asyncJobs.ts';

test('AsyncJobStore creates pending job, tracks progress, and completes cleanly', () => {
  const store = new AsyncJobStore({ ttlMs: 60_000, maxJobs: 10 });
  const job = store.create('pdf-extract', 'Bestand wordt voorbereid...', 1000);

  assert.equal(job.status, 'pending');
  assert.equal(job.progress, 'Bestand wordt voorbereid...');

  store.updateProgress(job.id, 'Gemini leest pagina-statistieken...', 2000);
  assert.equal(store.get(job.id, 2500)?.progress, 'Gemini leest pagina-statistieken...');

  store.complete(job.id, { markdown: '# Resultaat', truncated: false }, 'Klaar', 3000);
  const done = store.get(job.id, 4000);
  assert.equal(done?.status, 'completed');
  assert.deepEqual(done?.result, { markdown: '# Resultaat', truncated: false });
});

test('AsyncJobStore records error and statusCode on failure and prunes expired jobs', () => {
  const store = new AsyncJobStore({ ttlMs: 5000, maxJobs: 2 });
  const job1 = store.create('parse-report', 'Pass 1', 1000);
  store.fail(job1.id, 'API-quotum bereikt (429).', 429, 2000);

  const fetched = store.get(job1.id, 3000);
  assert.equal(fetched?.status, 'failed');
  assert.equal(fetched?.statusCode, 429);
  assert.equal(fetched?.error, 'API-quotum bereikt (429).');

  // Expired after ttlMs
  assert.equal(store.get(job1.id, 9000), null);
});
