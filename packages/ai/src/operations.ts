import { IntegrationError, OperationalError, ValidationError } from '@valdevra/core';
import {
  createId,
  createTimestamp,
  deepClone,
  redactObject,
} from '@valdevra/utilities';
import type { AgentPlugin } from './runtime.ts';
import type { AgentEvent } from './sessions.ts';
import type { ContextChunk, ContextRetriever } from './valdevra-core.ts';

export interface KnowledgeDocument {
  readonly id?: string;
  readonly projectId: string;
  readonly source: string;
  readonly title?: string;
  readonly content: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface KnowledgeChunkRecord {
  readonly id: string;
  readonly documentId: string;
  readonly projectId: string;
  readonly source: string;
  readonly title?: string;
  readonly index: number;
  readonly content: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface KnowledgeSearchResult extends ContextChunk {
  readonly documentId: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

function tokenizeText(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length > 1);
}

/**
 * In-memory chunked knowledge retriever implementing ContextRetriever with source citations
 * and metadata filtering. Not durable across process restarts.
 */
export class InMemoryKnowledgeRetriever implements ContextRetriever {
  public readonly isDurableAcrossRestarts = false;
  private readonly chunks: KnowledgeChunkRecord[] = [];
  private readonly chunkSizeChars: number;
  private readonly overlapChars: number;
  private readonly maxChunks: number;

  constructor(
    options: { readonly chunkSizeChars?: number; readonly overlapChars?: number; readonly maxChunks?: number } = {},
  ) {
    this.chunkSizeChars = Math.max(80, options.chunkSizeChars ?? 600);
    this.overlapChars = Math.min(Math.floor(this.chunkSizeChars / 2), Math.max(0, options.overlapChars ?? 80));
    this.maxChunks = Math.max(10, options.maxChunks ?? 5000);
  }

  public ingest(doc: KnowledgeDocument): readonly KnowledgeChunkRecord[] {
    if (!doc.content.trim()) {
      throw new ValidationError('Knowledge document content must be non-empty.', {
        code: 'KNOWLEDGE_EMPTY',
      });
    }
    const documentId = doc.id ?? createId('kdoc');
    // Replace prior chunks for the same documentId within the same project cleanly.
    for (let i = this.chunks.length - 1; i >= 0; i--) {
      if (this.chunks[i]!.documentId === documentId && this.chunks[i]!.projectId === doc.projectId) {
        this.chunks.splice(i, 1);
      }
    }

    const created: KnowledgeChunkRecord[] = [];
    const text = doc.content;
    const step = Math.max(1, this.chunkSizeChars - this.overlapChars);
    let index = 0;
    for (let start = 0; start < text.length; start += step) {
      const slice = text.slice(start, start + this.chunkSizeChars).trim();
      if (!slice) break;
      const chunk: KnowledgeChunkRecord = {
        id: createId('kchk'),
        documentId,
        projectId: doc.projectId,
        source: doc.source,
        ...(doc.title ? { title: doc.title } : {}),
        index,
        content: slice,
        ...(doc.metadata ? { metadata: deepClone(doc.metadata) } : {}),
      };
      this.chunks.push(chunk);
      created.push(deepClone(chunk));
      index += 1;
      if (start + this.chunkSizeChars >= text.length) break;
    }
    if (this.chunks.length > this.maxChunks) {
      this.chunks.splice(0, this.chunks.length - this.maxChunks);
    }
    return created;
  }

  public removeDocument(documentId: string, projectId?: string): number {
    let removed = 0;
    for (let i = this.chunks.length - 1; i >= 0; i--) {
      const chunk = this.chunks[i]!;
      if (chunk.documentId === documentId && (projectId === undefined || chunk.projectId === projectId)) {
        this.chunks.splice(i, 1);
        removed += 1;
      }
    }
    return removed;
  }

  public async search(input: {
    readonly projectId: string;
    readonly query: string;
    readonly limit?: number;
    readonly metadataFilter?: Readonly<Record<string, unknown>>;
  }): Promise<readonly KnowledgeSearchResult[]> {
    const queryTokens = tokenizeText(input.query);
    if (queryTokens.length === 0) return [];
    const uniqueQuery = [...new Set(queryTokens)];
    const results: KnowledgeSearchResult[] = [];

    for (const chunk of this.chunks) {
      if (chunk.projectId !== input.projectId) continue;
      if (input.metadataFilter) {
        const meta = chunk.metadata ?? {};
        const matches = Object.entries(input.metadataFilter).every(
          ([k, v]) => Object.hasOwn(meta, k) && meta[k] === v,
        );
        if (!matches) continue;
      }
      const docTokens = tokenizeText(`${chunk.title ?? ''} ${chunk.content}`);
      if (docTokens.length === 0) continue;
      const freq = new Map<string, number>();
      for (const tok of docTokens) {
        freq.set(tok, (freq.get(tok) ?? 0) + 1);
      }
      let score = 0;
      for (const qt of uniqueQuery) {
        const tf = freq.get(qt) ?? 0;
        if (tf > 0) {
          score += 1 + Math.log(1 + tf);
        }
      }
      if (score <= 0) continue;
      const normalized = Number((score / (uniqueQuery.length * 2)).toFixed(4));
      results.push({
        id: chunk.id,
        documentId: chunk.documentId,
        sourcePath: chunk.source,
        excerpt: chunk.content,
        score: normalized,
        ...(chunk.metadata ? { metadata: deepClone(chunk.metadata) } : {}),
      });
    }

    results.sort((a, b) => b.score - a.score);
    const limit =
      input.limit !== undefined && Number.isFinite(input.limit)
        ? Math.max(0, Math.floor(input.limit))
        : 5;
    return results.slice(0, limit);
  }

  public async retrieve(input: {
    readonly projectId: string;
    readonly query: string;
    readonly limit?: number;
  }): Promise<readonly ContextChunk[]> {
    return this.search(input);
  }
}

export interface AgentTraceEntry {
  readonly index: number;
  readonly timestamp: string;
  readonly sessionId: string;
  readonly agentId: string;
  readonly kind: 'model' | 'tool' | 'event';
  readonly nondeterministic: boolean;
  readonly summary: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface AgentExecutionTrace {
  readonly id: string;
  readonly recordedAt: string;
  readonly entries: readonly AgentTraceEntry[];
}

/**
 * Records redacted agent execution traces via an AgentPlugin without leaking secrets.
 */
export class AgentRecorder {
  private readonly entries: AgentTraceEntry[] = [];
  private readonly maxEntries: number;
  private readonly id: string;
  private nextIndex = 0;

  constructor(options: { readonly id?: string; readonly maxEntries?: number } = {}) {
    this.id = options.id ?? createId('rec');
    this.maxEntries = Math.max(10, options.maxEntries ?? 1000);
  }

  public createPlugin(): AgentPlugin {
    return {
      id: `recorder:${this.id}`,
      name: 'Agent Execution Recorder',
      afterModel: ({ agent, sessionId, request, response, provider }) => {
        this.push({
          sessionId,
          agentId: agent.id,
          kind: 'model',
          nondeterministic: !provider.isTestStub,
          summary: `Model ${response.model} (${response.finishReason})`,
          data: redactObject({
            providerId: provider.id,
            model: response.model,
            isTestStub: provider.isTestStub,
            messageCount: request.messages.length,
            finishReason: response.finishReason,
            content: response.content,
            toolCalls: response.toolCalls ?? [],
            usage: response.usage,
          }),
        });
      },
      afterTool: ({ agent, sessionId, toolCall, result, ok, durationMs }) => {
        this.push({
          sessionId,
          agentId: agent.id,
          kind: 'tool',
          nondeterministic: true,
          summary: `Tool ${toolCall.name} (${ok ? 'ok' : 'failed'})`,
          data: redactObject({
            toolName: toolCall.name,
            toolCallId: toolCall.id,
            arguments: toolCall.arguments,
            result: typeof result === 'object' && result !== null ? result : { value: result },
            ok,
            durationMs,
          }),
        });
      },
      onEvent: (event: AgentEvent) => {
        this.push({
          sessionId: event.sessionId,
          agentId: event.agentId,
          kind: 'event',
          nondeterministic: false,
          summary: `Event ${event.type}`,
          data: redactObject({
            eventId: event.id,
            type: event.type,
            ...(event.payload ? { payload: event.payload } : {}),
          }),
        });
      },
    };
  }

  public getTrace(sessionId?: string): AgentExecutionTrace {
    const filtered = sessionId
      ? this.entries.filter((e) => e.sessionId === sessionId)
      : this.entries;
    return {
      id: this.id,
      recordedAt: createTimestamp(),
      entries: filtered.map((e) => deepClone(e)),
    };
  }

  public clear(): void {
    this.entries.length = 0;
    this.nextIndex = 0;
  }

  private push(entry: Omit<AgentTraceEntry, 'index' | 'timestamp'>): void {
    this.entries.push({
      ...entry,
      index: this.nextIndex++,
      timestamp: createTimestamp(),
    });
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
  }
}

export interface AgentReplayStep {
  readonly index: number;
  readonly kind: AgentTraceEntry['kind'];
  readonly summary: string;
  readonly nondeterministic: boolean;
  readonly note: string;
}

export interface AgentReplayReport {
  readonly traceId: string;
  readonly totalEntries: number;
  readonly nondeterministicCount: number;
  readonly steps: readonly AgentReplayStep[];
  readonly replayedAt: string;
}

/**
 * Deterministic replayer over recorded AgentExecutionTrace snapshots.
 * Clearly flags nondeterministic external model/tool boundaries rather than silently re-executing them.
 */
export class AgentReplayer {
  public replay(
    trace: AgentExecutionTrace,
    options: { readonly onStep?: (step: AgentReplayStep, entry: AgentTraceEntry) => void } = {},
  ): AgentReplayReport {
    const steps: AgentReplayStep[] = [];
    let nondeterministicCount = 0;
    for (const entry of trace.entries) {
      if (entry.nondeterministic) nondeterministicCount += 1;
      const step: AgentReplayStep = {
        index: entry.index,
        kind: entry.kind,
        summary: entry.summary,
        nondeterministic: entry.nondeterministic,
        note: entry.nondeterministic
          ? 'Replayed from recorded output; live external execution is nondeterministic.'
          : 'Deterministic recorded event.',
      };
      steps.push(step);
      options.onStep?.(step, deepClone(entry));
    }
    return {
      traceId: trace.id,
      totalEntries: steps.length,
      nondeterministicCount,
      steps,
      replayedAt: createTimestamp(),
    };
  }
}

export interface AgentEvalCriterion {
  readonly name: string;
  readonly weight?: number;
  readonly evaluate: (input: {
    readonly expectedOutput?: string;
    readonly actualOutput: string;
    readonly expectedTools?: readonly string[];
    readonly actualTools: readonly string[];
    readonly durationMs?: number;
    readonly maxLatencyMs?: number;
    readonly status?: string;
  }) => { readonly passed: boolean; readonly score: number; readonly reason: string };
}

export interface AgentEvalCase {
  readonly id: string;
  readonly description: string;
  readonly actualOutput: string;
  readonly expectedOutput?: string;
  readonly expectedTools?: readonly string[];
  readonly actualTools?: readonly string[];
  readonly durationMs?: number;
  readonly maxLatencyMs?: number;
  readonly status?: string;
  readonly criteria?: readonly AgentEvalCriterion[];
}

export interface AgentEvalDataset {
  readonly id: string;
  readonly name: string;
  readonly cases: readonly AgentEvalCase[];
}

export interface AgentEvalCriterionResult {
  readonly name: string;
  readonly passed: boolean;
  readonly score: number;
  readonly reason: string;
}

export interface AgentEvalCaseResult {
  readonly caseId: string;
  readonly description: string;
  readonly passed: boolean;
  readonly score: number;
  readonly criteria: readonly AgentEvalCriterionResult[];
}

export interface AgentEvalReport {
  readonly datasetId: string;
  readonly datasetName: string;
  readonly totalCases: number;
  readonly passedCases: number;
  readonly passRate: number;
  readonly averageScore: number;
  readonly results: readonly AgentEvalCaseResult[];
  readonly evaluatedAt: string;
}

export interface AgentEvalDiff {
  readonly baselinePassRate: number;
  readonly candidatePassRate: number;
  readonly passRateDelta: number;
  readonly averageScoreDelta: number;
  readonly regressions: readonly string[];
  readonly improvements: readonly string[];
}

/**
 * Evaluates agent outputs, tool trajectories, latency bounds, and custom criteria across datasets.
 */
export class AgentEvaluator {
  public evaluate(
    dataset: AgentEvalDataset,
    options: { readonly passThreshold?: number } = {},
  ): AgentEvalReport {
    const threshold =
      options.passThreshold !== undefined && Number.isFinite(options.passThreshold)
        ? Math.min(1, Math.max(0, options.passThreshold))
        : 0.8;
    const results: AgentEvalCaseResult[] = [];

    for (const c of dataset.cases) {
      const criteria: AgentEvalCriterion[] = [...(c.criteria ?? [])];
      if (criteria.length === 0) {
        if (c.status !== undefined) {
          criteria.push({
            name: 'completion-status',
            evaluate: ({ status }) => ({
              passed: status === 'completed',
              score: status === 'completed' ? 1 : 0,
              reason: `Run status was "${status}".`,
            }),
          });
        }
        if (c.expectedOutput !== undefined) {
          criteria.push({
            name: 'output-contains',
            evaluate: ({ expectedOutput, actualOutput }) => {
              const ok = expectedOutput !== undefined && actualOutput.toLowerCase().includes(expectedOutput.toLowerCase());
              return {
                passed: ok,
                score: ok ? 1 : 0,
                reason: ok ? 'Output matched expected substring.' : `Output did not contain "${expectedOutput}".`,
              };
            },
          });
        }
        if (c.expectedTools !== undefined) {
          criteria.push({
            name: 'tool-trajectory',
            evaluate: ({ expectedTools, actualTools }) => {
              const expected = expectedTools ?? [];
              if (expected.length === 0) {
                return { passed: true, score: 1, reason: 'No tools required.' };
              }
              const hits = expected.filter((t) => actualTools.includes(t)).length;
              const ratio = hits / expected.length;
              return {
                passed: hits === expected.length,
                score: Number(ratio.toFixed(4)),
                reason: `Matched ${hits}/${expected.length} expected tool(s).`,
              };
            },
          });
        }
        if (c.maxLatencyMs !== undefined && c.durationMs !== undefined) {
          criteria.push({
            name: 'latency-bound',
            evaluate: ({ durationMs, maxLatencyMs }) => {
              const ok = (durationMs ?? 0) <= (maxLatencyMs ?? Number.POSITIVE_INFINITY);
              return {
                passed: ok,
                score: ok ? 1 : 0,
                reason: `Duration ${durationMs}ms vs limit ${maxLatencyMs}ms.`,
              };
            },
          });
        }
        if (criteria.length === 0) {
          criteria.push({
            name: 'non-empty-output',
            evaluate: ({ actualOutput }) => ({
              passed: actualOutput.trim().length > 0,
              score: actualOutput.trim().length > 0 ? 1 : 0,
              reason: actualOutput.trim().length > 0 ? 'Produced non-empty output.' : 'Output was empty.',
            }),
          });
        }
      }

      let weightedSum = 0;
      let weightTotal = 0;
      const criterionResults: AgentEvalCriterionResult[] = [];
      for (const crit of criteria) {
        const rawWeight = crit.weight ?? 1;
        const weight = Number.isFinite(rawWeight) && rawWeight >= 0 ? rawWeight : 0;
        const evalRes = crit.evaluate({
          ...(c.expectedOutput !== undefined ? { expectedOutput: c.expectedOutput } : {}),
          actualOutput: c.actualOutput,
          ...(c.expectedTools !== undefined ? { expectedTools: c.expectedTools } : {}),
          actualTools: c.actualTools ?? [],
          ...(c.durationMs !== undefined ? { durationMs: c.durationMs } : {}),
          ...(c.maxLatencyMs !== undefined ? { maxLatencyMs: c.maxLatencyMs } : {}),
          ...(c.status !== undefined ? { status: c.status } : {}),
        });
        const clamped = Number.isFinite(evalRes.score) ? Math.min(1, Math.max(0, evalRes.score)) : 0;
        weightedSum += clamped * weight;
        weightTotal += weight;
        criterionResults.push({
          name: crit.name,
          passed: evalRes.passed,
          score: clamped,
          reason: evalRes.reason,
        });
      }

      const score = weightTotal > 0 ? Number((weightedSum / weightTotal).toFixed(4)) : 0;
      const passed = score >= threshold;
      results.push({
        caseId: c.id,
        description: c.description,
        passed,
        score,
        criteria: criterionResults,
      });
    }

    const totalCases = results.length;
    const passedCases = results.filter((r) => r.passed).length;
    const averageScore =
      totalCases === 0
        ? 0
        : Number((results.reduce((s, r) => s + r.score, 0) / totalCases).toFixed(4));
    const passRate = totalCases === 0 ? 0 : Number((passedCases / totalCases).toFixed(4));

    return {
      datasetId: dataset.id,
      datasetName: dataset.name,
      totalCases,
      passedCases,
      passRate,
      averageScore,
      results,
      evaluatedAt: createTimestamp(),
    };
  }

  public compareReports(baseline: AgentEvalReport, candidate: AgentEvalReport): AgentEvalDiff {
    const baseById = new Map(baseline.results.map((r) => [r.caseId, r]));
    const regressions: string[] = [];
    const improvements: string[] = [];
    for (const cur of candidate.results) {
      const prev = baseById.get(cur.caseId);
      if (!prev) continue;
      if (prev.passed && !cur.passed) regressions.push(cur.caseId);
      else if (!prev.passed && cur.passed) improvements.push(cur.caseId);
    }
    return {
      baselinePassRate: baseline.passRate,
      candidatePassRate: candidate.passRate,
      passRateDelta: Number((candidate.passRate - baseline.passRate).toFixed(4)),
      averageScoreDelta: Number((candidate.averageScore - baseline.averageScore).toFixed(4)),
      regressions,
      improvements,
    };
  }
}

export interface AgentSpan {
  readonly id: string;
  readonly name: string;
  readonly agentId: string;
  readonly sessionId: string;
  readonly correlationId?: string;
  readonly durationMs: number;
  readonly status: 'ok' | 'error';
  readonly timestamp: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
}

export interface AgentTelemetrySnapshot {
  readonly totalModelCalls: number;
  readonly totalToolCalls: number;
  readonly totalTokens: number;
  readonly totalErrors: number;
  readonly spans: readonly AgentSpan[];
  readonly captureSensitiveContent: boolean;
}

/**
 * Bounded telemetry collector for agent runs. Sensitive content capture is disabled by default.
 */
export class AgentTelemetryCollector {
  public readonly captureSensitiveContent: boolean;
  private readonly maxSpans: number;
  private readonly spans: AgentSpan[] = [];
  private totalModelCalls = 0;
  private totalToolCalls = 0;
  private totalTokens = 0;
  private totalErrors = 0;

  constructor(options: { readonly maxSpans?: number; readonly captureSensitiveContent?: boolean } = {}) {
    this.maxSpans = Math.max(10, options.maxSpans ?? 500);
    this.captureSensitiveContent = options.captureSensitiveContent ?? false;
  }

  public recordSpan(span: Omit<AgentSpan, 'id' | 'timestamp'>): AgentSpan {
    const entry: AgentSpan = {
      id: createId('spn'),
      timestamp: createTimestamp(),
      ...span,
      ...(span.attributes ? { attributes: redactObject(span.attributes) } : {}),
    };
    this.spans.push(entry);
    if (this.spans.length > this.maxSpans) {
      this.spans.splice(0, this.spans.length - this.maxSpans);
    }
    if (span.status === 'error') this.totalErrors += 1;
    return deepClone(entry);
  }

  public createPlugin(): AgentPlugin {
    return {
      id: 'vws-agent-telemetry',
      name: 'Agent Telemetry Collector',
      afterModel: ({ agent, sessionId, response }) => {
        this.totalModelCalls += 1;
        this.totalTokens += response.usage.totalTokens;
        this.recordSpan({
          name: `model:${response.model}`,
          agentId: agent.id,
          sessionId,
          durationMs: 0,
          status: 'ok',
          attributes: {
            providerId: response.providerId,
            totalTokens: response.usage.totalTokens,
            finishReason: response.finishReason,
            ...(this.captureSensitiveContent ? { content: response.content } : {}),
          },
        });
      },
      afterTool: ({ agent, sessionId, toolCall, ok, durationMs }) => {
        this.totalToolCalls += 1;
        this.recordSpan({
          name: `tool:${toolCall.name}`,
          agentId: agent.id,
          sessionId,
          durationMs,
          status: ok ? 'ok' : 'error',
          attributes: {
            toolName: toolCall.name,
            ...(this.captureSensitiveContent ? { arguments: toolCall.arguments } : {}),
          },
        });
      },
      onAgentError: ({ agent, sessionId, error }) => {
        this.recordSpan({
          name: 'agent:error',
          agentId: agent.id,
          sessionId,
          durationMs: 0,
          status: 'error',
          attributes: { message: error instanceof Error ? error.message : String(error) },
        });
      },
    };
  }

  public getSnapshot(): AgentTelemetrySnapshot {
    return {
      totalModelCalls: this.totalModelCalls,
      totalToolCalls: this.totalToolCalls,
      totalTokens: this.totalTokens,
      totalErrors: this.totalErrors,
      spans: this.spans.map((s) => deepClone(s)),
      captureSensitiveContent: this.captureSensitiveContent,
    };
  }

  public clear(): void {
    this.spans.length = 0;
    this.totalModelCalls = 0;
    this.totalToolCalls = 0;
    this.totalTokens = 0;
    this.totalErrors = 0;
  }
}

// --- Explicit, honest provider contracts for remote interoperability, browser automation, code execution, and deployment ---

export interface AgentCard {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly capabilities: readonly string[];
  readonly protocol: 'a2a' | 'custom';
  readonly endpoint?: string;
}

export interface RemoteAgentInvocation {
  readonly targetAgentId: string;
  readonly projectId: string;
  readonly objective: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly correlationId?: string;
}

export interface RemoteAgentResponse {
  readonly status: 'completed' | 'failed';
  readonly output: string;
  readonly data?: unknown;
}

export interface RemoteAgentProvider {
  readonly id: string;
  readonly supportsLiveNetwork: boolean;
  discover(): Promise<readonly AgentCard[]> | readonly AgentCard[];
  invoke(request: RemoteAgentInvocation): Promise<RemoteAgentResponse>;
}

/**
 * Registry for remote agent interoperability contracts (A2A / custom).
 * Ships with no built-in network transport; callers must register a RemoteAgentProvider.
 */
export class AgentInteropRegistry {
  private readonly cards = new Map<string, AgentCard>();
  private readonly providers = new Map<string, RemoteAgentProvider>();

  public registerCard(card: AgentCard): void {
    if (card.endpoint !== undefined) {
      let parsed: URL;
      try {
        parsed = new URL(card.endpoint);
      } catch {
        throw new ValidationError(`Invalid agent card endpoint URL: "${card.endpoint}".`, {
          code: 'AGENT_CARD_ENDPOINT_INVALID',
        });
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new ValidationError(
          `Agent card endpoint must use http or https protocol (received "${parsed.protocol}").`,
          { code: 'AGENT_CARD_ENDPOINT_INVALID' },
        );
      }
    }
    this.cards.set(card.id, deepClone(card));
  }

  public listCards(): readonly AgentCard[] {
    return [...this.cards.values()].map((c) => deepClone(c));
  }

  public registerProvider(provider: RemoteAgentProvider): void {
    this.providers.set(provider.id, provider);
  }

  public listProviders(): readonly RemoteAgentProvider[] {
    return [...this.providers.values()];
  }

  public async invokeRemote(
    providerId: string,
    request: RemoteAgentInvocation,
  ): Promise<RemoteAgentResponse> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new IntegrationError(
        `RemoteAgentProvider "${providerId}" is not registered. VWS does not bundle a live A2A network transport.`,
        { code: 'REMOTE_AGENT_PROVIDER_MISSING', retryable: false },
      );
    }
    return provider.invoke(request);
  }
}

export interface BrowserActionRequest {
  readonly projectId: string;
  readonly action: 'navigate' | 'click' | 'fill' | 'extract' | 'screenshot' | 'evaluate';
  readonly url?: string;
  readonly selector?: string;
  readonly value?: string;
}

export interface BrowserActionResult {
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: string;
}

export interface BrowserInteractionProvider {
  readonly id: string;
  readonly requiresExternalRuntime: true;
  execute(request: BrowserActionRequest): Promise<BrowserActionResult>;
}

export interface CodeExecutionRequest {
  readonly projectId: string;
  readonly language: string;
  readonly code: string;
  readonly timeoutMs?: number;
}

export interface CodeExecutionResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly osLevelIsolation: boolean;
}

export interface CodeExecutionContract {
  readonly id: string;
  readonly supportedLanguages: readonly string[];
  readonly osLevelIsolation: boolean;
  execute(request: CodeExecutionRequest): Promise<CodeExecutionResult>;
}

export interface AgentDeploymentSpec {
  readonly agentId: string;
  readonly version: string;
  readonly target: 'local' | 'server' | 'container' | 'serverless' | 'edge' | 'cloud';
  readonly environment: string;
  readonly config?: Readonly<Record<string, unknown>>;
}

export interface AgentDeploymentStatus {
  readonly deploymentId: string;
  readonly agentId: string;
  readonly status: 'queued' | 'deploying' | 'active' | 'failed' | 'rolled_back';
  readonly endpoint?: string;
  readonly updatedAt: string;
}

export interface AgentDeploymentProvider {
  readonly id: string;
  readonly requiresExternalInfrastructure: true;
  deploy(spec: AgentDeploymentSpec): Promise<AgentDeploymentStatus>;
  getStatus(deploymentId: string): Promise<AgentDeploymentStatus | undefined>;
  rollback(deploymentId: string): Promise<AgentDeploymentStatus>;
}

export function assertProviderConfigured<T>(provider: T | undefined, name: string): T {
  if (!provider) {
    throw new OperationalError(
      `No "${name}" provider is configured. Supply an explicit host adapter to execute this capability.`,
      { code: 'PROVIDER_NOT_CONFIGURED' },
    );
  }
  return provider;
}
