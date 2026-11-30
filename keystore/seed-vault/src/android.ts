import { SeedVaultRejectedError, SeedVaultUnavailableError } from "./errors.ts";
import type {
  AlgorandSeedVaultClient,
  AndroidSeedVaultBindingOptions,
  SeedVaultBinding,
  SeedVaultKey,
  SolanaSeedVaultClient,
} from "./types.ts";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** Decodes a base58 string (a Solana address is its Ed25519 public key). */
function fromBase58(value: string): Uint8Array {
  const bytes: number[] = [];
  for (const char of value) {
    let carry = BASE58.indexOf(char);
    if (carry < 0) throw new Error(`invalid base58 character "${char}"`);
    for (let i = 0; i < bytes.length; i++) {
      carry += (bytes[i] as number) * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (const char of value) {
    if (char !== "1") break;
    bytes.push(0);
  }
  return Uint8Array.from(bytes.reverse());
}

/**
 * Builds the key list and a lookup from key `id` to the address the native API
 * signs with. The lookup is rebuilt on every listing and refreshed once on a miss.
 */
function createKeyIndex(list: () => Promise<(SeedVaultKey & { address: string })[]>): {
  keys(): Promise<SeedVaultKey[]>;
  resolve(id: string): Promise<string>;
} {
  const addresses = new Map<string, string>();
  const keys = async (): Promise<SeedVaultKey[]> => {
    const found = await list();
    addresses.clear();
    for (const { address, ...key } of found) addresses.set(key.id, address);
    return found.map(({ address: _address, ...key }) => key);
  };
  return {
    keys,
    async resolve(id) {
      if (!addresses.has(id)) await keys();
      const address = addresses.get(id);
      if (address === undefined) throw new SeedVaultRejectedError(id);
      return address;
    },
  };
}

function unavailable(reason: string): never {
  throw new SeedVaultUnavailableError(reason);
}

/**
 * Adapts the Algorand Seed Vault Service client to a {@link SeedVaultBinding}.
 *
 * Keys are Falcon-1024 accounts, identified as `"<seedId>/<accountIndex>"`.
 * `keys()` binds to the service and, when the app has no authorized seeds,
 * opens the authorization screen. Signing asks for approval and then signs;
 * a transaction group is approved once and signed per transaction.
 *
 * @param client - The Android client, e.g. `import * as seedVault from "@algorandfoundation/react-native-seed-vault"`.
 * @param options - {@link AndroidSeedVaultBindingOptions}.
 * @returns A {@link SeedVaultBinding}.
 *
 * @example
 * ```typescript
 * import * as seedVault from "@algorandfoundation/react-native-seed-vault";
 *
 * const binding = createAlgorandSeedVaultBinding(seedVault);
 * const keystore = createSeedVaultKeyStore({ binding, store });
 * ```
 */
export function createAlgorandSeedVaultBinding(
  client: AlgorandSeedVaultClient,
  options: AndroidSeedVaultBindingOptions = {},
): SeedVaultBinding {
  const { authorize = true } = options;

  const list = async (): Promise<(SeedVaultKey & { address: string })[]> => {
    if (!client.isInstalled()) unavailable("the Algorand Seed Vault Service app is not installed");
    if (!client.isConnected() && !(await client.bind())) {
      unavailable("the Algorand Seed Vault Service is not ready");
    }
    let seeds = await client.getAuthorizedSeeds();
    if (seeds.length === 0 && authorize && (await client.authorizeApp())) {
      seeds = await client.getAuthorizedSeeds();
    }
    return seeds.flatMap((seed) =>
      seed.accounts.map((account) => ({
        id: `${seed.id}/${account.index}`,
        algorithm: "Falcon-1024" as const,
        publicKey: fromBase64(account.publicKey),
        name: seed.name,
        address: account.address,
      })),
    );
  };

  const index = createKeyIndex(list);

  return {
    keys: index.keys,

    async sign({ id, data, intent }) {
      const address = await index.resolve(id);
      if (intent === "transaction") {
        if (!(await client.confirmSignTransaction(address, data))) return null;
        return client.signTransaction(address, data);
      }
      if (!(await client.confirmSignBytes(address, data))) return null;
      return client.signBytes(address, data);
    },

    async signBatch({ id, data, intent }) {
      const address = await index.resolve(id);
      const signatures: Uint8Array[] = [];
      if (intent === "transaction") {
        if (!(await client.confirmSignTransactions(address, data))) return null;
        for (const transaction of data) {
          const signature = await client.signTransaction(address, transaction);
          if (!signature) return null;
          signatures.push(signature);
        }
        return signatures;
      }
      // The vault approves byte payloads one at a time.
      for (const payload of data) {
        if (!(await client.confirmSignBytes(address, payload))) return null;
        const signature = await client.signBytes(address, payload);
        if (!signature) return null;
        signatures.push(signature);
      }
      return signatures;
    },

    get maxBatchSize() {
      return client.getConstants().MAX_BATCH_TRANSACTIONS;
    },
  };
}

/**
 * Adapts the Solana Mobile Seed Vault client to a {@link SeedVaultBinding}.
 *
 * Keys are Ed25519 accounts, identified as `"<authToken>/<accountId>"`; the
 * public key is the decoded base58 address. `keys()` opens the vault to
 * authorize a seed when it holds unauthorized ones and none is authorized.
 * Batches are not offered: each payload is signed with its own request.
 *
 * @param client - The Android client, e.g. the `solana` namespace of `@algorandfoundation/react-native-seed-vault`.
 * @param options - {@link AndroidSeedVaultBindingOptions}.
 * @returns A {@link SeedVaultBinding}.
 *
 * @example
 * ```typescript
 * import { solana } from "@algorandfoundation/react-native-seed-vault";
 *
 * const binding = createSolanaSeedVaultBinding(solana);
 * ```
 */
export function createSolanaSeedVaultBinding(
  client: SolanaSeedVaultClient,
  options: AndroidSeedVaultBindingOptions = {},
): SeedVaultBinding {
  const { authorize = true } = options;

  const list = async (): Promise<(SeedVaultKey & { address: string })[]> => {
    if (!client.isInstalled()) unavailable("the Solana Mobile Seed Vault app is not installed");
    let seeds = await client.getAuthorizedSeeds();
    if (seeds.length === 0 && authorize && client.hasUnauthorizedSeeds()) {
      await client.authorizeSeed();
      seeds = await client.getAuthorizedSeeds();
    }
    return seeds.flatMap((seed) =>
      seed.accounts.map((account) => ({
        id: `${seed.authToken}/${account.id}`,
        algorithm: "Ed25519" as const,
        publicKey: fromBase58(account.address),
        name: account.name ?? seed.name,
        address: account.address,
      })),
    );
  };

  const index = createKeyIndex(list);

  return {
    keys: index.keys,

    async sign({ id, data, intent }) {
      const address = await index.resolve(id);
      return intent === "transaction"
        ? client.signTransaction(address, data)
        : client.signMessage(address, data);
    },
  };
}
