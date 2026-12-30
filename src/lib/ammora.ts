import {
  giwaSepoliaAutoRouteDeployment,
  AmmoraV4LaunchCurveClient,
  AmmoraSwapClient,
  buildCreateAmmoraV4Config,
  buildCreateAmmoraV4Launch,
} from '@ammora-protocol/sdk';
import { createPublicClient, custom, defineChain, http, type Address, type PublicClient, type WalletClient } from 'viem';

// Use the SDK's reviewed deployment catalog. Never paste a factory/registry address here.
export const deployment = giwaSepoliaAutoRouteDeployment;
if (deployment.chain.id !== 91342 || deployment.contracts.launch.protocolVersion !== 4) {
  throw new Error('The installed SDK catalog does not expose the reviewed GIWA Sepolia V4 deployment.');
}

export const giwaChain = defineChain({
  id: deployment.chain.id,
  name: deployment.chain.name,
  nativeCurrency: deployment.chain.nativeCurrency,
  rpcUrls: { default: { http: deployment.chain.rpcUrls } },
});

export const publicClient = createPublicClient({ chain: giwaChain, transport: http() });
export const sdkClients = { AmmoraV4LaunchCurveClient, AmmoraSwapClient };
export const sdkBuilders = { buildCreateAmmoraV4Config, buildCreateAmmoraV4Launch };

export async function connectInjectedWallet(): Promise<{ account: Address; wallet: WalletClient }> {
  const provider = (window as any).ethereum;
  if (!provider) throw new Error('No injected wallet found. Install MetaMask or another EIP-1193 wallet.');
  const wallet = (await import('viem')).createWalletClient({ chain: giwaChain, transport: custom(provider) });
  const [account] = await wallet.requestAddresses();
  const chainId = await wallet.getChainId();
  if (chainId !== 91342) {
    try { await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x164ce' }] }); }
    catch (e: any) {
      if (e?.code !== 4902) throw e;
      await provider.request({ method: 'wallet_addEthereumChain', params: [{
        chainId: '0x164ce', chainName: 'GIWA Sepolia', nativeCurrency: deployment.chain.nativeCurrency,
        rpcUrls: deployment.chain.rpcUrls,
      }] });
    }
  }
  return { account, wallet };
}

export type FeePreset = { label: string; percent: number; bps: number };
// Fee values are intentionally not guessed. They must be read from the SDK-approved config/preset.
export type ConfigRegistrationPlan = {
  templateId: bigint;
  snapshotBlock: bigint;
  owner: Address;
  config: any;
  curve: readonly any[];
  data: `0x${string}`;
  economics: {
    saleAllocationRaw: bigint;
    grossMigrationBaseRaw: bigint;
    grossMigrationQuoteRaw: bigint;
    migrationQuoteFeeRaw: bigint;
    quoteSurplusToProtocolRaw: bigint;
    lockedBaseRaw: bigint;
    totalSupplyRaw: bigint;
  };
};

export async function previewConfigRegistration(
  templateIdInput: string,
  saleSupplyInput: string,
  quoteThresholdInput: string,
  owner: Address,
): Promise<ConfigRegistrationPlan> {
  if (!/^\\d+$/.test(templateIdInput) || BigInt(templateIdInput) <= 0n) {
    throw new Error('Template Config ID must be a positive integer.');
  }
  if (!/^\\d+$/.test(saleSupplyInput) || BigInt(saleSupplyInput) <= 0n) {
    throw new Error('Sale supply must be a positive raw integer.');
  }
  if (!/^\\d+$/.test(quoteThresholdInput) || BigInt(quoteThresholdInput) <= 0n) {
    throw new Error('Migration quote threshold must be a positive raw integer.');
  }

  const sdk = await import('@ammora-protocol/sdk') as any;
  const contracts = deployment.contracts.launch;
  const snapshotBlock = await publicClient.getBlockNumber();
  await sdk.verifyAmmoraV4CoreAtBlock(publicClient, {
    configRegistry: contracts.configRegistry,
    launchFactory: contracts.factory,
    graduationAdapter: contracts.graduationAdapter,
    feePolicy: contracts.feePolicy,
  }, snapshotBlock);

  const template = await sdk.getAmmoraV4ConfigAtBlock(
    publicClient,
    contracts.configRegistry,
    BigInt(templateIdInput),
    snapshotBlock,
  );
  if (!template?.enabled) throw new Error('Template Config is disabled or unavailable.');
  if (Number(template.config.migrationMode) !== Number(sdk.AmmoraV4MigrationMode.Concentrated)) {
    throw new Error('This registration flow currently supports only a verified Concentrated graduation template.');
  }

  const saleSupply = BigInt(saleSupplyInput);
  const migrationQuoteThreshold = BigInt(quoteThresholdInput);
  const curve = sdk.buildSingleSegmentCurve(
    template.config.startSqrtPrice,
    saleSupply,
    migrationQuoteThreshold,
  );
  const segment = curve[0];
  if (!segment) throw new Error('SDK returned no curve segment.');

  const range = {
    sqrtPriceX64: segment.upperSqrtPrice,
    sqrtMinPriceX64: segment.lowerSqrtPrice,
    sqrtMaxPriceX64: segment.upperSqrtPrice * 2n,
  };
  const quoteFee = migrationQuoteThreshold * BigInt(template.config.migrationQuoteFeeBps) / 10_000n;
  const quoteAfterFee = migrationQuoteThreshold - quoteFee;
  const destination = sdk.concentratedDepositQuote(range, { quoteAmount: quoteAfterFee });
  const vesting = template.config.lockedBaseVesting;
  const lockedBase = vesting.cliffUnlockAmount + vesting.amountPerPeriod * BigInt(vesting.numberOfPeriods);
  const config = {
    ...template.config,
    totalSupply: saleSupply + destination.baseAmount + lockedBase,
    migrationQuoteThreshold,
    migrationBaseThreshold: destination.baseAmount,
    postMigrationSqrtMinPrice: range.sqrtMinPriceX64,
    postMigrationSqrtMaxPrice: range.sqrtMaxPriceX64,
    postMigrationLiquidity: destination.liquidity,
  };
  sdk.assertAmmoraV4Config(config, curve);
  const built = sdk.buildCreateAmmoraV4Config(config, curve, owner);
  if (!built?.data || !/^0x[0-9a-fA-F]+$/.test(built.data)) {
    throw new Error('SDK did not return valid Config registration calldata.');
  }
  return {
    templateId: BigInt(templateIdInput),
    snapshotBlock,
    owner,
    config,
    curve,
    data: built.data,
    economics: {
      saleAllocationRaw: saleSupply,
      grossMigrationBaseRaw: destination.baseAmount,
      grossMigrationQuoteRaw: destination.quoteAmount,
      migrationQuoteFeeRaw: quoteFee,
      quoteSurplusToProtocolRaw: quoteAfterFee - destination.quoteAmount,
      lockedBaseRaw: lockedBase,
      totalSupplyRaw: config.totalSupply,
    },
  };
}

export async function registerConfig(
  wallet: WalletClient,
  account: Address,
  plan: ConfigRegistrationPlan,
) {
  const contracts = deployment.contracts.launch;
  const hash = await wallet.sendTransaction({
    account,
    chain: giwaChain,
    to: contracts.configRegistry,
    data: plan.data,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`Config registration reverted: ${hash}`);

  const sdk = await import('@ammora-protocol/sdk') as any;
  const created = sdk.parseAmmoraV4ConfigCreatedReceipt(receipt, contracts.configRegistry);
  const confirmed = await sdk.getAmmoraV4ConfigAtBlock(
    publicClient,
    contracts.configRegistry,
    created.configId,
    receipt.blockNumber,
  );
  if (
    confirmed.configHash !== created.configHash
    || confirmed.identity.owner.toLowerCase() !== created.owner.toLowerCase()
    || confirmed.identity.feeClaimer.toLowerCase() !== created.feeClaimer.toLowerCase()
  ) {
    throw new Error('Receipt-bound Config identity does not match Registry storage. Preserve the transaction hash for investigation.');
  }
  return {
    configId: created.configId.toString(),
    configHash: created.configHash,
    owner: created.owner,
    feeClaimer: created.feeClaimer,
    transactionHash: hash,
    blockNumber: receipt.blockNumber.toString(),
  };
}

// The launch guide documents these SDK builders/clients. Exact builder payloads are kept
// behind this narrow adapter so SDK 0.x ABI changes cannot silently create guessed calldata.
// UI actions stay preview-only unless the adapter returns a validated unsigned request.
export function assertSdkExports() {
  if (typeof buildCreateAmmoraV4Config !== 'function' || typeof buildCreateAmmoraV4Launch !== 'function') {
    throw new Error('Required Ammora V4 launch builders are missing from this SDK release.');
  }
}

export function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
