import { useEffect, useMemo, useState } from 'react';
import type { Address } from 'viem';
import { deployment, publicClient, connectInjectedWallet, getSupportedOwnerFeePresets, formatError } from '../lib/ammora';

type Preview = { title: string; target: string; value: string; data: string; fees: string[]; note: string };
const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-4)}`;

export default function App() {
  const [account, setAccount] = useState<Address | null>(null);
  const [wallet, setWallet] = useState<any>(null);
  const [status, setStatus] = useState('Checking the SDK deployment catalog…');
  const [networkOk, setNetworkOk] = useState(false);
  const [feePresets, setFeePresets] = useState<{label:string;percent:number;bps:number}[]>([]);
  const [fee, setFee] = useState('');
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
        const presets = await getSupportedOwnerFeePresets();
        setFeePresets(presets);
        const preferred = presets.find(p => p.percent === 1.5);
        if (preferred) setFee(String(preferred.bps));
        setStatus('GIWA Sepolia catalog loaded. Connect a wallet to continue.');
      } catch (e) { setStatus(`Deployment check failed: ${formatError(e)}`); }
    })();
  }, []);

  const selectedFee = useMemo(() => feePresets.find(p => String(p.bps) === fee), [fee, feePresets]);

  async function connect() {
    setBusy(true);
    try { const result = await connectInjectedWallet(); setAccount(result.account); setWallet(result.wallet); setStatus('Wallet connected.'); }
    catch (e) { setStatus(formatError(e)); }
    finally { setBusy(false); }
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

  return <main className="shell">
    <header className="topbar"><div className="brand"><div className="brandmark">D</div><div><b>DOOMS GIWA</b><span>COMMUNITY TOKEN LAUNCHPAD</span></div></div><div className="top-actions"><span className={`network ${networkOk?'ok':''}`}><i/>GIWA SEPOLIA · 91342</span><button className="connect" onClick={connect} disabled={busy}>{account ? short(account) : 'Connect wallet'}</button></div></header>
    <section className="hero"><div className="eyebrow">AMMORA V4 · BONDING CURVE LAUNCHES</div><h1>Launch the next<br/><em>onchain story.</em></h1><p>Create tokens, trade on their bonding curves, and track graduation — powered by the Ammora SDK.</p><div className="hero-meta"><span>SDK <b>0.4.4</b></span><span>CHAIN <b>91342</b></span><span>MODE <b>TESTNET</b></span></div></section>
    <div className="status"><span className="pulse"/>{status}</div>
    <section className="grid">
      <article className="panel wide"><div className="panel-head"><div><small>01 / ISSUANCE</small><h2>Create a token</h2></div><span className="tag">CREATOR</span></div><label>Registered Config ID<input value={configId} onChange={e=>setConfigId(e.target.value)} placeholder="Confirmed on-chain Config ID"/></label><div className="two"><label>Token name<input value={token.name} onChange={e=>setToken({...token,name:e.target.value})} placeholder="Dooms Token"/></label><label>Symbol<input value={token.symbol} onChange={e=>setToken({...token,symbol:e.target.value.toUpperCase()})} placeholder="DOOM" maxLength={12}/></label></div><label>Metadata URI<input value={token.metadataURI} onChange={e=>setToken({...token,metadataURI:e.target.value})} placeholder="ipfs://… or https://…"/></label><button className="primary" disabled={!networkOk||busy} onClick={()=>makePreview('create-token')}>Preview token creation <b>↗</b></button><p className="hint">Requires a confirmed Config ID. Config economics are immutable; token issuance uses the connected Creator wallet.</p></article>
      <article className="panel"><div className="panel-head"><div><small>02 / ECONOMICS</small><h2>Owner fee</h2></div><span className="tag">POLICY</span></div><div className="preferred"><strong>1.5%</strong><span>Preferred owner fee</span></div>{feePresets.length ? <><label>Supported preset<select value={fee} onChange={e=>setFee(e.target.value)}>{feePresets.map(p=><option key={p.bps} value={p.bps}>{p.label} ({p.percent}%)</option>)}</select></label><p className="hint">Only SDK-catalogued presets are selectable.</p></> : <div className="warning">The installed SDK did not expose an approved owner-fee preset list. 1.5% is not assumed to be supported; Config creation remains disabled until a supported preset is supplied by the SDK/catalog.</div>}<div className="fee-note">{selectedFee ? `Selected approved preset: ${selectedFee.percent}%` : 'No approved fee preset selected.'}</div></article>
      <article className="panel wide"><div className="panel-head"><div><small>03 / MARKET</small><h2>Bonding curve</h2></div><span className="tag">TRADING</span></div><label>Curve address<input value={curve} onChange={e=>setCurve(e.target.value)} placeholder="0x… confirmed ALC curve"/></label><div className="market-row"><button className="secondary" onClick={loadMarket} disabled={busy||!curve}>Load market state</button><span className="hint">No synthetic prices or reserves are displayed.</span></div>{market && <pre className="market-json">{JSON.stringify(market,(k,v)=>typeof v==='bigint'?v.toString():v,2)}</pre>}<div className="trade-box"><div className="segmented"><button className={tradeSide==='buy'?'active':''} onClick={()=>setTradeSide('buy')}>Buy</button><button className={tradeSide==='sell'?'active':''} onClick={()=>setTradeSide('sell')}>Sell</button></div><label>Input amount · raw integer units<input value={amount} onChange={e=>setAmount(e.target.value)} inputMode="numeric" placeholder="1000000000000000000"/></label><button className="primary" disabled={!market||busy} onClick={()=>makePreview('trade')}>Quote & preview trade <b>↗</b></button></div></article>
      <article className="panel"><div className="panel-head"><div><small>04 / GRADUATION</small><h2>Market lifecycle</h2></div><span className="tag">ALC → ARL</span></div><div className="graduation-state">{graduation}</div><div className="steps"><div><i/>Active curve</div><div><i/>Ready to migrate</div><div><i/>Graduated pool</div></div><button className="secondary full" disabled={!market||busy} onClick={()=>makePreview('graduate')}>Preview migration plan</button><p className="hint">Graduation is a separate transaction after the final fill is confirmed. A pool is shown only after a canonical migration receipt.</p></article>
    </section>
    {preview && <section className="preview"><div className="panel-head"><div><small>TRANSACTION REVIEW</small><h2>{preview.title}</h2></div><span className="tag amber">UNSIGNED</span></div><div className="review-grid"><div><small>TO</small><code>{preview.target}</code></div><div><small>VALUE</small><code>{preview.value} wei</code></div><div><small>CALLDATA</small><code>{preview.data.slice(0,26)}… ({preview.data.length} chars)</code></div></div><ul>{preview.fees.map(f=><li key={f}>{f}</li>)}</ul><p className="hint">{preview.note}</p><div className="actions"><button className="secondary" onClick={()=>setPreview(null)}>Cancel preview</button><button className="primary" onClick={confirmAndSign} disabled={busy}>I reviewed — request wallet signature <b>↗</b></button></div></section>}
    <footer><span>DOOMS GIWA © 2026</span><span>TESTNET ONLY · NOT AUDITED</span><span>BUILT WITH AMMORA SDK</span></footer>
  </main>;
}
