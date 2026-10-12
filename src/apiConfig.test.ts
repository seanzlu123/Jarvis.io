/// <reference types="node" />
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ os: 'web', deleteFile: vi.fn() }));
vi.mock('react-native', () => ({ Platform: { get OS() { return native.os; } } }));
vi.mock('expo-file-system', () => ({
  File: class extends Blob {
    exists = true;
    name = 'utterance.m4a';
    delete = native.deleteFile;
    constructor(public uri: string) { super(['audio'], { type: 'audio/mp4' }); }
  },
}));

beforeEach(() => {
  vi.resetModules();
  native.os = 'web';
  native.deleteFile.mockClear();
  vi.stubGlobal('__DEV__', true);
  vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('central API configuration', () => {
  it('defaults only development web to the same-computer backend', async () => {
    expect((await import('./apiConfig')).API_BASE_URL).toBe('http://127.0.0.1:8000');
  });

  it.each(['web', 'ios', 'android'])('uses the public override on %s without changing HTTP to HTTPS', async (os) => {
    native.os = os;
    vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', 'http://backend.example.test:8000');
    expect((await import('./apiConfig')).API_BASE_URL).toBe('http://backend.example.test:8000');
  });

  it.each(['ios', 'android'])('fails clearly instead of silently using loopback on %s', async (os) => {
    native.os = os;
    await expect(import('./apiConfig')).rejects.toThrow(/EXPO_PUBLIC_API_BASE_URL.*Physical devices/);
  });

  it('requires an explicit URL for production web too', async () => {
    vi.stubGlobal('__DEV__', false);
    await expect(import('./apiConfig')).rejects.toThrow('EXPO_PUBLIC_API_BASE_URL');
  });
  it('requires encryption for non-loopback Release credentials',async()=>{
    vi.stubGlobal('__DEV__',false);vi.stubEnv('EXPO_PUBLIC_API_BASE_URL','http://backend.example.test:8000');
    await expect(import('./apiConfig')).rejects.toThrow('Release builds require an HTTPS backend');
  });
  it.each(['ios', 'android'])('rejects loopback HTTP credentials in native Release on %s', async (os) => {
    native.os = os;
    vi.stubGlobal('__DEV__', false);
    vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', 'http://127.0.0.1:8000');
    await expect(import('./apiConfig')).rejects.toThrow('Release builds require an HTTPS backend');
  });
  it('allows only the explicit browser loopback Release validation exception', async () => {
    vi.stubGlobal('__DEV__', false);
    vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', 'http://127.0.0.1:8000');
    expect((await import('./apiConfig')).API_BASE_URL).toBe('http://127.0.0.1:8000');
  });

  it.each([
    ['http://backend.example.test:8000/', 'http://backend.example.test:8000'],
    [' https://api.example.test/v1/// ', 'https://api.example.test/v1'],
    ['https://api.example.test', 'https://api.example.test'],
  ])('normalizes %s while preserving any base path', async (configured, expected) => {
    vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', configured);
    expect((await import('./apiConfig')).API_BASE_URL).toBe(expected);
  });

  it.each([
    '', '   ', 'backend.example.test:8000', '/api', '//backend.example.test',
    'ftp://backend.example.test', 'http:/backend.example.test', 'http:///backend.example.test',
    'http://', 'http://backend.example.test:99999', 'http://bad host:8000',
    'http://backend.example.test\\path', 'http://backend.example.test?token=private',
    'http://backend.example.test#fragment', 'https://user:private@backend.example.test',
  ])('rejects malformed or unsafe configuration (%s) rather than falling back', async (value) => {
    vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', value);
    await expect(import('./apiConfig')).rejects.toThrow('must be an absolute http:// or https:// URL');
  });

  it('does not leak a supplied credential in configuration errors', async () => {
    vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', 'https://user:private-value@example.test');
    try {
      await import('./apiConfig');
      expect.fail('Expected configuration to fail');
    } catch (error) {
      expect(String(error)).toContain('EXPO_PUBLIC_API_BASE_URL');
      expect(String(error)).not.toContain('private-value');
    }
  });
});

describe('backend call sites share the central URL', () => {
  // Source-contract checks keep App's existing chat/playback controller intact;
  // no extraction or control-flow changes are needed merely to test URL wiring.
  it.each([
    ['../App.tsx', './src/apiConfig', '/chat'],
    ['../App.tsx', './src/apiConfig', '/tts'],
    ['./sttClient.ts', './apiConfig', '/stt'],
  ])('%s imports %s for its %s request', (file, configModule, endpoint) => {
    const code = readFileSync(new URL(file, import.meta.url), 'utf8');
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const configImport = source.statements.find((node) =>
      ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === configModule,
    ) as ts.ImportDeclaration | undefined;
    const bindings = configImport?.importClause?.namedBindings;
    expect(bindings && ts.isNamedImports(bindings) &&
      bindings.elements.some((item) => item.name.text === 'API_BASE_URL')).toBe(true);
    let matches = 0;
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'authenticatedFetch') {
        const url = node.arguments[0];
        if (url && ts.isTemplateExpression(url) && url.head.text === '' && url.templateSpans.length === 1) {
          const span = url.templateSpans[0];
          if (ts.isIdentifier(span.expression) && span.expression.text === 'API_BASE_URL' && span.literal.text === endpoint) matches++;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(matches).toBe(1);
    expect(code).not.toContain('127.0.0.1:8000');
    expect(code).not.toContain('const BACKEND_URL');
  });

  it.each(['web', 'ios'])('STT uploads to the configured host on %s and preserves payload, signal and cleanup', async (os) => {
    native.os = os;
    vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', 'http://backend.example.test:8000/');
    const fetchMock = vi.fn();
    // Native secure storage is an external boundary; upload still uses the real
    // authenticated request wrapper and asserts Authorization below.
    vi.doMock('expo-secure-store', () => ({ getItemAsync: vi.fn(), setItemAsync: vi.fn(), deleteItemAsync: vi.fn() }));
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    if (os === 'web') fetchMock.mockResolvedValueOnce(new Response(new Blob(['audio'])));
    fetchMock.mockResolvedValueOnce(Response.json({ transcript: '  Recognized words.  ' }));
    vi.stubGlobal('fetch', fetchMock);
    // Put enrollment first, preserving the recording and upload schedule.
    const enrollment = vi.fn().mockResolvedValue(Response.json({ access_token: 'fixture-access', expires_in_seconds: 1800, principal:'fixture-principal' }));
    vi.stubGlobal('fetch', enrollment);
    const { privateAccess } = await import('./privateAccess');
    await privateAccess.enroll('fixture-enrollment');
    vi.stubGlobal('fetch', fetchMock);
    const { transcribeRecording } = await import('./sttClient');
    const signal = new AbortController().signal;
    const uri = os === 'web' ? 'blob:recording' : 'file:///cache/utterance.m4a';
    expect(await transcribeRecording(uri, signal)).toBe('Recognized words.');
    expect(fetchMock).toHaveBeenLastCalledWith('http://backend.example.test:8000/stt', expect.objectContaining({
      method: 'POST', signal, body: expect.any(FormData),
    }));
    expect(fetchMock.mock.calls.at(-1)?.[1].body.get('file').size).toBeGreaterThan(0);
    expect(fetchMock.mock.calls.at(-1)?.[1].headers.get('Authorization')).toBe('Bearer fixture-access');
    if (os === 'web') expect(revoke).toHaveBeenCalledWith(uri);
    else expect(native.deleteFile).toHaveBeenCalledOnce();
  });
});
