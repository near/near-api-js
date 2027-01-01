import { expect, test } from 'vitest';
import { Account, actions, baseEncode, KeyPair, KeyPairSigner, type Provider } from '../../../src/index.js';

function createProvider() {
    const sentBy: string[] = [];
    const provider = {
        viewAccessKey: async () => ({ nonce: 1n, permission: 'FullAccess' }),
        viewBlock: async () => ({ header: { hash: baseEncode(new Uint8Array(32)) } }),
        sendTransactionUntil: async (signedTransaction: { transaction: { publicKey: { toString(): string } } }) => {
            sentBy.push(signedTransaction.transaction.publicKey.toString());
            return { status: { SuccessValue: '' } };
        },
    } as unknown as Provider;
    return { provider, sentBy };
}

const transactions = [
    { receiverId: 'bob.near', actions: [actions.transfer(1n)] },
    { receiverId: 'carol.near', actions: [actions.transfer(1n)] },
];

test('signAndSendTransactions uses the given signer when the account has none', async () => {
    const { provider, sentBy } = createProvider();
    const signer = new KeyPairSigner(KeyPair.fromRandom('ed25519'));
    const publicKey = (await signer.getPublicKey()).toString();

    await new Account('alice.near', provider).signAndSendTransactions({ transactions, signer });

    expect(sentBy).toEqual([publicKey, publicKey]);
});

test('signAndSendTransactions throws without any signer', async () => {
    const { provider, sentBy } = createProvider();

    await expect(new Account('alice.near', provider).signAndSendTransactions({ transactions })).rejects.toThrow(
        'Please set a signer'
    );
    expect(sentBy).toEqual([]);
});
