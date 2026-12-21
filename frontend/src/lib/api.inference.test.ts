import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.resetModules();
  fetchMock.mockReset();
  globalThis.fetch = fetchMock;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('LiteRT-LM model discovery', () => {
  it('only treats a discovered model as ready after loading completes without an error', async () => {
    const { isReadyLiteRtModel } = await import('./api');

    expect(isReadyLiteRtModel(['gemma4-12b-gpu'], true, '', 'gemma4-12b-gpu')).toBe(false);
    expect(isReadyLiteRtModel(['gemma4-12b-gpu'], false, 'Discovery failed', 'gemma4-12b-gpu')).toBe(false);
    expect(isReadyLiteRtModel(['gemma4-12b-gpu'], false, '', 'stale-ollama-model')).toBe(false);
    expect(isReadyLiteRtModel(['gemma4-12b-gpu'], false, '', 'gemma4-12b-gpu')).toBe(true);
  });

  it('uses the native bridge and filters embedding-only models', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: [
        { id: 'gemma4-12b-gpu' },
        { id: 'embeddinggemma2' },
      ],
    });
    vi.doMock('@tauri-apps/api/core', () => ({ invoke }));
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    try {
      const { fetchLiteRtModels } = await import('./api');

      await expect(fetchLiteRtModels()).resolves.toEqual(['gemma4-12b-gpu']);
      expect(invoke).toHaveBeenCalledWith('fetch_models', {
        apiUrl: 'http://127.0.0.1:9379',
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('@tauri-apps/api/core');
    }
  });

  it('reports a local connection failure clearly', async () => {
    const invoke = vi.fn().mockRejectedValue(new Error('Connection refused'));
    vi.doMock('@tauri-apps/api/core', () => ({ invoke }));
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    try {
      const { fetchLiteRtModels } = await import('./api');

      await expect(fetchLiteRtModels()).rejects.toThrow('127.0.0.1:9379');
    } finally {
      vi.doUnmock('@tauri-apps/api/core');
    }
  });
});
