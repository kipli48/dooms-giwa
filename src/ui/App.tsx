import { useEffect, useState } from 'react';
import type { Address } from 'viem';
import { deployment, publicClient, connectInjectedWallet, previewConfigRegistration, registerConfig, formatError, type ConfigRegistrationPlan } from '../lib/ammora';

type Preview = { title: string; target: string; value: string; data: string; fees: string[]; note: string };
const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-4)}`;

export default function App() {
  const [account, setAccount] = useState<Address | null>(null);
  const [showLaunchpad, setShowLaunchpad] = useState(false);
  const [wallet, setWallet] = useState<any>(null);
  const [status, setStatus] = useState('Checking the SDK deployment catalog…');
  const [networkOk, setNetworkOk] = useState(false);
  const [templateId, setTemplateId] = useState('');
  const [saleSupplyRaw, setSaleSupplyRaw] = useState('');
  const [quoteThresholdRaw, setQuoteThresholdRaw] = useState('');
  const [configPlan, setConfigPlan] = useState<ConfigRegistrationPlan | null>(null);
  const [registeredConfig, setRegisteredConfig] = useState<{configId:string;configHash:string;owner:string;feeClaimer:string;transactionHash:string;blockNumber:string} | null>(null);
  const [configId, setConfigId] = useState('');
  const [token, setToken] = useState({ name: '', symbol: '', metadataURI: '' });
  const [curve, setCurve] = useState('');
  const [amount, setAmount] = useState('');
  const [tradeSide, setTradeSide] = useState<'buy'|'sell'>('buy');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [market, setMarket] = useState<any>(null);
  const [graduation, setGraduation] = useState('Connect a wallet and load a curve to inspect graduation state.');

  useEffect(() => {
    (async () => {
      try {
        const id = await publicClient.getChainId();
        if (id !== 91342) throw new Error(`RPC returned chain ${id}; expected 91342.`);
        setNetworkOk(true);
        setStatus('GIWA Sepolia deployment verified. Connect a wallet to continue.');
      } catch (e) { setStatus(`Deployment check failed: ${formatError(e)}`); }
    })();
  }, []);


  async function connect() {
    setBusy(true);
    try { const result = await connectInjectedWallet(); setAccount(result.account); setWallet(result.wallet); setStatus('Wallet connected.'); }
    catch (e) { setStatus(formatError(e)); }
    finally { setBusy(false); }
  }

  async function previewConfig() {
    if (!account) { setStatus('Connect the Config owner wallet first.'); return; }
    setBusy(true);
    setConfigPlan(null);
    setRegisteredConfig(null);
    try {
      const plan = await previewConfigRegistration(templateId, saleSupplyRaw, quoteThresholdRaw, account);
      setConfigPlan(plan);
      setStatus('Config preview validated by the Ammora SDK. No transaction has been sent.');
    } catch (e) {
      setStatus(`Config preview failed safely: ${formatError(e)}`);
    } finally { setBusy(false); }
  }

  async function submitConfig() {
    if (!account || !wallet || !configPlan) { setStatus('Connect the Config owner wallet and preview a Config first.'); return; }
    if (configPlan.owner.toLowerCase() !== account.toLowerCase()) { setStatus('The connected wallet differs from the previewed Config owner. Preview again.'); return; }
    const ok = window.confirm(
      `Register immutable Config on GIWA Sepolia?\\nTemplate: #${configPlan.templateId}\\nSale supply (raw): ${configPlan.economics.saleAllocationRaw}\\nMigration quote threshold (raw): ${configPlan.config.migrationQuoteThreshold}\\nPartner fee recipient: ${configPlan.config.partnerRecipient}\\n\\nThis is an on-chain transaction. Review the wallet prompt carefully.`
    );
    if (!ok) return;
    setBusy(true);
    try {
      const result = await registerConfig(wallet, account, configPlan);
      setRegisteredConfig(result);
      setConfigId(result.configId);
      setStatus(`Config #${result.configId} registered and verified at receipt block ${result.blockNumber}.`);
      setConfigPlan(null);
    } catch (e) {
      setStatus(`Config registration requires review: ${formatError(e)}`);
    } finally { setBusy(false); }
  }

  async function loadMarket() {
    if (!curve.trim()) return;
    setBusy(true);
    try {
      // A real market read is only enabled through the SDK's curve client. No synthetic reserve/price data.
      const sdk = await import('@ammora-protocol/sdk') as any;
      const Client = sdk.AmmoraV4LaunchCurveClient;
      if (!Client) throw new Error('AmmoraV4LaunchCurveClient is unavailable in the installed SDK.');
      const client = await (Client.create?.({ publicClient, chainId: 91342, curve: curve as Address }) ?? new Client(publicClient, curve as Address));
      const state = await (client.getState?.() ?? client.readState?.());
      if (!state) throw new Error('The SDK client did not return curve state. Check the curve address and SDK adapter.');
      setMarket(state);
      const stateCode = Number(state.status ?? state.curveStatus ?? -1);
      setGraduation(stateCode === 1 ? 'Active — bonding-curve trading' : stateCode === 2 ? 'Ready to migrate — final fill confirmed; migration is a separate transaction' : stateCode === 3 ? `Graduated — canonical pool: ${state.canonicalPool ?? 'read from receipt'}` : `Curve status ${stateCode}`);
      setStatus('Market state loaded from the SDK.');
    } catch (e) { setMarket(null); setStatus(`Market read unavailable: ${formatError(e)}`); }
    finally { setBusy(false); }
  }

  async function makePreview(kind: 'create-token'|'trade'|'graduate') {
    if (!account || !wallet) { setStatus('Connect a wallet first.'); return; }
    if (kind === 'create-token' && (!configId || !token.name || !token.symbol || !token.metadataURI)) { setStatus('Enter a confirmed Config ID, token name, symbol and metadata URI.'); return; }
    if (kind === 'trade' && (!curve || !amount)) { setStatus('Enter a curve address and raw input amount.'); return; }
    setBusy(true);
    try {
      const sdk = await import('@ammora-protocol/sdk') as any;
      let unsigned: any;
      let title = '';
      if (kind === 'create-token') {
        if (typeof sdk.buildCreateAmmoraV4Launch !== 'function') throw new Error('SDK launch builder not available.');
        title = 'Create token + bonding curve';
        // Builder input deliberately not fabricated: the immutable Config and token fields are shown for review.
        unsigned = await sdk.buildCreateAmmoraV4Launch({ configId: BigInt(configId), name: token.name, symbol: token.symbol, metadataURI: token.metadataURI, creator: account });
      } else if (kind === 'trade') {
        const Client = sdk.AmmoraSwapClient;
        if (!Client) throw new Error('AmmoraSwapClient is unavailable.');
        const swap = await (Client.create?.({ publicClient, chainId: 91342 }) ?? new Client(publicClient));
        unsigned = await swap.prepareExactIn({ model: 'dbc', pool: curve as Address, tokenIn: tradeSide === 'buy' ? market?.quoteToken : market?.baseToken, amountIn: BigInt(amount), recipient: account });
        title = `${tradeSide.toUpperCase()} exact input`;
      } else {
        const Client = sdk.AmmoraV4LaunchCurveClient;
        const launchCurve = await (Client.create?.({ publicClient, chainId: 91342, curve: curve as Address }) ?? new Client(publicClient, curve as Address));
        unsigned = await launchCurve.planMigrateAtBlock({ account, blockNumber: await publicClient.getBlockNumber() });
        title = 'Graduate / migrate curve';
      }
      const tx = unsigned?.request ?? unsigned?.transaction ?? unsigned;
      if (!tx || typeof tx !== 'object' || !('to' in tx) || !('data' in tx)) throw new Error('SDK did not return a recognizable unsigned transaction request; signing is disabled.');
      const gas = tx.gas ? BigInt(tx.gas) : await publicClient.estimateGas({ account, to: tx.to, data: tx.data, value: tx.value });
      const gasPrice = await publicClient.getGasPrice();
      const maxGas = gas * gasPrice;
      setPreview({ title, target: String(tx.to), value: String(tx.value ?? 0n), data: String(tx.data), fees: [`Estimated network fee ceiling: ${maxGas.toString()} wei`, `Gas limit: ${gas.toString()}`, `Gas price snapshot: ${gasPrice.toString()} wei`], note: 'Unsigned preview only. Requote and simulate at the latest block before signing. Any ERC-20 approval is a separate transaction and must be reviewed independently.' });
      setStatus('Unsigned transaction plan ready. Nothing has been sent.');
    } catch (e) { setPreview(null); setStatus(`Preview failed safely: ${formatError(e)}`); }
    finally { setBusy(false); }
  }

  async function confirmAndSign() {
    if (!preview || !wallet || !account) return;
    if (!window.confirm(`Sign ${preview.title}?\n\nTarget: ${preview.target}\nValue: ${preview.value} wei\n\nThis opens your wallet. Review the final wallet prompt carefully.`)) return;
    setBusy(true);
    try {
      const hash = await wallet.sendTransaction({ account, to: preview.target, data: preview.data as `0x${string}`, value: BigInt(preview.value) });
      setStatus(`Submitted ${hash}. Waiting for receipt…`);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      setStatus(receipt.status === 'success' ? `Confirmed: ${hash}` : `Transaction reverted: ${hash}`);
      setPreview(null);
    } catch (e) { setStatus(`Wallet/send error: ${formatError(e)}`); }
    finally { setBusy(false); }
  }

  if (!showLaunchpad) return <main className="landing-shell">
    <header className="landing-nav">
      <a className="landing-brand" href="#top"><span className="landing-logo">DG</span><span><b>DOOMS GIWA</b><small>GIWA SEPOLIA TOKEN LAUNCHPAD</small></span></a>
      <nav><a href="#features">Features</a><a href="#process">How it works</a><a href="https://github.com/kipli48/dooms-giwa" target="_blank" rel="noreferrer">Docs ↗</a></nav>
      <div className="landing-actions"><span className="chain-pill"><i/> GIWA SEPOLIA</span><button className="landing-connect" onClick={connect} disabled={busy}>{account ? short(account) : 'Connect wallet'}</button></div>
    </header>
    <section className="landing-hero" id="top">
      <div className="landing-copy">
        <div className="landing-kicker"><span/> AMMORA V4 · COMMUNITY LAUNCHPAD</div>
        <h1>Build boldly.<br/><em>Launch onchain.</em></h1>
        <p>Bring your token idea to life on GIWA Sepolia. Create, launch, and grow with a transparent bonding-curve experience powered by Ammora.</p>
        <div className="landing-cta"><button onClick={()=>setShowLaunchpad(true)}>Launch App <b>↗</b></button><a href="#process">Explore how it works <span>↓</span></a></div>
        <div className="landing-proof"><span><b>91342</b> CHAIN ID</span><span><b>0.4.4</b> AMMORA SDK</span><span><b>TESTNET</b> ENVIRONMENT</span></div>
      </div>
      <div className="guardian-stage" aria-label="Original GIWA Cyber Guardian robot mascot illustration">
        <div className="guardian-orbit orbit-one"/><div className="guardian-orbit orbit-two"/>
        <div className="guardian-glow"/>
        <div className="guardian-bot">
          <div className="bot-antenna"/><div className="bot-ear ear-left"/><div className="bot-ear ear-right"/>
          <div className="bot-head"><div className="bot-visor"><i/><i/></div><div className="bot-smile"/></div>
          <div className="bot-neck"/><div className="bot-body"><div className="bot-core">DG</div><div className="bot-panel"/></div>
          <div className="bot-arm arm-left"/><div className="bot-arm arm-right"/>
        </div>
        <div className="guardian-chip chip-top"><span>✦</span> GIWA CYBER GUARDIAN</div>
        <div className="guardian-chip chip-bottom"><i/> SECURE · TRANSPARENT · ONCHAIN</div>
        <div className="guardian-spark spark-a">✧</div><div className="guardian-spark spark-b">✦</div>
      </div>
      <div className="hero-bottomline"><span>01 — THE LAUNCHPAD</span><span>BUILD <b>·</b> LAUNCH <b>·</b> GROW</span></div>
    </section>
    <section className="landing-features" id="features">
      <div className="section-intro"><small>THE ECOSYSTEM</small><h2>Everything starts<br/>with an idea.</h2><p>A focused launch flow for creators and communities — from token setup to market activity.</p></div>
      <div className="feature-grid">
        <article><span className="feature-no">01</span><div className="feature-icon">◇</div><h3>Create</h3><p>Prepare token details and review the confirmed launch configuration before creating.</p></article>
        <article><span className="feature-no">02</span><div className="feature-icon">↗</div><h3>Launch</h3><p>Launch through the Ammora-powered flow with wallet-controlled transaction review.</p></article>
        <article><span className="feature-no">03</span><div className="feature-icon">⌁</div><h3>Grow</h3><p>Inspect bonding-curve state, trade quotes, and graduation status from one workspace.</p></article>
      </div>
    </section>
    <section className="landing-process" id="process"><div><small>READY WHEN YOU ARE</small><h2>Your next onchain<br/><em>chapter starts here.</em></h2></div><button onClick={()=>setShowLaunchpad(true)}>Enter Launchpad <b>↗</b></button></section>
    <footer className="landing-footer"><a className="landing-brand" href="#top"><span className="landing-logo">DG</span><span><b>DOOMS GIWA</b><small>BUILD · LAUNCH · GROW</small></span></a><span>GIWA SEPOLIA · TESTNET ONLY</span><span>© 2026 DOOMS GIWA</span></footer>
  </main>;

  return <main className="shell">
    <header className="topbar"><div className="brand"><button className="back-home" onClick={()=>setShowLaunchpad(false)}>← Home</button><div className="brandmark">D</div><div><b>DOOMS GIWA</b><span>COMMUNITY TOKEN LAUNCHPAD</span></div></div><div className="top-actions"><span className={`network ${networkOk?'ok':''}`}><i/>GIWA SEPOLIA · 91342</span><button className="connect" onClick={connect} disabled={busy}>{account ? short(account) : 'Connect wallet'}</button></div></header>
    <section className="hero"><div className="eyebrow">AMMORA V4 · BONDING CURVE LAUNCHES</div><h1>Launch the next<br/><em>onchain story.</em></h1><p>Create tokens, trade on their bonding curves, and track graduation — powered by the Ammora SDK.</p><div className="hero-meta"><span>SDK <b>0.4.4</b></span><span>CHAIN <b>91342</b></span><span>MODE <b>TESTNET</b></span></div></section>
    <div className="status"><span className="pulse"/>{status}</div>
    <section className="grid">
      <article className="panel wide"><div className="panel-head"><div><small>01 / ISSUANCE</small><h2>Create a token</h2></div><span className="tag">CREATOR</span></div><label>Registered Config ID<input value={configId} onChange={e=>setConfigId(e.target.value)} placeholder="Confirmed on-chain Config ID"/></label><div className="two"><label>Token name<input value={token.name} onChange={e=>setToken({...token,name:e.target.value})} placeholder="Dooms Token"/></label><label>Symbol<input value={token.symbol} onChange={e=>setToken({...token,symbol:e.target.value.toUpperCase()})} placeholder="DOOM" maxLength={12}/></label></div><label>Metadata URI<input value={token.metadataURI} onChange={e=>setToken({...token,metadataURI:e.target.value})} placeholder="ipfs://… or https://…"/></label><button className="primary" disabled={!networkOk||busy} onClick={()=>makePreview('create-token')}>Preview token creation <b>↗</b></button><p className="hint">Requires a confirmed Config ID. Config economics are immutable; token issuance uses the connected Creator wallet.</p></article>
      <article className="panel"><div className="panel-head"><div><small>02 / CONFIG REGISTRATION</small><h2>Launch policy</h2></div><span className="tag">OPERATOR</span></div><label>Template Config ID<input value={templateId} onChange={e=>{setTemplateId(e.target.value);setConfigPlan(null);}} placeholder="Existing, enabled Config ID" inputMode="numeric"/></label><label>Sale supply · raw integer units<input value={saleSupplyRaw} onChange={e=>{setSaleSupplyRaw(e.target.value);setConfigPlan(null);}} placeholder="Read token decimals and policy first" inputMode="numeric"/></label><label>Migration quote threshold · raw integer units<input value={quoteThresholdRaw} onChange={e=>{setQuoteThresholdRaw(e.target.value);setConfigPlan(null);}} placeholder="Read quote asset decimals and target" inputMode="numeric"/></label><p className="hint">This flow clones an enabled Concentrated-graduation template. Fee policy, Partner recipient, vesting and other coupled terms are inherited from that template. Review them before registering.</p><button className="primary" disabled={!account||busy||!templateId||!saleSupplyRaw||!quoteThresholdRaw} onClick={previewConfig}>Preview Config registration <b>↗</b></button>{configPlan && <div className="config-review"><b>SDK validation passed — review before signing</b><p>Owner: {configPlan.owner}</p><p>Partner recipient: {configPlan.config.partnerRecipient}</p><p>Sale allocation: {configPlan.economics.saleAllocationRaw.toString()} raw</p><p>Migration base reserve: {configPlan.economics.grossMigrationBaseRaw.toString()} raw</p><p>Migration quote fee: {configPlan.economics.migrationQuoteFeeRaw.toString()} raw</p><p>Total supply: {configPlan.economics.totalSupplyRaw.toString()} raw</p><p>Snapshot block: {configPlan.snapshotBlock.toString()}</p><details><summary>Inspect complete inherited Config policy</summary><pre className="market-json">{JSON.stringify(configPlan.config,(key,value)=>typeof value==='bigint'?value.toString():value,2)}</pre><pre className="market-json">{JSON.stringify(configPlan.curve,(key,value)=>typeof value==='bigint'?value.toString():value,2)}</pre></details><button className="primary" disabled={busy} onClick={submitConfig}>Register Config with wallet <b>↗</b></button></div>}{registeredConfig && <div className="success-note"><b>Config #{registeredConfig.configId} registered</b><p>Hash: {registeredConfig.configHash}</p><p>Tx: {registeredConfig.transactionHash}</p></div>}</article>
      <article className="panel wide"><div className="panel-head"><div><small>03 / MARKET</small><h2>Bonding curve</h2></div><span className="tag">TRADING</span></div><label>Curve address<input value={curve} onChange={e=>setCurve(e.target.value)} placeholder="0x… confirmed ALC curve"/></label><div className="market-row"><button className="secondary" onClick={loadMarket} disabled={busy||!curve}>Load market state</button><span className="hint">No synthetic prices or reserves are displayed.</span></div>{market && <pre className="market-json">{JSON.stringify(market,(k,v)=>typeof v==='bigint'?v.toString():v,2)}</pre>}<div className="trade-box"><div className="segmented"><button className={tradeSide==='buy'?'active':''} onClick={()=>setTradeSide('buy')}>Buy</button><button className={tradeSide==='sell'?'active':''} onClick={()=>setTradeSide('sell')}>Sell</button></div><label>Input amount · raw integer units<input value={amount} onChange={e=>setAmount(e.target.value)} inputMode="numeric" placeholder="1000000000000000000"/></label><button className="primary" disabled={!market||busy} onClick={()=>makePreview('trade')}>Quote & preview trade <b>↗</b></button></div></article>
      <article className="panel"><div className="panel-head"><div><small>04 / GRADUATION</small><h2>Market lifecycle</h2></div><span className="tag">ALC → ARL</span></div><div className="graduation-state">{graduation}</div><div className="steps"><div><i/>Active curve</div><div><i/>Ready to migrate</div><div><i/>Graduated pool</div></div><button className="secondary full" disabled={!market||busy} onClick={()=>makePreview('graduate')}>Preview migration plan</button><p className="hint">Graduation is a separate transaction after the final fill is confirmed. A pool is shown only after a canonical migration receipt.</p></article>
    </section>
    {preview && <section className="preview"><div className="panel-head"><div><small>TRANSACTION REVIEW</small><h2>{preview.title}</h2></div><span className="tag amber">UNSIGNED</span></div><div className="review-grid"><div><small>TO</small><code>{preview.target}</code></div><div><small>VALUE</small><code>{preview.value} wei</code></div><div><small>CALLDATA</small><code>{preview.data.slice(0,26)}… ({preview.data.length} chars)</code></div></div><ul>{preview.fees.map(f=><li key={f}>{f}</li>)}</ul><p className="hint">{preview.note}</p><div className="actions"><button className="secondary" onClick={()=>setPreview(null)}>Cancel preview</button><button className="primary" onClick={confirmAndSign} disabled={busy}>I reviewed — request wallet signature <b>↗</b></button></div></section>}
    <footer><span>DOOMS GIWA © 2026</span><span>TESTNET ONLY · NOT AUDITED</span><span>BUILT WITH AMMORA SDK</span></footer>
  </main>;
}
