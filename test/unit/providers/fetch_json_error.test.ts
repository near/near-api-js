import { afterEach, describe, expect, test, vi } from 'vitest';
import { FailoverRpcProvider, JsonRpcProvider } from '../../../src/index.js';
import { fetchJsonRpc, ProviderError, retryConfig } from '../../../src/providers/fetch_json.js';
import { InternalRpcError, TransactionTimeoutError } from '../../../src/rpc-errors/index.js';

describe('fetchJsonError', () => {
    const RPC_URL = 'https://rpc.testnet.near.org';
    const statusRequest = {
        jsonrpc: '2.0',
        id: '1',
        method: 'status',
        params: null,
    } as const;

    afterEach(() => vi.restoreAllMocks());

    test('handles 500 Internal Server Error', async () => {
        vi.spyOn(global, 'fetch').mockImplementation(() => Promise.resolve(new Response('', { status: 500 })));

        await expect(fetchJsonRpc(RPC_URL, statusRequest, {}, retryConfig())).rejects.toThrowError(
            new ProviderError('Internal server error', { cause: 500 })
        );
    });

    test('handles 408 Timeout Error', async () => {
        vi.spyOn(global, 'fetch').mockImplementation(() => Promise.resolve(new Response('', { status: 408 })));

        await expect(fetchJsonRpc(RPC_URL, statusRequest, {}, retryConfig())).rejects.toThrowError(
            new ProviderError('Timeout error', { cause: 408 })
        );
    });

    test.each([
        [408, { name: 'HANDLER_ERROR', cause: { name: 'TIMEOUT_ERROR', info: {} } }, TransactionTimeoutError],
        [500, { name: 'INTERNAL_ERROR', cause: { name: 'INTERNAL_ERROR', info: {} } }, InternalRpcError],
    ])("throws the node's error after retrying HTTP %i", async (status, error, errorClass) => {
        const fetch = vi
            .spyOn(global, 'fetch')
            .mockImplementation(() => Promise.resolve(Response.json({ jsonrpc: '2.0', id: '1', error }, { status })));
        const provider = new JsonRpcProvider({ url: RPC_URL }, { retries: 2, wait: 0 });

        await expect(provider.viewNodeStatus()).rejects.toThrow(errorClass);
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    test('ignores an earlier error body if the last attempt has none', async () => {
        const error = { name: 'HANDLER_ERROR', cause: { name: 'TIMEOUT_ERROR', info: {} } };
        vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: '1', error }, { status: 408 }))
            .mockResolvedValueOnce(Response.json({ error: 'upstream timed out' }, { status: 408 }));

        await expect(fetchJsonRpc(RPC_URL, statusRequest, {}, retryConfig(2))).rejects.toThrowError(
            new ProviderError('Timeout error', { cause: 408 })
        );
    });

    test('drops an earlier error body if the last attempt fails differently', async () => {
        const error = { name: 'HANDLER_ERROR', cause: { name: 'TIMEOUT_ERROR', info: {} } };
        vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: '1', error }, { status: 408 }))
            .mockResolvedValueOnce(new Response('', { status: 503 }));

        await expect(fetchJsonRpc(RPC_URL, statusRequest, {}, retryConfig(2))).rejects.toThrowError(
            new ProviderError(`${RPC_URL} unavailable`, { cause: 503 })
        );
    });

    test('handles 503 Service Unavailable', async () => {
        vi.spyOn(global, 'fetch').mockImplementation(() => Promise.resolve(new Response('', { status: 503 })));

        await expect(fetchJsonRpc(RPC_URL, statusRequest, {}, retryConfig())).rejects.toThrowError(
            new ProviderError(`${RPC_URL} unavailable`, { cause: 503 })
        );
    });

    test.each([
        [429, 'Rate limit exceeded'],
        [502, `${RPC_URL} Bad Gateway`],
    ])('handles HTTP %i without retrying', async (status, message) => {
        const fetch = vi.spyOn(global, 'fetch').mockResolvedValue(new Response(message, { status }));

        await expect(fetchJsonRpc(RPC_URL, statusRequest, {}, retryConfig())).rejects.toMatchObject({
            name: 'Error',
            message,
            cause: status,
        });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    test.each(['missing RPC result', 'network rejection'])(
        'fails over after %s from a real JsonRpcProvider',
        async (failure) => {
            const fetch = vi.spyOn(global, 'fetch');
            if (failure === 'network rejection') {
                fetch.mockRejectedValueOnce(new TypeError('fetch failed'));
            } else {
                fetch.mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: '1' }));
            }
            fetch.mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: '2', result: { chain_id: 'second' } }));
            const provider = new FailoverRpcProvider([
                new JsonRpcProvider({ url: 'http://first.test' }, { retries: 1 }),
                new JsonRpcProvider({ url: 'http://second.test' }, { retries: 1 }),
            ]);

            await expect(provider.viewNodeStatus()).resolves.toMatchObject({ chain_id: 'second' });
            expect(fetch).toHaveBeenCalledTimes(2);
            expect(fetch.mock.calls.map(([url]) => url)).toEqual(['http://first.test', 'http://second.test']);
        }
    );
});
