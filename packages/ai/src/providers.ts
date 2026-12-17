import { IntegrationError, ValidationError, normalizeError } from '@valdevra/core';
import { createId, createTimestamp, safeJsonParse } from '@valdevra/utilities';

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

export interface AiModelDescriptor {
  readonly id: string;
  readonly displayName: string;
  readonly supportsStreaming: boolean;
  readonly supportsTools: boolean;
  readonly supportsStructuredOutput: boolean;
  readonly maxContextTokens: number;
}

export interface AiCompletionRequest {
  readonly model?: string;
  readonly messages: readonly AiCompletionMessage[];
  readonly tools?: readonly AiToolSpec[];
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly projectId?: string;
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

/**
 * Deterministic contract-testing provider (not a live LLM backend).
 * Useful for exercising SDK pipelines, streaming chunks, tool-call directives (`/tool <name> [json]`),
 * and usage contracts without network calls.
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
        maxContextTokens: 32768,
      },
    ];
  }

  public async complete(request: AiCompletionRequest): Promise<AiCompletionResponse> {
    const promptText = request.messages.map((m) => m.content).join(' ');
    const lastUser = [...request.messages].reverse().find((m) => m.role === 'user');
    const promptTokens = estimateTokens(promptText);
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

    const content = `[contract-test-echo] ${lastUser?.content ?? '(empty prompt)'}`;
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
    const full = await this.complete(request);
    const words = full.content.split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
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
