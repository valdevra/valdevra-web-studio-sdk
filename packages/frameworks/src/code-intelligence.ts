/**
 * Extensible code intelligence and Language Server Protocol (LSP) integration contracts.
 */

import type { DiagnosticSeverity } from './toolchains.ts';

export interface TextPosition {
  readonly line: number;
  readonly character: number;
}

export interface TextRange {
  readonly start: TextPosition;
  readonly end: TextPosition;
}

export interface CodeDiagnostic {
  readonly file: string;
  readonly range: TextRange;
  readonly severity: DiagnosticSeverity;
  readonly message: string;
  readonly code?: string;
  readonly source?: string;
}

export type SymbolKind =
  | 'module'
  | 'class'
  | 'interface'
  | 'function'
  | 'method'
  | 'property'
  | 'variable'
  | 'constant'
  | 'type'
  | 'enum';

export interface CodeSymbol {
  readonly name: string;
  readonly kind: SymbolKind;
  readonly file: string;
  readonly range: TextRange;
  readonly containerName?: string;
}

export interface CompletionItem {
  readonly label: string;
  readonly detail?: string;
  readonly insertText?: string;
  readonly kind?: SymbolKind | 'keyword' | 'snippet' | 'text';
}

export interface FormatResult {
  readonly changed: boolean;
  readonly formatted: string;
}

export interface LanguageServerDescriptor {
  readonly id: string;
  readonly languageIds: readonly string[];
  readonly transport: 'stdio' | 'websocket' | 'worker';
  readonly command?: string;
  readonly endpoint?: string;
  readonly requiresExternalExecution: boolean;
}

export interface CodeIntelligenceProvider {
  readonly id: string;
  readonly languageIds: readonly string[];
  readonly capabilities: {
    readonly diagnostics: boolean;
    readonly symbols: boolean;
    readonly completions: boolean;
    readonly formatting: boolean;
    readonly definition: boolean;
    readonly references: boolean;
  };
  getDiagnostics?(file: string, content: string): Promise<readonly CodeDiagnostic[]>;
  getSymbols?(file: string, content: string): Promise<readonly CodeSymbol[]>;
  getCompletions?(file: string, content: string, position: TextPosition): Promise<readonly CompletionItem[]>;
  formatDocument?(file: string, content: string): Promise<FormatResult>;
}
