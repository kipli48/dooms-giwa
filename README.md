# Dooms Giwa

A GIWA Sepolia launchpad UI scaffold using the exact Ammora SDK pin `@ammora-protocol/sdk@0.4.4` and the SDK's `giwaSepoliaAutoRouteDeployment` catalog (chain ID 91342).

> Testnet software only. Ammora describes the SDK as beta testnet software and says the protocol has not completed an independent security audit. Do not use real funds.

## Local setup

Requirements: Node.js 22 or 24, npm, and an EIP-1193 wallet such as MetaMask.

```bash
npm install --save-exact @ammora-protocol/sdk@0.4.4 viem@2.55.18
npm install
npm run dev
```

Open the Vite URL, connect a wallet, and switch/add GIWA Sepolia when prompted. The app reads the SDK deployment catalog and verifies the configured RPC reports chain 91342.

## Testnet walkthrough

1. Fund a throwaway testnet wallet with GIWA Sepolia native gas currency.
2. Connect the wallet. Never enter a private key into this app.
3. Register a launch Config using the official Ammora Config workflow and review its complete economics, token supply, quote asset, graduation reserves, recipients and fee schedule. Record the confirmed Config ID.
4. Paste the confirmed Config ID and enter the token name, symbol and metadata URI. Review the unsigned creation request. Only then click the explicit wallet-signature confirmation.
5. After the receipt is confirmed, record the token and ALC curve addresses. Load the curve state before enabling a trade.
6. Enter exact raw input units for buy/sell. Inspect the SDK quote, fill classification, slippage floor, approval target and gas budget before signing. Do not trade on `terminal-dust`, `wouldLeaveTerminalDust`, or partial-sell warnings.
7. At the graduation boundary, reconcile the final buy receipt first. Preview migration separately; show a graduated pool only after the migration receipt is canonical and `canonicalPool` is resolved.

## Fee policy

The project preference is 1.5%. This is not a protocol authorization. The UI attempts to read SDK-exported GIWA fee presets and only permits a matching preset. If the SDK does not expose an approved preset catalog, the app shows that no fee is selectable and does not invent a fee schedule. The operator must choose a supported preset from the reviewed launch configuration before Config creation is enabled.

## Transaction safety

- Catalog addresses are imported from the SDK, not hard-coded.
- Wallet keys remain in the wallet provider.
- UI transaction actions first create an unsigned preview.
- The user must explicitly confirm before `wallet.sendTransaction` is called.
- Gas estimate and gas-price snapshot are shown; final wallet prompts remain authoritative.
- ERC-20 approvals are not silently submitted. Review and confirm them as separate actions.
- A submitted transaction is not marked complete until its receipt is confirmed.

## Important integration note

Ammora's public launchpad guide currently documents the V4 lifecycle against SDK 0.4.3, while npm publishes SDK 0.4.4. This app pins 0.4.4 as requested and imports its documented deployment catalog and builder/client exports. Since 0.x builder signatures can change and the 0.4.4 release notes focus on ALMM routing, the narrow transaction adapter is intentionally fail-closed: it refuses to create a preview if the installed SDK does not return a recognizable unsigned request. Before productionizing, reconcile the 0.4.4 installed `.d.ts` signatures with `src/ui/App.tsx` builder payloads, and use the full SDK quote/inspection lifecycle (`inspectExactInputAtBlock`, strict quote, simulation, prepared execution) for every swap. Never bypass the SDK with guessed contract addresses or fee values.

## Documentation

- [Ammora launchpad builder guide](https://docs.ammora.org/guides/launchpad)
- [Ammora SDK quickstart and deployment catalog](https://docs.ammora.org/guides/sdk-quickstart)
- [Ammora fee-sharing guide](https://docs.ammora.org/guides/fee-sharing)
- [SDK npm package](https://www.npmjs.com/package/@ammora-protocol/sdk)
