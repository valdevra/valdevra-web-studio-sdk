import { IntegrationError, ValidationError, normalizeError } from '@valdevra/core';
import {
  createId,
  createTimestamp,
  safeJsonParse,
  type CancellationToken,
} from '@valdevra/utilities';

export interface AiCompletionMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
  readonly name?: string;
  readonly toolCallId?: string;
}

export interface AiToolSpec {
  readonly name: string;
  readonly description: string;
  readonly parameters?: Readonly<Record<string, unknown>>;
}

export interface AiToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface AiUsageMetrics {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
}

export type AiLatencyTier = 'fast' | 'balanced' | 'thorough';

export interface AiModelDescriptor {
  readonly id: string;
  readonly displayName: string;
  readonly supportsStreaming: boolean;
  readonly supportsTools: boolean;
  readonly supportsStructuredOutput: boolean;
  readonly supportsVision?: boolean;
  readonly supportsAudio?: boolean;
  readonly maxContextTokens: number;
  readonly costPer1kInputTokens?: number;
  readonly costPer1kOutputTokens?: number;
  readonly latencyTier?: AiLatencyTier;
}

export interface AiCompletionRequest {
  readonly model?: string;
  readonly systemInstruction?: string;
  readonly messages: readonly AiCompletionMessage[];
  readonly tools?: readonly AiToolSpec[];
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly responseFormat?: 'text' | 'json';
  readonly projectId?: string;
  readonly token?: CancellationToken;
}

export interface AiCompletionResponse {
  readonly id: string;
  readonly providerId: string;
  readonly model: string;
  readonly content: string;
  readonly finishReason: 'stop' | 'length' | 'tool_call';
  readonly toolCalls?: readonly AiToolCall[];
  readonly usage: AiUsageMetrics;
  readonly createdAt: string;
}

export interface AiStreamChunk {
  readonly delta: string;
  readonly done: boolean;
  readonly toolCalls?: readonly AiToolCall[];
  readonly usage?: AiUsageMetrics;
}

export interface AiProvider {
  readonly id: string;
  readonly displayName: string;
  readonly isTestStub: boolean;
  listModels(): readonly AiModelDescriptor[];
  complete(request: AiCompletionRequest): Promise<AiCompletionResponse>;
  streamComplete(request: AiCompletionRequest): AsyncIterable<AiStreamChunk>;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.trim().length / 4));
}

function parseDirectiveToolCall(
  text: string,
  tools: readonly AiToolSpec[] | undefined,
): AiToolCall | undefined {
  if (!tools || tools.length === 0) return undefined;
  const trimmed = text.trim();
  if (!trimmed.startsWith('/tool ')) return undefined;
  const rest = trimmed.slice('/tool '.length).trim();
  const spaceIdx = rest.indexOf(' ');
  const toolName = spaceIdx === -1 ? rest : rest.slice(0, spaceIdx);
  const rawArgs = spaceIdx === -1 ? '' : rest.slice(spaceIdx + 1).trim();
  const matched = tools.find((tool) => tool.name === toolName);
  if (!matched) return undefined;

  let args: Record<string, unknown> = {};
  if (rawArgs) {
    const parsed = safeJsonParse<unknown>(rawArgs);
    if (parsed.ok && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
      args = parsed.value as Record<string, unknown>;
    }
  }
  return {
    id: createId('tc'),
    name: matched.name,
    arguments: args,
  };
}

function parseDirectiveJson(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/json ')) return undefined;
  const payload = trimmed.slice('/json '.length).trim();
  const parsed = safeJsonParse<unknown>(payload);
  return parsed.ok ? JSON.stringify(parsed.value) : undefined;
}

/**
 * Deterministic contract-testing provider (not a live LLM backend).
 * Useful for exercising SDK pipelines, streaming chunks, tool-call directives (`/tool <name> [json]`),
 * structured JSON directives (`/json {...}`), and usage contracts without network calls.
 */
export class ContractTestAiProvider implements AiProvider {
  public readonly id = 'contract-test-ai';
  public readonly displayName = 'Contract Test AI Provider (Local Stub)';
  public readonly isTestStub = true;

  public listModels(): readonly AiModelDescriptor[] {
    return [
      {
        id: 'contract-stub-v1',
        displayName: 'Contract Test Stub v1',
        supportsStreaming: true,
        supportsTools: true,
        supportsStructuredOutput: true,
        supportsVision: false,
        supportsAudio: false,
        maxContextTokens: 32768,
        costPer1kInputTokens: 0,
        costPer1kOutputTokens: 0,
        latencyTier: 'fast',
      },
    ];
  }

  public async complete(request: AiCompletionRequest): Promise<AiCompletionResponse> {
    request.token?.throwIfCancelled();
    const systemPrefix = request.systemInstruction ? `${request.systemInstruction} ` : '';
    const promptText = systemPrefix + request.messages.map((m) => m.content).join(' ');
    const promptTokens = estimateTokens(promptText);
    const lastMessage = request.messages.at(-1);
    const lastUser = [...request.messages].reverse().find((m) => m.role === 'user');

    // When resuming after a tool result, terminate cleanly instead of re-emitting the earlier /tool directive.
    if (lastMessage?.role === 'tool') {
      const content =
        request.responseFormat === 'json'
          ? JSON.stringify({
              stub: true,
              tool: lastMessage.name ?? 'tool',
              result: lastMessage.content,
            })
          : `[contract-test-tool-result] ${lastMessage.name ?? 'tool'}: ${lastMessage.content}`;
      const completionTokens = estimateTokens(content);
      return {
        id: createId('ai'),
        providerId: this.id,
        model: request.model ?? 'contract-stub-v1',
        content,
        finishReason: 'stop',
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
        },
        createdAt: createTimestamp(),
      };
    }

    const toolCall = lastUser ? parseDirectiveToolCall(lastUser.content, request.tools) : undefined;
    if (toolCall) {
      const completionTokens = estimateTokens(JSON.stringify(toolCall));
      return {
        id: createId('ai'),
        providerId: this.id,
        model: request.model ?? 'contract-stub-v1',
        content: '',
        finishReason: 'tool_call',
        toolCalls: [toolCall],
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
        },
        createdAt: createTimestamp(),
      };
    }

    const directiveJson = lastUser ? parseDirectiveJson(lastUser.content) : undefined;
    const content =
      directiveJson ??
      (request.responseFormat === 'json'
        ? JSON.stringify({ stub: true, echo: lastUser?.content ?? '(empty prompt)' })
        : `[contract-test-echo] ${lastUser?.content ?? '(empty prompt)'}`);
    const completionTokens = estimateTokens(content);
    return {
      id: createId('ai'),
      providerId: this.id,
      model: request.model ?? 'contract-stub-v1',
      content,
      finishReason: 'stop',
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
      },
      createdAt: createTimestamp(),
    };
  }

  public async *streamComplete(request: AiCompletionRequest): AsyncIterable<AiStreamChunk> {
    request.token?.throwIfCancelled();
    const full = await this.complete(request);
    const words = full.content.split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      request.token?.throwIfCancelled();
      const token = (i === 0 ? '' : ' ') + words[i]!;
      yield {
        delta: token,
        done: false,
      };
    }
    yield {
      delta: '',
      done: true,
      ...(full.toolCalls ? { toolCalls: full.toolCalls } : {}),
      usage: full.usage,
    };
  }
}

export class AiRegistry {
  private readonly providers = new Map<string, AiProvider>();
  private defaultProviderId: string | undefined;

  public register(provider: AiProvider, options: { readonly setAsDefault?: boolean } = {}): void {
    this.providers.set(provider.id, provider);
    if (options.setAsDefault || !this.defaultProviderId) {
      this.defaultProviderId = provider.id;
    }
  }

  public unregister(id: string): boolean {
    const removed = this.providers.delete(id);
    if (removed && this.defaultProviderId === id) {
      const next = this.providers.keys().next();
      this.defaultProviderId = next.done ? undefined : next.value;
    }
    return removed;
  }

  public get(id?: string): AiProvider {
    const targetId = id ?? this.defaultProviderId;
    if (!targetId) {
      throw new IntegrationError('No AI provider is registered in AiRegistry.', {
        code: 'AI_PROVIDER_MISSING',
        retryable: false,
      });
    }
    const provider = this.providers.get(targetId);
    if (!provider) {
      throw new IntegrationError(`AI provider "${targetId}" is not registered.`, {
        code: 'AI_PROVIDER_NOT_FOUND',
        retryable: false,
      });
    }
    return provider;
  }

  public list(): readonly AiProvider[] {
    return [...this.providers.values()];
  }

  public discoverModels(): readonly (AiModelDescriptor & { readonly providerId: string })[] {
    return [...this.providers.values()].flatMap((provider) =>
      provider.listModels().map((m) => ({ ...m, providerId: provider.id })),
    );
  }

  public normalizeProviderError(error: unknown, providerId: string): IntegrationError {
    if (error instanceof IntegrationError) return error;
    const normalized = normalizeError(error, 'AI_PROVIDER_ERROR');
    return new IntegrationError(`AI provider "${providerId}" failed: ${normalized.message}`, {
      code: normalized.code,
      retryable: normalized.retryable,
      metadata: { providerId, ...normalized.metadata },
    });
  }

  public async completeStructured<T>(
    request: AiCompletionRequest,
    validate: (raw: unknown) => T,
    providerId?: string,
  ): Promise<{ readonly data: T; readonly response: AiCompletionResponse }> {
    const provider = this.get(providerId);
    let response: AiCompletionResponse;
    try {
      response = await provider.complete(request);
    } catch (error) {
      throw this.normalizeProviderError(error, provider.id);
    }
    const parsed = safeJsonParse<unknown>(response.content);
    if (!parsed.ok) {
      throw new ValidationError(
        `AI structured output could not be parsed as JSON: ${parsed.error}`,
        { code: 'AI_STRUCTURED_OUTPUT_INVALID' },
      );
    }
    return {
      data: validate(parsed.value),
      response,
    };
  }
}

export interface ModelRoutingCriteria {
  readonly providerId?: string;
  readonly model?: string;
  readonly requiresStreaming?: boolean;
  readonly requiresTools?: boolean;
  readonly requiresStructuredOutput?: boolean;
  readonly requiresVision?: boolean;
  readonly requiresAudio?: boolean;
  readonly minContextTokens?: number;
  readonly maxCostPer1kTokens?: number;
  readonly preferredLatencyTier?: AiLatencyTier;
  readonly preferNonStub?: boolean;
  readonly excludeTestStubs?: boolean;
}

export interface ModelRouteSelection {
  readonly provider: AiProvider;
  readonly model: AiModelDescriptor;
  readonly reason: string;
}

function blendedCost(model: AiModelDescriptor): number {
  const input = model.costPer1kInputTokens ?? Number.POSITIVE_INFINITY;
  const output = model.costPer1kOutputTokens ?? Number.POSITIVE_INFINITY;
  if (!Number.isFinite(input) && !Number.isFinite(output)) return Number.POSITIVE_INFINITY;
  return ((Number.isFinite(input) ? input : output) + (Number.isFinite(output) ? output : input)) / 2;
}

/**
 * Capability-, cost-, latency-, and context-aware router over registered AiProviders.
 */
export class ModelRouter {
  private readonly registry: AiRegistry;

  constructor(registry: AiRegistry) {
    this.registry = registry;
  }

  public route(criteria: ModelRoutingCriteria = {}): ModelRouteSelection {
    const preferNonStub = criteria.preferNonStub ?? true;
    const candidates: Array<{ readonly provider: AiProvider; readonly model: AiModelDescriptor }> = [];

    for (const provider of this.registry.list()) {
      if (criteria.providerId && provider.id !== criteria.providerId) continue;
      if (criteria.excludeTestStubs && provider.isTestStub) continue;
      for (const model of provider.listModels()) {
        if (criteria.model && model.id !== criteria.model) continue;
        if (criteria.requiresStreaming && !model.supportsStreaming) continue;
        if (criteria.requiresTools && !model.supportsTools) continue;
        if (criteria.requiresStructuredOutput && !model.supportsStructuredOutput) continue;
        if (criteria.requiresVision && !model.supportsVision) continue;
        if (criteria.requiresAudio && !model.supportsAudio) continue;
        if (criteria.minContextTokens !== undefined && model.maxContextTokens < criteria.minContextTokens) {
          continue;
        }
        if (criteria.maxCostPer1kTokens !== undefined) {
          const cost = blendedCost(model);
          if (cost > criteria.maxCostPer1kTokens) continue;
        }
        candidates.push({ provider, model });
      }
    }

    if (candidates.length === 0) {
      throw new IntegrationError('No registered AI model matches the requested routing criteria.', {
        code: 'AI_NO_MATCHING_MODEL',
        retryable: false,
        metadata: {
          ...(criteria.providerId ? { providerId: criteria.providerId } : {}),
          ...(criteria.model ? { model: criteria.model } : {}),
          ...(criteria.minContextTokens !== undefined ? { minContextTokens: criteria.minContextTokens } : {}),
        },
      });
    }

    candidates.sort((a, b) => {
      if (preferNonStub && a.provider.isTestStub !== b.provider.isTestStub) {
        return a.provider.isTestStub ? 1 : -1;
      }
      if (criteria.preferredLatencyTier) {
        const aMatch = a.model.latencyTier === criteria.preferredLatencyTier ? 0 : 1;
        const bMatch = b.model.latencyTier === criteria.preferredLatencyTier ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
      }
      const aCost = blendedCost(a.model);
      const bCost = blendedCost(b.model);
      if (aCost !== bCost) return aCost - bCost;
      return b.model.maxContextTokens - a.model.maxContextTokens;
    });

    const chosen = candidates[0]!;
    const reasons: string[] = [];
    if (criteria.model) reasons.push(`explicit model "${criteria.model}"`);
    if (criteria.providerId) reasons.push(`provider "${criteria.providerId}"`);
    if (preferNonStub && !chosen.provider.isTestStub) reasons.push('preferred non-stub provider');
    if (chosen.provider.isTestStub) reasons.push('local contract test stub');
    if (criteria.preferredLatencyTier && chosen.model.latencyTier === criteria.preferredLatencyTier) {
      reasons.push(`matched ${criteria.preferredLatencyTier} latency tier`);
    }
    if (reasons.length === 0) {
      reasons.push('highest ranked compatible model');
    }

    return {
      provider: chosen.provider,
      model: chosen.model,
      reason: reasons.join(', '),
    };
  }
}
