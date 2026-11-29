import { randomUUID } from 'crypto';

export type JobStatus = 'pending' | 'completed' | 'failed';

export interface AsyncJobRecord<T = unknown> {
  id: string;
  kind: 'pdf-extract' | 'parse-report';
  status: JobStatus;
  progress: string;
  createdAt: number;
  updatedAt: number;
  result?: T;
  error?: string;
  statusCode?: number;
}

export class AsyncJobStore {
  private readonly jobs = new Map<string, AsyncJobRecord>();
  private readonly ttlMs: number;
  private readonly maxJobs: number;

  constructor(options: { ttlMs?: number; maxJobs?: number } = {}) {
    this.ttlMs = options.ttlMs ?? 30 * 60 * 1000;
    this.maxJobs = options.maxJobs ?? 100;
  }

  private prune(now = Date.now()): void {
    for (const [id, job] of this.jobs.entries()) {
      if (now - job.updatedAt > this.ttlMs) {
        this.jobs.delete(id);
      }
    }
    while (this.jobs.size >= this.maxJobs) {
      const oldestKey = this.jobs.keys().next().value;
      if (!oldestKey) break;
      this.jobs.delete(oldestKey);
    }
  }

  create<T = unknown>(
    kind: AsyncJobRecord['kind'],
    initialProgress: string,
    now = Date.now(),
  ): AsyncJobRecord<T> {
    this.prune(now);
    const id = randomUUID();
    const record: AsyncJobRecord<T> = {
      id,
      kind,
      status: 'pending',
      progress: initialProgress,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(id, record);
    return record;
  }

  updateProgress(id: string, progress: string, now = Date.now()): void {
    const job = this.jobs.get(id);
    if (!job || job.status !== 'pending') return;
    job.progress = progress;
    job.updatedAt = now;
  }

  complete<T = unknown>(id: string, result: T, progress = 'Voltooid', now = Date.now()): void {
    const job = this.jobs.get(id);
    if (!job) return;
    job.status = 'completed';
    job.progress = progress;
    job.result = result;
    job.updatedAt = now;
  }

  fail(id: string, error: string, statusCode = 500, now = Date.now()): void {
    const job = this.jobs.get(id);
    if (!job) return;
    job.status = 'failed';
    job.error = error;
    job.statusCode = statusCode;
    job.updatedAt = now;
  }

  get(id: string, now = Date.now()): AsyncJobRecord | null {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (now - job.updatedAt > this.ttlMs) {
      this.jobs.delete(id);
      return null;
    }
    return job;
  }
}
