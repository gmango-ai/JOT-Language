#!/usr/bin/env node
/**
 * JOTL Language Server.
 *
 * Entry point for the LSP. Handles initialization, document lifecycle, and
 * dispatches requests to feature providers.
 *
 * Invoked via stdio by the VS Code extension or any other LSP client.
 */

import {
  createConnection,
  TextDocuments,
  ProposedFeatures,
  InitializeParams,
  TextDocumentSyncKind,
  InitializeResult,
  CompletionItem,
  Hover,
  Diagnostic,
  TextDocumentPositionParams,
  DocumentDiagnosticReportKind,
  DocumentDiagnosticParams,
  DocumentDiagnosticReport,
} from 'vscode-languageserver/node';

import { TextDocument } from 'vscode-languageserver-textdocument';

import { tokenize } from './parser/tokenizer';
import { buildTokenIndex } from './parser/index';
import { computeDiagnostics } from './features/diagnostics';
import { computeCompletions } from './features/completions';
import { computeHover } from './features/hover';
import { completionsV05 } from './v05/completions';
import { diagnosticsV05 } from './v05/diagnostics';
import { hoverV05 } from './v05/hover';
import { declaredBreakpoints, findProjectConfig, loadSample, uriToPath } from './v05/project';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);

// ─────────────────────────────────────────────────────
// Per-document cache of tokenization results
// ─────────────────────────────────────────────────────
interface CachedAnalysis {
  version: number;
  tokens: ReturnType<typeof tokenize>;
  index: ReturnType<typeof buildTokenIndex>;
}

const cache = new Map<string, CachedAnalysis>();

function analyze(doc: TextDocument): CachedAnalysis {
  const cached = cache.get(doc.uri);
  if (cached && cached.version === doc.version) return cached;

  const tokenResult = tokenize(doc.getText());
  const index = buildTokenIndex(tokenResult.tokens);
  const analysis: CachedAnalysis = {
    version: doc.version,
    tokens: tokenResult,
    index,
  };
  cache.set(doc.uri, analysis);
  return analysis;
}

/**
 * `.jot` files are v0.5 (language id `jotlang`); v0.4 files use the language
 * mode `jotlang-v04` and keep the v0.4 features (D46).
 */
function isV04(doc: TextDocument): boolean {
  return doc.languageId === 'jotlang-v04';
}

function diagnosticsFor(doc: TextDocument): Diagnostic[] {
  if (isV04(doc)) return computeDiagnostics(analyze(doc).tokens);
  return diagnosticsV05(doc.getText(), uriToPath(doc.uri));
}

// ─────────────────────────────────────────────────────
// Initialization
// ─────────────────────────────────────────────────────
connection.onInitialize((_params: InitializeParams): InitializeResult => {
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: {
        resolveProvider: false,
        triggerCharacters: ['>', '/', '!', '.', '[', ' ', '=', '&', '@', '$', '^', '~', '<'],
      },
      hoverProvider: true,
      diagnosticProvider: {
        interFileDependencies: false,
        workspaceDiagnostics: false,
      },
    },
    serverInfo: {
      name: 'jotlang-lsp',
      version: '0.7.0',
    },
  };
});

connection.onInitialized(() => {
  connection.console.log('JOTL language server initialized (v0.5; v0.4 for the jotlang-v04 mode).');
});

// ─────────────────────────────────────────────────────
// Document lifecycle → diagnostics
// ─────────────────────────────────────────────────────
documents.onDidChangeContent(change => {
  connection.sendDiagnostics({
    uri: change.document.uri,
    diagnostics: diagnosticsFor(change.document),
  });
});

documents.onDidClose(e => {
  cache.delete(e.document.uri);
  connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
});

// Pull diagnostics — LSP 3.17+ clients (including current VS Code) may request
// diagnostics explicitly via this method instead of relying on pushed
// notifications. We support both to work with any client generation.
connection.languages.diagnostics.on(
  async (params: DocumentDiagnosticParams): Promise<DocumentDiagnosticReport> => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return {
        kind: DocumentDiagnosticReportKind.Full,
        items: [],
      };
    }
    return {
      kind: DocumentDiagnosticReportKind.Full,
      items: diagnosticsFor(doc),
    };
  },
);

// ─────────────────────────────────────────────────────
// Completions
// ─────────────────────────────────────────────────────
connection.onCompletion((params: TextDocumentPositionParams): CompletionItem[] => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return [];
  if (!isV04(doc)) {
    const path = uriToPath(doc.uri);
    const config = path ? findProjectConfig(path) : undefined;
    return completionsV05({
      text: doc.getText(),
      line: params.position.line,
      character: params.position.character,
      breakpoints: declaredBreakpoints(config?.text, doc.getText()),
      sample: path ? loadSample(path) : undefined,
    });
  }
  const analysis = analyze(doc);
  return computeCompletions({
    index: analysis.index,
    line: params.position.line,
    column: params.position.character,
    source: doc.getText(),
  });
});

// ─────────────────────────────────────────────────────
// Hover
// ─────────────────────────────────────────────────────
connection.onHover((params: TextDocumentPositionParams): Hover | null => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return null;
  if (!isV04(doc)) {
    const path = uriToPath(doc.uri);
    return hoverV05({
      text: doc.getText(),
      line: params.position.line,
      character: params.position.character,
      sample: path ? loadSample(path) : undefined,
    });
  }
  const analysis = analyze(doc);
  return computeHover({
    index: analysis.index,
    line: params.position.line,
    column: params.position.character,
  });
});

// ─────────────────────────────────────────────────────
// Start
// ─────────────────────────────────────────────────────
documents.listen(connection);
connection.listen();
