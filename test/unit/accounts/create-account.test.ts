import { describe, expect, test, vi } from 'vitest';
import { Account, JsonRpcProvider, KeyPair } from '../../../src/index.js';

function createMockedAccount(accountId: string) {
    const provider = new JsonRpcProvider({ url: 'http://unused' });
    const keyPair = KeyPair.fromRandom('ed25519');
    const account = new Account(accountId, provider, keyPair.toString());
    const signAndSendTransaction = vi
        .spyOn(account, 'signAndSendTransaction')
        .mockResolvedValue({} as Awaited<ReturnType<Account['signAndSendTransaction']>>);
    return { account, publicKey: keyPair.getPublicKey(), signAndSendTransaction };
}

describe('sub-account dot boundary checks', () => {
    test('createAccount routes non-sub-accounts ending with parent ID to TLA create_account', async () => {
        const { account, publicKey, signAndSendTransaction } = createMockedAccount('ana.near');

        await account.createAccount({ newAccountId: 'xana.near', publicKey, nearToTransfer: 10n });

        expect(signAndSendTransaction).toHaveBeenCalledOnce();
        const call = signAndSendTransaction.mock.calls[0]![0];
        expect(call.receiverId).toBe('near');
        expect(call.actions).toHaveLength(1);
        expect(call.actions[0]?.functionCall?.methodName).toBe('create_account');
    });

    test('createAccount routes true sub-accounts through direct CreateAccount tx', async () => {
        const { account, publicKey, signAndSendTransaction } = createMockedAccount('ana.near');

        await account.createAccount({ newAccountId: 'sub.ana.near', publicKey, nearToTransfer: 10n });

        expect(signAndSendTransaction).toHaveBeenCalledOnce();
        const call = signAndSendTransaction.mock.calls[0]![0];
        expect(call.receiverId).toBe('sub.ana.near');
        expect(call.actions.map((a) => Object.keys(a)[0])).toEqual(['createAccount', 'transfer', 'addKey']);
    });

    test('createAccount keeps self-account creation on direct CreateAccount tx path', async () => {
        const { account, publicKey, signAndSendTransaction } = createMockedAccount('ana.near');

        await account.createAccount({ newAccountId: 'ana.near', publicKey, nearToTransfer: 10n });

        expect(signAndSendTransaction).toHaveBeenCalledOnce();
        const call = signAndSendTransaction.mock.calls[0]![0];
        expect(call.receiverId).toBe('ana.near');
        expect(call.actions[0]?.createAccount).toBeDefined();
    });

    test('createSubAccount rejects names without a dot boundary before parent account ID', async () => {
        const { account, publicKey } = createMockedAccount('ana.near');

        await expect(account.createSubAccount({ accountOrPrefix: 'xana.near', publicKey })).rejects.toThrow(
            'New account must be a sub-account ending with .ana.near'
        );
        await expect(account.createSubAccount({ accountOrPrefix: 'ana.near', publicKey })).rejects.toThrow(
            'New account must be a sub-account ending with .ana.near'
        );
    });

    test('createSubAccount accepts prefix and full sub-account', async () => {
        const { account, publicKey, signAndSendTransaction } = createMockedAccount('ana.near');

        await account.createSubAccount({ accountOrPrefix: 'sub', publicKey });
        await account.createSubAccount({ accountOrPrefix: 'other.ana.near', publicKey });

        expect(signAndSendTransaction).toHaveBeenCalledTimes(2);
        expect(signAndSendTransaction.mock.calls[0]![0].receiverId).toBe('sub.ana.near');
        expect(signAndSendTransaction.mock.calls[1]![0].receiverId).toBe('other.ana.near');
    });
});
