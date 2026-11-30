import { describe, expect, it, vi } from "vitest";

import { createAlgorandSeedVaultBinding, createSolanaSeedVaultBinding } from "./android.ts";
import { SeedVaultRejectedError, SeedVaultUnavailableError } from "./errors.ts";
import type { AlgorandSeedVaultClient, SolanaSeedVaultClient } from "./types.ts";

const data = new Uint8Array([1, 2, 3]);
const sig = new Uint8Array([9]);

function algorandClient(over: Partial<AlgorandSeedVaultClient> = {}): AlgorandSeedVaultClient {
  return {
    isInstalled: () => true,
    isConnected: () => false,
    bind: vi.fn(async () => true),
    getAuthorizedSeeds: vi.fn(async () => [
      { id: 1, name: "Main", accounts: [{ index: 0, address: "ADDR", publicKey: "AQID" }] },
    ]),
    authorizeApp: vi.fn(async () => true),
    confirmSignBytes: vi.fn(async () => true),
    signBytes: vi.fn(async () => sig),
    confirmSignTransaction: vi.fn(async () => true),
    signTransaction: vi.fn(async () => sig),
    confirmSignTransactions: vi.fn(async () => true),
    getConstants: () => ({ MAX_BATCH_TRANSACTIONS: 16 }),
    ...over,
  };
}

describe("createAlgorandSeedVaultBinding", () => {
  it("lists Falcon keys without exposing the address", async () => {
    const client = algorandClient();
    const keys = await createAlgorandSeedVaultBinding(client).keys();
    expect(client.bind).toHaveBeenCalled();
    expect(keys).toEqual([{ id: "1/0", algorithm: "Falcon-1024", publicKey: data, name: "Main" }]);
  });

  it("rejects when the service is not installed", async () => {
    const binding = createAlgorandSeedVaultBinding(algorandClient({ isInstalled: () => false }));
    await expect(binding.keys()).rejects.toBeInstanceOf(SeedVaultUnavailableError);
  });

  it("authorizes the app when no seed is authorized", async () => {
    const seeds = [{ id: 2, name: "S", accounts: [] }];
    const getAuthorizedSeeds = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(seeds);
    const client = algorandClient({ getAuthorizedSeeds });
    await createAlgorandSeedVaultBinding(client).keys();
    expect(client.authorizeApp).toHaveBeenCalled();
    expect(getAuthorizedSeeds).toHaveBeenCalledTimes(2);
  });

  it("confirms then signs, using the address behind the id", async () => {
    const client = algorandClient();
    const binding = createAlgorandSeedVaultBinding(client);
    expect(await binding.sign({ id: "1/0", data, intent: "bytes" })).toBe(sig);
    expect(client.confirmSignBytes).toHaveBeenCalledWith("ADDR", data);
    expect(await binding.sign({ id: "1/0", data, intent: "transaction" })).toBe(sig);
    expect(client.signTransaction).toHaveBeenCalledWith("ADDR", data);
  });

  it("returns null when the user declines", async () => {
    const client = algorandClient({ confirmSignBytes: vi.fn(async () => false) });
    const binding = createAlgorandSeedVaultBinding(client);
    expect(await binding.sign({ id: "1/0", data, intent: "bytes" })).toBeNull();
    expect(client.signBytes).not.toHaveBeenCalled();
  });

  it("rejects an unknown key id", async () => {
    const binding = createAlgorandSeedVaultBinding(algorandClient());
    await expect(binding.sign({ id: "9/9", data, intent: "bytes" })).rejects.toBeInstanceOf(
      SeedVaultRejectedError,
    );
  });

  it("approves a transaction group once", async () => {
    const client = algorandClient();
    const binding = createAlgorandSeedVaultBinding(client);
    const signed = await binding.signBatch?.({
      id: "1/0",
      data: [data, data],
      intent: "transaction",
    });
    expect(signed).toEqual([sig, sig]);
    expect(client.confirmSignTransactions).toHaveBeenCalledTimes(1);
    expect(binding.maxBatchSize).toBe(16);
  });

  it("approves byte payloads one by one in a batch", async () => {
    const client = algorandClient();
    const binding = createAlgorandSeedVaultBinding(client);
    await binding.signBatch?.({ id: "1/0", data: [data, data], intent: "bytes" });
    expect(client.confirmSignBytes).toHaveBeenCalledTimes(2);
  });

  it("returns null for a declined group", async () => {
    const client = algorandClient({ confirmSignTransactions: vi.fn(async () => false) });
    const binding = createAlgorandSeedVaultBinding(client);
    expect(
      await binding.signBatch?.({ id: "1/0", data: [data], intent: "transaction" }),
    ).toBeNull();
  });
});

describe("createSolanaSeedVaultBinding", () => {
  const client = (over: Partial<SolanaSeedVaultClient> = {}): SolanaSeedVaultClient => ({
    isInstalled: () => true,
    hasUnauthorizedSeeds: () => false,
    getAuthorizedSeeds: vi.fn(async () => [
      { authToken: 5, name: "Sol", accounts: [{ id: 0, address: "2", name: null }] },
    ]),
    authorizeSeed: vi.fn(async () => 5),
    signMessage: vi.fn(async () => sig),
    signTransaction: vi.fn(async () => sig),
    ...over,
  });

  it("lists Ed25519 keys with the decoded base58 address as public key", async () => {
    // "2" is base58 for the single byte 0x01.
    const keys = await createSolanaSeedVaultBinding(client()).keys();
    expect(keys).toEqual([
      { id: "5/0", algorithm: "Ed25519", publicKey: new Uint8Array([1]), name: "Sol" },
    ]);
  });

  it("authorizes a seed when only unauthorized ones exist", async () => {
    const getAuthorizedSeeds = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const c = client({ getAuthorizedSeeds, hasUnauthorizedSeeds: () => true });
    await createSolanaSeedVaultBinding(c).keys();
    expect(c.authorizeSeed).toHaveBeenCalled();
  });

  it("signs messages and transactions by intent", async () => {
    const c = client();
    const binding = createSolanaSeedVaultBinding(c);
    await binding.sign({ id: "5/0", data, intent: "bytes" });
    await binding.sign({ id: "5/0", data, intent: "transaction" });
    expect(c.signMessage).toHaveBeenCalledWith("2", data);
    expect(c.signTransaction).toHaveBeenCalledWith("2", data);
    expect(binding.signBatch).toBeUndefined();
  });
});
