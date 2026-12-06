import { type KeyPairString, PublicKey } from '../crypto/index.js';
import { parseTransactionExecutionError } from '../providers/errors/parse.js';
import { JsonRpcProvider, type Provider } from '../providers/index.js';
import type { RpcTransactionResponse } from '../rpc/types.gen.js';
import { AccessKeyDoesNotExistError, InvalidNonceError } from '../rpc-errors/index.js';
import { KeyPairSigner, type SignedMessage, type Signer } from '../signers/index.js';
import type { SignDelegateActionReturn } from '../signers/signer.js';
import { FungibleToken, type NativeToken, NEAR } from '../tokens/index.js';
import {
    type Action,
    actions,
    buildDelegateAction,
    createTransaction,
    type DelegateAction,
    type DeterministicStateInit,
    deriveUniversalAccountId,
    type SignedDelegate,
    type SignedTransaction,
} from '../transactions/index.js';
import type { Finality, SerializedReturnValue, TxExecutionStatus } from '../types/index.js';
import { baseDecode, getTransactionLastResult } from '../utils/index.js';
import { NonceManager } from './nonce-manager.js';

const {
    addFullAccessGasKey,
    addFullAccessKey,
    addFunctionCallAccessKey,
    addFunctionCallGasKey,
    createAccount,
    deleteAccount,
    deleteKey,
    deployContract,
    deployGlobalContract,
    functionCall,
    transfer,
    transferToGasKey,
    useGlobalContract,
    withdrawFromGasKey,
} = actions;

const DEFAULT_FINALITY: Finality = 'optimistic';
export const DEFAULT_WAIT_STATUS: TxExecutionStatus = 'EXECUTED_OPTIMISTIC';
const DEFAULT_FUNCTION_CALL_GAS = 30_000_000_000_000n; // 30 TGas

export interface AccountState {
    balance: {
        total: bigint;
        usedOnStorage: bigint;
        locked: bigint;
        available: bigint;
    };
    storageUsage: number;
    codeHash: string;
    initializationState: 'initialized' | 'uninitialized';
    bootstrapNonce?: bigint;
    globalContract?: { codeHash: string } | { accountId: string };
}

export interface CreateTransactionArgs {
    receiverId: string;
    actions: Action[];
    publicKey: string | PublicKey;
}

export interface CreateSignedTransactionArgs {
    receiverId: string;
    actions: Action[];
    signer?: Signer;
}

export interface CreateMetaTransactionArgs {
    receiverId: string;
    actions: Action[];
    blockHeightTtl?: number;
    publicKey: PublicKey | string;
}

export interface CreateSignedMetaTransactionArgs {
    receiverId: string;
    actions: Action[];
    blockHeightTtl?: number;
    signer?: Signer;
}

export interface SignAndSendTransactionArgs {
    receiverId: string;
    actions: Action[];
    waitUntil?: TxExecutionStatus;
    throwOnFailure?: boolean;
    signer?: Signer;
    retries?: number;
}

export interface SignAndSendTransactionsArgs {
    transactions: Array<{
        receiverId: string;
        actions: Action[];
    }>;
    waitUntil?: TxExecutionStatus;
    throwOnFailure?: boolean;
    signer?: Signer;
}

export interface CreateAccountArgs {
    newAccountId: string;
    publicKey: PublicKey | string;
    nearToTransfer?: bigint | string | number;
}

export interface CreateSubAccountArgs {
    accountOrPrefix: string;
    publicKey: PublicKey | string;
    nearToTransfer?: bigint | string | number;
}

export interface AddFunctionAccessKeyArgs {
    publicKey: PublicKey | string;
    contractId: string;
    methodNames?: string[];
    allowance?: bigint | string | number;
}

export interface AddFunctionCallGasKeyArgs {
    publicKey: PublicKey | string;
    contractId: string;
    methodNames?: string[];
    numNonces?: number;
}

export interface CallFunctionArgs {
    contractId: string;
    methodName: string;
    args?: Uint8Array | Record<string, any>;
    deposit?: bigint | string | number;
    gas?: bigint | string | number;
    waitUntil?: TxExecutionStatus;
}

export interface SignNep413MessageArgs {
    message: string;
    recipient: string;
    nonce: Uint8Array;
    callbackUrl?: string;
}

export interface TransferArgs {
    receiverId: string;
    amount: bigint | string | number;
    token?: NativeToken | FungibleToken;
}

/**
 * This class allows to access common account information.
 * If a {@link Signer} is provider, then the account can
 * be used to perform all common actions such as
 * transferring tokens and calling functions
 */
export class Account {
    public readonly accountId: string;
    public readonly provider: Provider;
    private signer?: Signer;
    private readonly nonceManager: NonceManager;

    /**
     * Creates a client for an account; does not create the account on-chain.
     * @param accountId - Account to query or sign transactions for.
     * @param provider - RPC provider instance or endpoint URL.
     * @param signer - Optional signer or curve-prefixed secret key. Read-only operations do not require one.
     */
    constructor(accountId: string, provider: Provider | string, signer?: Signer | KeyPairString) {
        this.accountId = accountId;
        if (typeof provider === 'string') {
            this.provider = new JsonRpcProvider({ url: provider });
        } else {
            this.provider = provider;
        }
        if (typeof signer === 'string') {
            this.signer = KeyPairSigner.fromSecretKey(signer);
        } else {
            this.signer = signer;
        }
        this.nonceManager = new NonceManager();
    }

    /**
     * Allows to set the signer used to control the account
     *
     * @param signer holds the private key and can sign Transactions
     */
    public setSigner(signer: Signer): void {
        this.signer = signer;
    }

    public getSigner(): Signer | undefined {
        return this.signer;
    }

    /**
     * Returns an overview of the account's state, including the account's
     * balance, storage usage, and code hash
     */
    public async getState(): Promise<AccountState> {
        const [protocolConfig, state] = await Promise.all([
            this.provider.experimental_protocolConfig({
                finality: DEFAULT_FINALITY,
            }),
            this.provider.viewAccount({
                accountId: this.accountId,
                blockQuery: {
                    finality: DEFAULT_FINALITY,
                },
            }),
        ]);

        if (typeof protocolConfig.runtime_config !== 'object' || protocolConfig.runtime_config === null)
            throw new Error('runtime_config is not defined in protocol config');

        if (typeof protocolConfig.runtime_config.storage_amount_per_byte === 'undefined')
            throw new Error('runtime_config.storage_amount_per_byte is not defined in protocol config');

        const costPerByte = BigInt(protocolConfig.runtime_config.storage_amount_per_byte);
        const usedOnStorage = BigInt(state.storage_usage) * costPerByte;
        const locked = BigInt(state.locked);
        const total = BigInt(state.amount) + locked;
        const available = total - (locked > usedOnStorage ? locked : usedOnStorage);

        return {
            balance: {
                total,
                usedOnStorage,
                locked,
                available,
            },
            storageUsage: state.storage_usage,
            codeHash: state.code_hash,
            initializationState: state.state ?? 'initialized',
            ...(state.bootstrap_nonce == null ? {} : { bootstrapNonce: BigInt(state.bootstrap_nonce) }),
            ...(state.global_contract_hash
                ? { globalContract: { codeHash: state.global_contract_hash } }
                : state.global_contract_account_id
                  ? { globalContract: { accountId: state.global_contract_account_id } }
                  : {}),
        };
    }

    /**
     * Calls {@link Provider.viewAccessKey} to retrieve information for a
     * specific key in the account
     */
    public async getAccessKey(publicKey: PublicKey | string) {
        return this.provider.viewAccessKey({
            accountId: this.accountId,
            publicKey,
            finalityQuery: {
                finality: DEFAULT_FINALITY,
            },
        });
    }

    /**
     * Calls {@link Provider.viewAccessKeyList} to retrieve one page of the account's keys.
     * Pass the returned `last_key` unchanged as `afterKey` to request the next page.
     * Without pagination options, accounts exceeding the node's key limit may be rejected.
     * @param options Optional page size and cursor
     */
    public async getAccessKeyList({ limit, afterKey }: { limit?: number; afterKey?: string } = {}) {
        return this.provider.viewAccessKeyList({
            accountId: this.accountId,
            ...(limit === undefined ? {} : { limit }),
            ...(afterKey === undefined ? {} : { afterKey }),
            finalityQuery: {
                finality: DEFAULT_FINALITY,
            },
        });
    }

    /**
     * Calls {@link Provider.viewContractCode} to retrieve the account's
     * contract code and its hash
     */
    public async getContractCode() {
        return this.provider.viewContractCode({
            contractId: this.accountId,
            blockQuery: {
                finality: DEFAULT_FINALITY,
            },
        });
    }

    /**
     * Calls {@link Provider.viewContractState} to retrieve the keys and values
     * stored on the account's contract
     */
    public async getContractState(prefix?: string) {
        return this.provider.viewContractState({
            contractId: this.accountId,
            prefix,
            blockQuery: {
                finality: DEFAULT_FINALITY,
            },
        });
    }

    /**
     * Create a transaction that can be later signed with a {@link Signer}
     *
     * @param options Transaction options
     * @param options.receiverId Account against which to perform the actions
     * @param options.actions Actions to perform
     * @param options.publicKey The public part of the key that will be used to sign the transaction
     * @returns An unsigned transaction with a locally reserved nonce and a recent finalized block hash.
     * Does not sign or submit it; creating another transaction may advance the local nonce reservation.
     */
    public async createTransaction({ receiverId, actions, publicKey }: CreateTransactionArgs) {
        if (!publicKey) throw new Error('Please provide a public key');

        const pk = PublicKey.from(publicKey);

        const resolveNonce = async (): Promise<{ nonce: bigint; nonceIndex?: number }> => {
            try {
                return await this.nonceManager.resolveNextNonce(pk, this.accountId, this.provider);
            } catch (error) {
                if (
                    !(error instanceof AccessKeyDoesNotExistError) ||
                    receiverId !== this.accountId ||
                    !actions[0]?.universalStateInit
                )
                    throw error;
                const state = await this.provider.viewAccount({ accountId: this.accountId });
                if (state.state !== 'uninitialized' || state.bootstrap_nonce == null) throw error;
                return { nonce: BigInt(state.bootstrap_nonce) + 1n };
            }
        };

        const [{ nonce, nonceIndex }, block] = await Promise.all([
            resolveNonce(),
            this.provider.viewBlock({
                // block hash referenced in tx must be finalized
                // to ensure node has it in memory
                finality: 'final',
            }),
        ]);

        const recentBlockHash = block.header.hash;

        return createTransaction(
            this.accountId,
            pk,
            receiverId,
            nonce,
            actions,
            baseDecode(recentBlockHash),
            nonceIndex
        );
    }

    /**
     * Create a signed transaction ready to be broadcast by a {@link Provider}
     * @param options - Transaction options.
     * @param options.receiverId - Account against which the actions execute.
     * @param options.actions - Ordered actions to include.
     * @param options.signer - Signer override. Defaults to the account's configured signer.
     * @returns A signed transaction, without submitting it to the network.
     * @throws If no signer is available, transaction construction fails, or signing fails.
     */
    public async createSignedTransaction({
        receiverId,
        actions,
        signer = this.signer,
    }: CreateSignedTransactionArgs): Promise<SignedTransaction> {
        if (!signer) throw new Error('Please set a signer');

        const tx = await this.createTransaction({
            receiverId,
            actions,
            publicKey: await signer.getPublicKey(),
        });

        const { signedTransaction } = await signer.signTransaction(tx);

        return signedTransaction;
    }

    /**
     * Create a meta transaction ready to be signed by a {@link Signer}
     *
     * @param options Meta transaction options
     * @param options.receiverId NEAR account receiving the transaction
     * @param options.actions list of actions to perform as part of the meta transaction
     * @param options.blockHeightTtl number of blocks after which a meta transaction will expire if not processed
     * Defaults to 200 blocks from the queried optimistic block height.
     * @param options.publicKey - Key that will sign the delegate action.
     * @returns An unsigned delegate action. Does not reserve a nonce locally or submit a transaction.
     */
    public async createMetaTransaction({
        receiverId,
        actions,
        blockHeightTtl = 200,
        publicKey,
    }: CreateMetaTransactionArgs): Promise<DelegateAction> {
        if (!publicKey) throw new Error('Please provide a public key');

        const pk = PublicKey.from(publicKey);

        const [accessKey, block] = await Promise.all([
            this.getAccessKey(pk),
            this.provider.viewBlock({
                finality: DEFAULT_FINALITY,
            }),
        ]);

        const nonce = BigInt(accessKey.nonce) + 1n;
        const maxBlockHeight = BigInt(block.header.height) + BigInt(blockHeightTtl);

        return buildDelegateAction({
            receiverId,
            senderId: this.accountId,
            actions,
            publicKey: pk,
            nonce,
            maxBlockHeight,
        });
    }

    /**
     * Create a signed MetaTransaction that can be broadcasted to a relayer
     *
     * @param options Signed meta transaction options
     * @param options.receiverId NEAR account receiving the transaction
     * @param options.actions list of actions to perform as part of the meta transaction
     * @param options.blockHeightTtl number of blocks after which a meta transaction will expire if not processed
     * Defaults to 200 blocks from the queried optimistic block height.
     * @param options.signer - Signer override. Defaults to the account's configured signer.
     * @returns An object containing `delegateHash` and `signedDelegate`, ready for a relayer.
     */
    public async createSignedMetaTransaction({
        receiverId,
        actions,
        blockHeightTtl = 200,
        signer = this.signer,
    }: CreateSignedMetaTransactionArgs): Promise<SignDelegateActionReturn> {
        if (!signer) throw new Error('Please set a signer');

        const delegateAction = await this.createMetaTransaction({
            receiverId,
            actions,
            blockHeightTtl,
            publicKey: await signer.getPublicKey(),
        });

        return signer.signDelegateAction(delegateAction);
    }

    /**
     * Creates a transaction, signs it and broadcast it to the network
     *
     * @param options Sign and send transaction options
     * @param options.receiverId The NEAR account ID of the transaction receiver.
     * @param options.actions The list of actions to be performed in the transaction.
     * @param options.throwOnFailure - Whether to throw for an execution failure reported in the result. Defaults to true.
     * @param options.waitUntil - Execution milestone to wait for. Defaults to `EXECUTED_OPTIMISTIC`.
     * @param options.signer - Signer override. Defaults to the account's configured signer.
     * @param options.retries - Number of retries after an invalid-nonce error. Defaults to 10.
     * @returns The RPC transaction response at the requested execution milestone.
     * @throws If signing or submission fails, or execution fails with `throwOnFailure` enabled.
     * Execution errors include the RPC response in `transactionResult`.
     * @see [Reading after a transaction](https://github.com/near/near-api-js#reading-after-a-transaction)
     */
    async signAndSendTransaction({
        receiverId,
        actions,
        waitUntil = DEFAULT_WAIT_STATUS,
        throwOnFailure = true,
        signer = this.signer,
        retries = 10,
    }: SignAndSendTransactionArgs): Promise<RpcTransactionResponse> {
        const signedTx = await this.createSignedTransaction({
            receiverId,
            actions,
            signer,
        });

        let result: RpcTransactionResponse;
        try {
            result = await this.provider.sendTransactionUntil(signedTx, waitUntil);
        } catch (error: unknown) {
            if (error instanceof InvalidNonceError) {
                // invalidate nonce cache so we don't send another transaction with stale nonce
                await this.nonceManager.invalidate(signedTx.transaction.publicKey, signedTx.transaction.nonceIndex);

                if (retries > 0) {
                    return this.signAndSendTransaction({
                        receiverId,
                        actions,
                        waitUntil,
                        throwOnFailure,
                        signer,
                        retries: retries - 1,
                    });
                }
            }

            throw error;
        }

        if (
            throwOnFailure &&
            typeof result.status === 'object' &&
            result.status !== null &&
            'Failure' in result.status &&
            typeof result.status.Failure === 'object' &&
            result.status.Failure !== null
        ) {
            throw parseTransactionExecutionError(
                result.status.Failure,
                result.transaction_outcome.id,
                result.transaction_outcome.block_hash,
                result
            );
        }

        return result;
    }

    /**
     * Signs and submits multiple independent transactions concurrently.
     * @param options - Batch submission options.
     * @param options.transactions - Transactions to submit, each containing `receiverId` and `actions`.
     * @param options.waitUntil - Execution milestone for each transaction. Defaults to `EXECUTED_OPTIMISTIC`.
     * @param options.throwOnFailure - Whether an execution failure rejects the batch promise. Defaults to true.
     * @param options.signer - Signer override. Defaults to the account's configured signer.
     * @returns Responses in input order. The batch is not atomic: other transactions can succeed if one fails.
     * @throws If the account has no configured signer or any individual submission rejects.
     */
    async signAndSendTransactions({
        transactions,
        waitUntil = DEFAULT_WAIT_STATUS,
        throwOnFailure = true,
        signer = this.signer,
    }: SignAndSendTransactionsArgs) {
        if (!this.signer) throw new Error('Please set a signer');

        const results = await Promise.all(
            transactions.map(async ({ receiverId, actions }) => {
                return this.signAndSendTransaction({
                    receiverId,
                    actions,
                    waitUntil,
                    throwOnFailure,
                    signer,
                });
            })
        );

        return results;
    }

    /**
     * Creates a new NEAR account with a given ID and public key.
     *
     * This method can create two types of accounts:
     *
     * 1. Top-level accounts of the form `name.tla` (e.g., `bob.near`):
     *
     * 2. Sub-accounts of the current account (e.g., `sub.ana.near`):
     *    - The new account ID must end with `.` followed by the current account ID
     *    - Example: If your account is `ana.near`, you can create `sub.ana.near`
     *
     * Creating `name.tla` outside this account's subtree calls `create_account` on the `tla` account;
     * that account must implement the account-creation contract method.
     *
     * @param options Account creation options
     * @param options.newAccountId the new account to create (e.g. bob.near or sub.ana.near)
     * @param options.publicKey the public part of the key that will control the account
     * @param options.nearToTransfer how much NEAR to transfer to the account in yoctoNEAR (default: 0)
     *
     */
    public async createAccount({ newAccountId, publicKey, nearToTransfer = 0n }: CreateAccountArgs) {
        if (newAccountId.endsWith(`.${this.accountId}`)) {
            return this.createSubAccount({ accountOrPrefix: newAccountId, publicKey, nearToTransfer });
        }

        if (newAccountId === this.accountId) {
            return this.sendCreateAccountTx(newAccountId, publicKey, nearToTransfer);
        }

        const splitted = newAccountId.split('.');
        if (splitted.length != 2) {
            throw new Error(
                `${this.accountId} can only create sub-accounts of itself, or accounts of the form <account>.<tla>`
            );
        }

        const TLA = splitted[1]!;
        return this.signAndSendTransaction({
            receiverId: TLA,
            actions: [
                functionCall(
                    'create_account',
                    {
                        new_account_id: newAccountId,
                        new_public_key: publicKey.toString(),
                    },
                    BigInt('60000000000000'),
                    BigInt(nearToTransfer)
                ),
            ],
        });
    }

    /**
     * Creates a sub account of this account. For example, if the account is
     * ana.near, you can create sub.ana.near.
     *
     * @param options Sub-account creation options
     * @param options.accountOrPrefix a prefix (e.g. `sub`) or the full sub-account (`sub.ana.near`)
     * @param options.publicKey the public part of the key that will control the account
     * @param options.nearToTransfer - Initial balance in yoctoNEAR, not decimal NEAR. Defaults to 0.
     *
     */
    public async createSubAccount({ accountOrPrefix, publicKey, nearToTransfer = 0n }: CreateSubAccountArgs) {
        const newAccountId = accountOrPrefix.includes('.') ? accountOrPrefix : `${accountOrPrefix}.${this.accountId}`;

        if (newAccountId.length > 64) {
            throw new Error('Accounts cannot exceed 64 characters');
        }

        if (!newAccountId.endsWith(`.${this.accountId}`)) {
            throw new Error(`New account must be a sub-account ending with .${this.accountId}`);
        }

        return this.sendCreateAccountTx(newAccountId, publicKey, nearToTransfer);
    }

    private async sendCreateAccountTx(
        newAccountId: string,
        publicKey: PublicKey | string,
        nearToTransfer: bigint | string | number
    ) {
        if (!this.signer) throw new Error('Please set a signer');

        const actions = [
            createAccount(),
            transfer(BigInt(nearToTransfer)),
            addFullAccessKey(PublicKey.from(publicKey)),
        ];

        return this.signAndSendTransaction({
            receiverId: newAccountId,
            actions,
        });
    }

    /**
     * Deletes the account, transferring all remaining NEAR to a beneficiary
     * account
     *
     * Important: Deleting an account does not transfer FTs or NFTs
     *
     * @param beneficiaryId Will receive the account's remaining balance
     */
    public async deleteAccount(beneficiaryId: string) {
        return this.signAndSendTransaction({
            receiverId: this.accountId,
            actions: [deleteAccount(beneficiaryId)],
        });
    }

    /**
     * Deploy a smart contract in the account
     *
     * @param code The compiled contract code bytes
     */
    public async deployContract(code: Uint8Array) {
        return this.signAndSendTransaction({
            receiverId: this.accountId,
            actions: [deployContract(code)],
        });
    }

    /**
     * Deploy a global contract that can be reused by multiple accounts
     *
     * @param code The compiled contract code bytes
     * @param deployMode Deploy mode - "codeHash" for immutable contracts, "accountId" for updateable contracts
     */
    public async deployGlobalContract(code: Uint8Array, deployMode: 'codeHash' | 'accountId') {
        return this.signAndSendTransaction({
            receiverId: this.accountId,
            actions: [deployGlobalContract(code, deployMode)],
        });
    }

    /**
     * Use a previously deployed global contract on this account
     *
     * @param contractIdentifier The global contract identifier - either { accountId: string } or { codeHash: string | Uint8Array }
     */
    public async useGlobalContract(contractIdentifier: { accountId: string } | { codeHash: string | Uint8Array }) {
        return this.signAndSendTransaction({
            receiverId: this.accountId,
            actions: [useGlobalContract(contractIdentifier)],
        });
    }

    /**
     * Creates or initializes a NEP-616 account at the ID derived from its state initialization.
     * @param options - Initialization and funding options.
     * @param options.stateInit - Global contract reference and raw initial storage used to derive the account ID.
     * @param options.deposit - Storage deposit in yoctoNEAR. Defaults to 0; excess is refunded by the protocol.
     * @returns The submitted transaction response. This account's signer pays for initialization.
     */
    public async createDeterministicAccount({
        stateInit,
        deposit = 0n,
    }: {
        stateInit: DeterministicStateInit;
        deposit?: bigint | string;
    }) {
        return this.signAndSendTransaction({
            receiverId: stateInit.deriveAccountId(),
            actions: [actions.deterministicStateInit(stateInit, BigInt(deposit))],
        });
    }

    /**
     * Initializes a protocol-88 universal account at the ID derived from the supplied state-init bytes.
     * @param options - Initialization and funding options.
     * @param options.stateInit - Raw versioned state-init bytes, such as the result of `UniversalStateInit.encode()`.
     * @param options.deposit - Deposit in yoctoNEAR. Defaults to 0.
     * @returns The submitted transaction response. This account's signer pays for initialization.
     * @remarks The bytes are forwarded unchanged; the node validates the state initialization.
     */
    public async createUniversalAccount({
        stateInit,
        deposit = 0n,
    }: {
        stateInit: Uint8Array;
        deposit?: bigint | string;
    }) {
        return this.signAndSendTransaction({
            receiverId: deriveUniversalAccountId(stateInit),
            actions: [actions.universalStateInit(stateInit, BigInt(deposit))],
        });
    }

    /**
     * Adds an access key restricted to function calls on one contract.
     * @param options - Key permission options.
     * @param options.publicKey The key to add to the account
     * @param options.contractId The contract that this key can call
     * @param options.methodNames - Allowed methods. Defaults to an empty list, allowing any method on that contract.
     * @param options.allowance - Gas-spending allowance in yoctoNEAR. Defaults to 0.25 NEAR in yoctoNEAR.
     * @returns The submitted add-key transaction response.
     */
    public async addFunctionCallAccessKey({
        publicKey,
        contractId,
        methodNames = [],
        allowance = NEAR.toUnits('0.25'),
    }: AddFunctionAccessKeyArgs) {
        return this.signAndSendTransaction({
            receiverId: this.accountId,
            actions: [addFunctionCallAccessKey(PublicKey.from(publicKey), contractId, methodNames, BigInt(allowance))],
        });
    }

    /**
     * Add a full access key to the account
     *
     * @param publicKey The public key to be added
     */
    public async addFullAccessKey(publicKey: PublicKey | string) {
        return this.signAndSendTransaction({
            receiverId: this.accountId,
            actions: [addFullAccessKey(PublicKey.from(publicKey))],
        });
    }

    /**
     * Add a full access gas key to the account. Its balance starts at 0, fund it with {@link transferToGasKey}
     *
     * @param publicKey The public key to be added
     * @param numNonces The number of independent nonce lanes (1-1024, default 1)
     */
    public async addFullAccessGasKey(publicKey: PublicKey | string, numNonces = 1) {
        return this.signAndSendTransaction({
            receiverId: this.accountId,
            actions: [addFullAccessGasKey(PublicKey.from(publicKey), numNonces)],
        });
    }

    /**
     * Add a function call gas key to the account. Its balance starts at 0, fund it with {@link transferToGasKey}
     *
     * @param options
     * @param options.publicKey The key to add to the account
     * @param options.contractId The contract that this key can call
     * @param options.methodNames - Allowed methods. Defaults to an empty list, allowing any method on that contract.
     * @param options.numNonces The number of independent nonce lanes (1-1024, default 1)
     */
    public async addFunctionCallGasKey({
        publicKey,
        contractId,
        methodNames = [],
        numNonces = 1,
    }: AddFunctionCallGasKeyArgs) {
        return this.signAndSendTransaction({
            receiverId: this.accountId,
            actions: [addFunctionCallGasKey(PublicKey.from(publicKey), contractId, methodNames, numNonces)],
        });
    }

    /**
     * Fund a gas key balance. The gas key can belong to any account
     *
     * @param accountId The account that owns the gas key
     * @param publicKey The public key of the gas key
     * @param amount The amount of yoctoNEAR to transfer to the gas key
     */
    public async transferToGasKey(accountId: string, publicKey: PublicKey | string, amount: bigint | string | number) {
        return this.signAndSendTransaction({
            receiverId: accountId,
            actions: [transferToGasKey(PublicKey.from(publicKey), BigInt(amount))],
        });
    }

    /**
     * Move balance from one of this account's gas keys back to the account
     *
     * @param publicKey The public key of the gas key
     * @param amount The amount of yoctoNEAR to withdraw
     */
    public async withdrawFromGasKey(publicKey: PublicKey | string, amount: bigint | string | number) {
        return this.signAndSendTransaction({
            receiverId: this.accountId,
            actions: [withdrawFromGasKey(PublicKey.from(publicKey), BigInt(amount))],
        });
    }

    /**
     * @param publicKey The public key to be deleted
     */
    public async deleteKey(publicKey: PublicKey | string) {
        return this.signAndSendTransaction({
            receiverId: this.accountId,
            actions: [deleteKey(PublicKey.from(publicKey))],
        });
    }

    /**
     * Call a function on a smart contract and return parsed transaction result
     *
     * @param params Call function parameters
     * @param params.contractId The contract in which to call the function
     * @param params.methodName The method that will be called
     * @param params.args Arguments, either as a valid JSON Object or a raw Uint8Array
     * @param params.deposit - Attached deposit in yoctoNEAR, not decimal NEAR. Defaults to 0.
     * @param params.gas - Gas units, not TGas. Defaults to 30 TGas expressed in gas units.
     * @param params.waitUntil - Execution milestone to wait for. Defaults to `EXECUTED_OPTIMISTIC`.
     * @typeParam T - Expected result type; no runtime result validation is performed.
     * @returns The final success value decoded as JSON when possible, otherwise as a string.
     * Returns `null` when no success value is available at the requested execution milestone.
     * @throws If signing, submission, or transaction execution fails.
     * @see {@link callFunctionRaw} for logs, receipt outcomes, and transaction metadata.
     */
    public async callFunction<T extends SerializedReturnValue>(params: CallFunctionArgs): Promise<T> {
        const outcome = await this.callFunctionRaw(params);
        return getTransactionLastResult(outcome) as T;
    }

    /**
     * Call a function on a smart contract and return raw transaction outcome
     *
     * @param params Call function parameters
     * @param params.contractId The contract in which to call the function
     * @param params.methodName The method that will be called
     * @param params.args Arguments, either as a valid JSON Object or a raw Uint8Array
     * @param params.deposit - Attached deposit in yoctoNEAR, not decimal NEAR. Defaults to 0.
     * @param params.gas - Gas units, not TGas. Defaults to 30 TGas expressed in gas units.
     * @param params.waitUntil - Execution milestone to wait for. Defaults to `EXECUTED_OPTIMISTIC`.
     * @returns The RPC transaction response, including execution logs and receipt outcomes when available.
     * @throws If signing, submission, or transaction execution fails.
     */
    public async callFunctionRaw({
        contractId,
        methodName,
        args = {},
        deposit = 0n,
        gas = DEFAULT_FUNCTION_CALL_GAS,
        waitUntil = DEFAULT_WAIT_STATUS,
    }: CallFunctionArgs) {
        return await this.signAndSendTransaction({
            receiverId: contractId,
            actions: [functionCall(methodName, args, BigInt(gas), BigInt(deposit))],
            waitUntil,
        });
    }

    /**
     * This function simply calls the `signNep413Message` method of the Signer
     *
     * @deprecated This method is deprecated and will be removed in future versions. Please use `signMessage` from `near-api-js/nep413` to sign NEP-413 messages.
     *
     * @param args Nep413 message signing arguments
     * @param args.message The message to be signed (e.g. "authenticating")
     * @param args.recipient Who will receive the message (e.g. auth.app.com)
     * @param args.nonce A challenge sent by the recipient
     * @param args.callbackUrl (optional) Deprecated parameter used only by browser wallets
     * @returns The signed message with account ID, public key, and raw signature bytes; no transaction is submitted.
     */
    public async signNep413Message({
        message,
        recipient,
        nonce,
        callbackUrl,
    }: SignNep413MessageArgs): Promise<SignedMessage> {
        if (!this.signer) throw new Error('Please set a signer');

        return this.signer.signNep413Message(this.accountId, {
            message,
            recipient,
            nonce,
            callbackUrl,
        });
    }

    /**
     * Queries the token balance available to this account.
     * @param token The token to check the balance of. Defaults to Native NEAR.
     * @returns The available balance of the account in units (e.g. yoctoNEAR).
     */
    public async getBalance(token: NativeToken | FungibleToken = NEAR): Promise<bigint> {
        return token.getBalance(this);
    }

    /**
     * Relay a meta-transaction signed by a different account
     *
     * @param signedDelegate The signed delegate action to relay
     * @returns The transaction response from the relayed meta-transaction
     * @remarks This account signs the outer transaction and pays its gas. The delegate sender authorizes the inner actions.
     */
    public async relayMetaTransaction(signedDelegate: SignedDelegate) {
        return this.signAndSendTransaction({
            receiverId: signedDelegate.delegateAction.senderId,
            actions: [actions.signedDelegate(signedDelegate)],
        });
    }
    /**
     * Transfers a token to the specified receiver.
     *
     * Supports sending either the native NEAR token or any supported Fungible Token (FT).
     *
     * @param options Transfer options
     * @param options.amount - The amount of tokens to transfer in units (e.g. yoctoNEAR).
     * @param options.receiverId - The NEAR account ID of the receiver.
     * @param options.token - The token to transfer. Defaults to Native NEAR.
     * @returns The transfer transaction response.
     * @remarks For fungible tokens, an unregistered receiver is first registered in a separate transaction
     * funded by this account. Registration and transfer are not atomic.
     */
    public async transfer({ receiverId, amount, token = NEAR }: TransferArgs): Promise<RpcTransactionResponse> {
        if (token instanceof FungibleToken) {
            const isRegistered = await token.isAccountRegistered({ accountId: receiverId, provider: this.provider });

            if (!isRegistered) {
                await token.registerAccount({
                    accountIdToRegister: receiverId,
                    fundingAccount: this,
                });
            }
        }
        return token.transfer({ from: this, receiverId, amount });
    }
}
