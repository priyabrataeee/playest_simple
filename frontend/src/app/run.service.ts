import { Injectable, NgZone } from '@angular/core';
import type {
  TestSuite,
  StepResult,
  RunStartedEvent,
  TestStartedEvent,
  StepStartedEvent,
  TestFinishedEvent,
  RunDoneEvent,
} from '@shared/types';
import { StateService } from './state.service';

const API = 'http://127.0.0.1:3000/api';

@Injectable({ providedIn: 'root' })
export class RunService {
  private es: EventSource | null = null;

  constructor(private state: StateService, private zone: NgZone) {}

  async startRun(): Promise<void> {
    if (this.state.runStatus() === 'running') return;
    this.state.resetRun();
    await this.postSuiteAndStream(this.state.suite());
  }

  /** Rerun a single test case: send a fresh suite that contains just that one test. */
  async rerunTest(testId: string): Promise<void> {
    if (this.state.runStatus() === 'running') return;
    const full = this.state.suite();
    const test = full.tests.find(t => t.id === testId);
    if (!test) return;
    const single: TestSuite = { ...full, tests: [test] };
    this.state.resetRun();
    await this.postSuiteAndStream(single);
  }

  private async postSuiteAndStream(suite: TestSuite): Promise<void> {
    const payload: any = { ...suite };
    const overrides = this.state.overrides();
    if (Object.keys(overrides).length > 0) payload.overrides = overrides;

    let res: Response;
    try {
      res = await fetch(`${API}/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (err: any) {
      this.state.runError.set(`Cannot reach backend at ${API}. Is it running?`);
      return;
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      this.state.runError.set(`Backend rejected the run: ${res.status} ${body}`);
      return;
    }

    const { runId } = (await res.json()) as { runId: string };
    this.state.markStarted(runId);
    this.attachStream(runId);
  }

  async listRuns(): Promise<any[]> {
    try {
      const res = await fetch(`${API}/runs`);
      if (!res.ok) return [];
      return await res.json();
    } catch { return []; }
  }

  async loadRun(runId: string): Promise<void> {
    if (this.state.runStatus() === 'running') return;
    try {
      const res = await fetch(`${API}/runs/${runId}`);
      if (!res.ok) { this.state.runError.set(`Could not load run ${runId}: ${res.status}`); return; }
      const detail = await res.json();
      this.state.hydrateFromDetail(detail);
    } catch (err: any) {
      this.state.runError.set(`Cannot reach backend at ${API}. Is it running?`);
    }
  }

  artifactUrl(runId: string, fileName: string): string {
    return `${API}/runs/${runId}/artifacts/${encodeURIComponent(fileName)}`;
  }

  async stopRun(): Promise<void> {
    const id = this.state.runId();
    if (!id) return;
    try {
      await fetch(`${API}/runs/${id}/stop`, { method: 'POST' });
    } catch {
      // Non-fatal — server may be down already.
    }
  }

  private attachStream(runId: string) {
    if (this.es) { this.es.close(); this.es = null; }
    const es = new EventSource(`${API}/runs/${runId}/stream`);
    this.es = es;

    const on = (name: string, handler: (data: any) => void) => {
      es.addEventListener(name, (ev: MessageEvent) => {
        this.zone.run(() => {
          try { handler(JSON.parse(ev.data)); } catch { /* ignore parse issues */ }
        });
      });
    };

    on('run-started', (_data: RunStartedEvent) => { /* Nothing extra: state already marked started. */ });

    on('test-started', (data: TestStartedEvent) => {
      this.state.markStepStarted(data.testId, '');
    });

    on('step-started', (data: StepStartedEvent) => {
      this.state.markStepStarted(data.testId, data.stepId);
    });

    on('step-result', (data: StepResult) => {
      this.state.addResult(data);
    });

    on('test-finished', (_data: TestFinishedEvent) => {
      // Nothing extra — counts derive from results.
    });

    on('run-done', async (data: RunDoneEvent) => {
      this.state.markDone(data.summary);
      es.close();
      this.es = null;
      // Fetch the detail to populate artifact links (trace/video paths).
      try {
        const res = await fetch(`${API}/runs/${runId}`);
        if (res.ok) {
          const detail = await res.json();
          this.state.artifacts.set(detail.artifacts ?? []);
        }
      } catch { /* non-fatal */ }
    });

    on('error', (data: any) => {
      const msg = typeof data?.message === 'string' ? data.message : String(data);
      this.state.runError.set(msg);
    });

    es.onerror = () => {
      // Connection dropped or ended. If we haven't finished cleanly, mark done anyway.
      this.zone.run(() => {
        if (this.state.runStatus() === 'running') this.state.markDone();
        es.close();
        this.es = null;
      });
    };
  }
}
