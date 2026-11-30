import { describe, expect, it, vi } from "vitest";

vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => null }));

import * as seedVault from "./index.ts";
import { createAlgorandSeedVaultBinding, createSolanaSeedVaultBinding } from "../android.ts";

describe("native module without a linked Android module", () => {
  it("reports unsupported and not installed", () => {
    expect(seedVault.isSupported()).toBe(false);
    expect(seedVault.isInstalled()).toBe(false);
    expect(seedVault.solana.isSupported()).toBe(false);
  });

  it("rejects calls that need the module", () => {
    expect(() => seedVault.bind()).toThrow(/only available on Android/);
    expect(() => seedVault.solana.getAuthorizedSeeds()).toThrow(/only available on Android/);
  });

  it("satisfies the binding client interfaces", () => {
    expect(createAlgorandSeedVaultBinding(seedVault).keys).toBeTypeOf("function");
    expect(createSolanaSeedVaultBinding(seedVault.solana).keys).toBeTypeOf("function");
  });
});
