import { useState, useMemo, useEffect } from 'react';
import { formatPrice, formatPriceCompact, formatMultiCurrencyTotals, sumByCurrency, resolveCurrency, currencySymbol } from '../../lib/market';

const LOADING_STEPS = [
  "Initializing institutional quant engine...",
  "Fetching live quotes and macro indicators...",
  "Computing 10-year historical return series...",
  "Extracting Trailing Dividend Yields & Sectors...",
  "Building N×N covariance matrix...",
  "Applying Cholesky decomp and Student's t-dist draws...",
  "Running 10,000 Monte Carlo paths...",
  "Calculating Efficient Frontier (Max Sharpe)...",
  "Computing VaR, CVaR, Sharpe, and Sortino ratios...",
  "Running deterministic stress tests...",
  "Sending payload to AI Intelligence Engine...",
  "Finalizing Dual-Layer Reallocation Strategy..."
];

const QUICK_ADD_ASSETS = [
  { symbol: 'GC=F', name: 'Gold' },
  { symbol: 'SI=F', name: 'Silver' },
  { symbol: 'HG=F', name: 'Copper' },
  { symbol: 'CL=F', name: 'Crude Oil' },
  { symbol: '^NSEI', name: 'Nifty 50' },
  { symbol: '^GSPC', name: 'S&P 500' }
];

export default function Simulator() {
  const [portfolio, setPortfolio] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const [showSearch, setShowSearch] = useState(false);

  const [periodValue, setPeriodValue] = useState(1);
  const [periodUnit, setPeriodUnit] = useState('Years');
  const [inflationRate, setInflationRate] = useState(6);
  const [includeInflation, setIncludeInflation] = useState(true);

  const [results, setResults] = useState(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [loadingStepIdx, setLoadingStepIdx] = useState(0);
  const [exchangeRates, setExchangeRates] = useState({ USD: 83.5, EUR: 91.0, GBP: 106.0 });

  const handleSearch = async (q) => {
    setSearchQuery(q);
    if (q.length < 2) { setSearchResults([]); setShowSearch(false); return; }
    setIsSearching(true);
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      setSearchResults(data.results || []);
      setShowSearch(true);
    } catch { setSearchResults([]); } finally { setIsSearching(false); }
  };

  const addAsset = async (symbol, name, type = 'Equity') => {
    if (portfolio.length >= 15) { alert("Max 15 assets allowed."); return; }
    if (portfolio.find(p => p.symbol === symbol)) return;
    
    let displayName = name;
    if (symbol === 'GC=F') displayName = 'Gold (COMEX)';
    if (symbol === 'SI=F') displayName = 'Silver (COMEX)';
    if (symbol === 'HG=F') displayName = 'Copper (COMEX)';
    if (symbol === 'CL=F') displayName = 'Crude Oil (NYMEX)';
    if (symbol === '^NSEI') displayName = 'Nifty 50';

    try {
      const res = await fetch(`/api/quote?symbols=${encodeURIComponent(symbol)}&_t=${Date.now()}`);
      const data = await res.json();
      const q = data[symbol] || {};
      const price = q.price || 0;
      const currency = resolveCurrency(symbol, q.currency);
      setPortfolio([...portfolio, { symbol, name: displayName, price, currency, shares: 1, type }]);
      setSearchQuery(''); setShowSearch(false); setResults(null);
    } catch (e) { alert("Could not fetch price."); }
  };

  const targetCurrency = useMemo(() => {
    const currencies = [...new Set(portfolio.map(p => p.currency || resolveCurrency(p.symbol)))];
    if (currencies.length > 1 || currencies.includes('INR')) return 'INR';
    return currencies[0] || 'USD';
  }, [portfolio]);

  const convertedPortfolio = useMemo(() => {
    return portfolio.map(p => {
      const cur = p.currency || resolveCurrency(p.symbol);
      let rate = 1;
      if (cur !== targetCurrency) {
        if (cur === 'USD' && targetCurrency === 'INR') rate = exchangeRates.USD || 83.5;
        else if (cur === 'INR' && targetCurrency === 'USD') rate = 1 / (exchangeRates.USD || 83.5);
        else {
          rate = exchangeRates[cur] || 1;
        }
      }
      return {
        ...p,
        convertedPrice: p.price * rate,
        convertedValue: p.price * p.shares * rate,
      };
    });
  }, [portfolio, targetCurrency, exchangeRates]);

  const portfolioTotals = useMemo(() => sumByCurrency(portfolio), [portfolio]);
  const currentPortfolioValue = useMemo(() => convertedPortfolio.reduce((sum, p) => sum + p.convertedValue, 0), [convertedPortfolio]);
  const primaryCurrency = targetCurrency;

  // Refresh live prices for portfolio assets & exchange rates
  const portfolioSymbolsKey = useMemo(() => portfolio.map(p => p.symbol).join(','), [portfolio]);
  useEffect(() => {
    if (portfolio.length === 0) return;
    const refresh = async () => {
      try {
        const localPortfolio = portfolioSymbolsKey.split(',').map(sym => portfolio.find(p => p.symbol === sym)).filter(Boolean);
        if (localPortfolio.length === 0) return;

        const currencies = [...new Set(localPortfolio.map(p => p.currency || resolveCurrency(p.symbol)))];
        const exchangeSymbols = currencies
          .filter(c => c && c !== 'INR')
          .map(c => `${c}INR=X`);
        
        const allSymbols = [...localPortfolio.map(p => p.symbol), ...exchangeSymbols];
        const res = await fetch(`/api/quote?symbols=${encodeURIComponent(allSymbols.join(','))}&_t=${Date.now()}`);
        const data = await res.json();
        
        // Update exchange rates
        const newRates = { ...exchangeRates };
        exchangeSymbols.forEach(sym => {
          const cur = sym.substring(0, 3);
          if (data[sym]?.price) {
            newRates[cur] = data[sym].price;
          }
        });
        setExchangeRates(newRates);

        // Update portfolio asset prices
        setPortfolio(prev => prev.map(p => {
          const q = data[p.symbol];
          if (!q?.price) return p;
          return { ...p, price: q.price, currency: resolveCurrency(p.symbol, q.currency) };
        }));
      } catch { /* ignore */ }
    };
    refresh();
    const id = setInterval(refresh, 5000);
    return () => clearInterval(id);
  }, [portfolioSymbolsKey]);

  const handleSharesChange = (symbol, sharesStr) => {
    const s = Number(sharesStr);
    if (s < 0) return;
    setPortfolio(portfolio.map(p => p.symbol === symbol ? {...p, shares: s} : p));
    setResults(null);
  };

  const runAnalysis = async () => {
    if (portfolio.length === 0) return;
    setIsAnalyzing(true);
    setResults(null);
    setLoadingStepIdx(0);

    const interval = setInterval(() => {
      setLoadingStepIdx(prev => {
        if (prev < LOADING_STEPS.length - 1) return prev + 1;
        return prev;
      });
    }, 500);

    try {
      const res = await fetch('/api/simulator-ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ portfolio, periodValue, periodUnit, inflationRate, includeInflation, totalInvested: currentPortfolioValue, targetCurrency })
      });
      const data = await res.json();
      clearInterval(interval);
      
      if (!data.error) {
        setResults(data);
      } else {
        alert("Engine Failure: " + data.error);
      }
    } catch (e) {
      clearInterval(interval);
      alert("Failed to connect to Quant Engine.");
    } finally {
      setIsAnalyzing(false);
    }
  };

  const applyOptimalWeights = () => {
    if (!results || !results.metrics.optimalWeights) return;
    const opt = results.metrics.optimalWeights;
    
    const newPortfolio = portfolio.map(p => {
      const optData = opt.find(x => x.symbol === p.symbol);
      if (optData) {
        let targetVal = optData.weight * currentPortfolioValue;
        const unitPrice = optData.priceInTarget || convertedPortfolio.find(x => x.symbol === p.symbol)?.convertedPrice || p.price;
        let newShares = Math.max(1, Math.round(targetVal / unitPrice));
        return { ...p, shares: newShares };
      }
      return p;
    });
    setPortfolio(newPortfolio);
    setResults(null);
  };

  const m = results?.metrics;
  const ai = results?.ai;

  return (
    <div style={{ padding: '40px 20px', maxWidth: '1400px', margin: '0 auto', fontFamily: 'system-ui, -apple-system, sans-serif', color: '#e6e9f7' }} className="simulator-container">
      
      <div style={{ marginBottom: '40px', textAlign: 'center', position: 'relative' }} className="hide-on-print">
        <div style={{ display: 'inline-block', padding: '6px 16px', background: 'rgba(34,211,238,0.1)', border: '1px solid rgba(34,211,238,0.2)', borderRadius: '20px', color: '#22d3ee', fontSize: '0.85rem', fontWeight: 'bold', marginBottom: '15px', letterSpacing: '1px', textTransform: 'uppercase' }}>
          Next-Gen Quant Engine
        </div>
        <h1 style={{ fontSize: '3rem', fontWeight: '800', background: 'linear-gradient(135deg, #fff 0%, #8a93b2 100%)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent', margin: '0 0 15px 0' }}>
          Institutional Simulator
        </h1>
        <p style={{ color: '#6b7398', margin: '0 auto', maxWidth: '600px', fontSize: '1.1rem', lineHeight: '1.6' }}>
          Build your portfolio and let our 10,000-path Monte Carlo Engine and Dual-Layer AI analyze your true risk exposure and future trajectory.
        </p>

        {results && results.metrics.hasAdvancedModeling && (
          <div style={{ display: 'flex', justifyContent: 'center', gap: '10px', marginTop: '20px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.75rem', padding: '4px 10px', background: 'rgba(124,92,255,0.1)', border: '1px solid rgba(124,92,255,0.3)', color: '#a78bfa', borderRadius: '12px' }}>📈 10-yr volatility & correlations</span>
            <span style={{ fontSize: '0.75rem', padding: '4px 10px', background: 'rgba(34,211,238,0.1)', border: '1px solid rgba(34,211,238,0.3)', color: '#67e8f9', borderRadius: '12px' }}>🧮 CAPM returns (shrunk beta)</span>
            <span style={{ fontSize: '0.75rem', padding: '4px 10px', background: 'rgba(182,242,74,0.1)', border: '1px solid rgba(182,242,74,0.3)', color: '#d9f99d', borderRadius: '12px' }}>💱 Currency risk included</span>
            <span style={{ fontSize: '0.75rem', padding: '4px 10px', background: 'rgba(251,113,133,0.1)', border: '1px solid rgba(251,113,133,0.3)', color: '#fda4af', borderRadius: '12px' }}>🚨 Fat tails + crash regime</span>
          </div>
        )}

        {results && (
          <button onClick={() => window.print()} style={{ position: 'absolute', right: 0, top: '20px', background: 'rgba(76,64,140,0.3)', border: '1px solid rgba(76,64,140,0.6)', padding: '10px 20px', borderRadius: '12px', color: '#e6e9f7', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>
            Export PDF Tearsheet
          </button>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '450px 1fr', gap: '30px', alignItems: 'start' }} className="layout-grid">
        
        {/* LEFT COLUMN: SETUP */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '25px' }} className="hide-on-print">
          
          <div style={{ background: 'linear-gradient(145deg, rgba(18,20,48,0.8) 0%, rgba(6,8,24,0.9) 100%)', backdropFilter: 'blur(20px)', padding: '30px', borderRadius: '24px', border: '1px solid rgba(76,64,140,0.4)', boxShadow: '0 20px 40px -10px rgba(0,0,0,0.5)' }}>
            <h3 style={{ margin: '0 0 20px 0', color: '#fff', fontSize: '1.25rem', display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ background: '#22d3ee', width: '8px', height: '8px', borderRadius: '50%' }}></span>
              Asset Allocation
            </h3>
            
            <div style={{ position: 'relative', zIndex: 100, marginBottom: '20px' }}>
              <div style={{ position: 'relative' }}>
                <span style={{ position: 'absolute', left: '15px', top: '50%', transform: 'translateY(-50%)', opacity: 0.5 }}>🔍</span>
                <input type="text" placeholder="Search stocks, indices, metals..." value={searchQuery} onChange={(e) => handleSearch(e.target.value)} onFocus={() => searchResults.length > 0 && setShowSearch(true)} style={{ width: '100%', padding: '14px 14px 14px 45px', borderRadius: '12px', border: '1px solid rgba(76,64,140,0.8)', background: 'rgba(6,8,24,0.5)', color: '#fff', fontSize: '0.95rem', outline: 'none', transition: 'all 0.3s ease', boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.2)' }} />
              </div>
              {showSearch && searchResults.length > 0 && (
                <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: 'rgba(18,20,48,0.95)', backdropFilter: 'blur(10px)', border: '1px solid rgba(76,64,140,0.8)', borderRadius: '12px', marginTop: '8px', maxHeight: '250px', overflowY: 'auto', boxShadow: '0 10px 25px rgba(0,0,0,0.5)' }}>
                  {searchResults.map((r, i) => (
                    <div key={i} onClick={() => addAsset(r.symbol, r.name, r.type)} style={{ padding: '12px 15px', borderBottom: '1px solid rgba(76,64,140,0.4)', cursor: 'pointer', transition: 'background 0.2s', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }} className="search-result-row">
                      <div>
                        <strong style={{color: '#fff', display: 'block', fontSize: '0.9rem'}}>{r.symbol}</strong>
                        <span style={{color: '#8a93b2', fontSize: '0.8rem'}}>{r.name}</span>
                      </div>
                      <span style={{ fontSize: '0.7rem', padding: '3px 8px', background: 'rgba(76,64,140,0.5)', borderRadius: '4px', color: '#c3c9e0' }}>{r.type}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '25px' }}>
              <span style={{ fontSize: '0.8rem', color: '#6b7398', width: '100%', marginBottom: '4px' }}>Quick Add Commodities & Indices:</span>
              {QUICK_ADD_ASSETS.map(asset => (
                <button key={asset.symbol} onClick={() => addAsset(asset.symbol, asset.name)} style={{ background: 'rgba(76,64,140,0.3)', border: '1px solid rgba(76,64,140,0.6)', padding: '6px 12px', borderRadius: '20px', color: '#e6e9f7', fontSize: '0.8rem', cursor: 'pointer', transition: 'all 0.2s' }} className="quick-add-btn">
                  + {asset.name}
                </button>
              ))}
            </div>

            {portfolio.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
                {portfolio.map(p => {
                  let icon = '🏢';
                  if (p.symbol.includes('=F')) icon = '🏆';
                  if (p.symbol.startsWith('^')) icon = '📈';
                  if (p.symbol.includes('-USD')) icon = '🪙';
                  
                  const pVal = p.price * p.shares;
                  const convertedP = convertedPortfolio.find(x => x.symbol === p.symbol) || { convertedValue: 0 };
                  const pPct = currentPortfolioValue > 0 ? (convertedP.convertedValue / currentPortfolioValue) * 100 : 0;
                  const cur = p.currency || resolveCurrency(p.symbol);
                  
                  return (
                    <div key={p.symbol} style={{ display: 'flex', flexDirection: 'column', gap: '10px', background: 'rgba(6,8,24,0.4)', padding: '16px', borderRadius: '12px', border: '1px solid rgba(76,64,140,0.5)', transition: 'border-color 0.2s ease' }} className="asset-card">
                      
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                          <div style={{ background: 'rgba(76,64,140,0.4)', width: '36px', height: '36px', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.2rem' }}>{icon}</div>
                          <div>
                            <div style={{ fontSize: '0.9rem', color: '#f4f6ff', fontWeight: 'bold' }}>{p.symbol}</div>
                            <div style={{ fontSize: '0.75rem', color: '#8a93b2' }}>
                              Val: {formatPrice(pVal, cur, { symbol: p.symbol })}
                              {cur !== targetCurrency && !formatPrice(pVal, cur, { symbol: p.symbol }).includes('≈') && ` (₹${Math.round(pVal * (exchangeRates[cur] || 83.5)).toLocaleString('en-IN')})`}
                              {` · `}{formatPrice(p.price, cur, { symbol: p.symbol })}/sh
                            </div>
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
                            <span style={{ fontSize: '0.65rem', color: '#6b7398', marginBottom: '2px' }}>Units</span>
                            <input type="number" min="0" step="1" value={p.shares} onChange={(e) => handleSharesChange(p.symbol, e.target.value)} style={{ width: '70px', background: 'rgba(18,20,48,0.8)', border: '1px solid rgba(34,211,238,0.3)', color: '#22d3ee', borderRadius: '6px', padding: '6px', textAlign: 'center', fontSize: '0.9rem', fontWeight: 'bold', outline: 'none' }} />
                          </div>
                          <button onClick={() => {setPortfolio(portfolio.filter(x => x.symbol !== p.symbol)); setResults(null);}} style={{ background: 'rgba(251,113,133,0.1)', color: '#fb7185', border: 'none', borderRadius: '6px', width: '30px', height: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', fontSize: '1.2rem', transition: 'background 0.2s' }} className="delete-btn">×</button>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '5px' }}>
                        <div title="Share of total portfolio value" style={{ flex: 1, height: '6px', background: 'rgba(76,64,140,0.4)', borderRadius: '3px', overflow: 'hidden' }}>
                          <div style={{ width: `${Math.min(100, pPct)}%`, height: '100%', background: '#22d3ee', borderRadius: '3px', transition: 'width 0.2s ease' }} />
                        </div>
                        <span style={{ fontSize: '0.85rem', color: '#e6e9f7', width: '45px', textAlign: 'right' }}>{pPct.toFixed(1)}%</span>
                      </div>
                      
                    </div>
                  );
                })}
              </div>
            )}
            
            <div style={{ marginTop: '20px', padding: '20px', background: 'rgba(18,20,48,0.6)', borderRadius: '12px', border: '1px dashed rgba(76,64,140,0.8)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: '#8a93b2', fontSize: '0.9rem' }}>Total Invested</span>
                <strong style={{ color: '#22d3ee', fontSize: '1.4rem' }}>{formatMultiCurrencyTotals(portfolioTotals)}</strong>
              </div>
              {Object.keys(portfolioTotals).length > 1 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px dashed rgba(76,64,140,0.4)', paddingTop: '8px' }}>
                  <span style={{ color: '#6b7398', fontSize: '0.8rem' }}>Converted Value</span>
                  <strong style={{ color: '#b6f24a', fontSize: '1.1rem' }}>{formatPrice(currentPortfolioValue, targetCurrency)}</strong>
                </div>
              )}
            </div>

            {results && results.metrics.optimalWeights && (
              <button onClick={applyOptimalWeights} style={{ width: '100%', marginTop: '15px', padding: '12px', background: 'rgba(182,242,74,0.1)', border: '1px solid rgba(182,242,74,0.3)', color: '#b6f24a', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '8px', transition: 'all 0.2s' }} className="optimize-btn">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
                Apply Max-Sharpe Weights
              </button>
            )}
          </div>

          <div style={{ background: 'linear-gradient(145deg, rgba(18,20,48,0.8) 0%, rgba(6,8,24,0.9) 100%)', backdropFilter: 'blur(20px)', padding: '30px', borderRadius: '24px', border: '1px solid rgba(76,64,140,0.4)', boxShadow: '0 20px 40px -10px rgba(0,0,0,0.5)' }}>
            <h3 style={{ margin: '0 0 20px 0', color: '#fff', fontSize: '1.25rem', display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ background: '#7c5cff', width: '8px', height: '8px', borderRadius: '50%' }}></span>
              Projection Horizon
            </h3>
            <div style={{ display: 'flex', gap: '15px', marginBottom: '20px' }}>
              <div style={{ flex: 1 }}>
                <label style={{ display: 'block', fontSize: '0.75rem', color: '#8a93b2', marginBottom: '6px' }}>Duration</label>
                <input type="number" min="1" value={periodValue} onChange={e => {setPeriodValue(Number(e.target.value)); setResults(null);}} style={{ width: '100%', padding: '12px', borderRadius: '10px', border: '1px solid rgba(76,64,140,0.8)', background: 'rgba(6,8,24,0.5)', color: '#fff', fontSize: '1rem', outline: 'none' }} />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ display: 'block', fontSize: '0.75rem', color: '#8a93b2', marginBottom: '6px' }}>Unit</label>
                <select value={periodUnit} onChange={e => {setPeriodUnit(e.target.value); setResults(null);}} style={{ width: '100%', padding: '12px', borderRadius: '10px', border: '1px solid rgba(76,64,140,0.8)', background: 'rgba(6,8,24,0.5)', color: '#fff', fontSize: '1rem', outline: 'none', appearance: 'none' }}>
                  <option value="Days">Days</option><option value="Weeks">Weeks</option><option value="Months">Months</option><option value="Years">Years</option>
                </select>
              </div>
            </div>
            
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px', background: 'rgba(76,64,140,0.2)', borderRadius: '10px', border: '1px solid rgba(76,64,140,0.4)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '12px', cursor: 'pointer' }}>
                <div style={{ position: 'relative', width: '40px', height: '22px', background: includeInflation ? '#22d3ee' : 'rgba(76,64,140,0.8)', borderRadius: '11px', transition: 'background 0.3s' }}>
                  <div style={{ position: 'absolute', top: '2px', left: includeInflation ? '20px' : '2px', width: '18px', height: '18px', background: '#fff', borderRadius: '50%', transition: 'left 0.3s' }}></div>
                </div>
                <input type="checkbox" checked={includeInflation} onChange={e => {setIncludeInflation(e.target.checked); setResults(null);}} style={{ display: 'none' }} />
                <span style={{ fontSize: '0.9rem', color: '#f4f6ff' }}>Adjust for Inflation</span>
              </label>
              {includeInflation && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <input type="number" step="0.1" value={inflationRate} onChange={e => {setInflationRate(e.target.value); setResults(null);}} style={{ width: '60px', background: 'rgba(18,20,48,0.8)', border: '1px solid rgba(34,211,238,0.3)', color: '#22d3ee', borderRadius: '6px', padding: '4px', textAlign: 'center', fontSize: '0.9rem', outline: 'none' }} />
                  <span style={{ color: '#8a93b2', fontSize: '0.8rem' }}>% p.a.</span>
                </div>
              )}
            </div>

            <button onClick={runAnalysis} disabled={isAnalyzing || portfolio.length === 0} style={{ width: '100%', padding: '16px', marginTop: '30px', background: isAnalyzing ? 'rgba(76,64,140,0.5)' : 'linear-gradient(135deg, #5b3fb0 0%, #7c5cff 100%)', color: '#fff', border: 'none', borderRadius: '12px', fontSize: '1.1rem', fontWeight: 'bold', cursor: isAnalyzing ? 'not-allowed' : 'pointer', boxShadow: isAnalyzing ? 'none' : '0 10px 20px -5px rgba(124,92,255,0.4)', transition: 'all 0.3s ease', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '10px' }} className="run-btn">
              {isAnalyzing ? (
                <>
                  <span style={{ width: '18px', height: '18px', border: '3px solid rgba(255,255,255,0.3)', borderTopColor: '#fff', borderRadius: '50%', animation: 'spin 1s linear infinite' }}></span>
                  Computing Engine...
                </>
              ) : 'Run Quant Engine'}
            </button>
          </div>
        </div>

        {/* RIGHT COLUMN: RESULTS */}
        <div className="print-full-width" style={{ minWidth: 0 }}>
          {isAnalyzing && !results && (
            <div style={{ background: 'rgba(18,20,48,0.6)', backdropFilter: 'blur(20px)', padding: '50px 40px', borderRadius: '24px', border: '1px solid rgba(76,64,140,0.4)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '600px', boxShadow: '0 20px 40px -10px rgba(0,0,0,0.5)' }}>
              <div style={{ position: 'relative', width: '80px', height: '80px', marginBottom: '30px' }}>
                <div style={{ position: 'absolute', inset: 0, border: '4px solid rgba(34,211,238,0.1)', borderRadius: '50%' }}></div>
                <div style={{ position: 'absolute', inset: 0, border: '4px solid transparent', borderTopColor: '#22d3ee', borderRadius: '50%', animation: 'spin 1.5s cubic-bezier(0.68, -0.55, 0.265, 1.55) infinite' }}></div>
                <div style={{ position: 'absolute', inset: '10px', border: '4px solid transparent', borderBottomColor: '#7c5cff', borderRadius: '50%', animation: 'spin 2s cubic-bezier(0.68, -0.55, 0.265, 1.55) infinite reverse' }}></div>
              </div>
              <h3 style={{ color: '#fff', fontSize: '1.5rem', marginBottom: '15px' }}>Executing Analytics</h3>
              <div style={{ color: '#22d3ee', fontSize: '1rem', minHeight: '24px', fontWeight: '500', textAlign: 'center' }}>{LOADING_STEPS[loadingStepIdx]}</div>
              <div style={{ width: '100%', maxWidth: '400px', background: 'rgba(6,8,24,0.8)', height: '6px', borderRadius: '3px', marginTop: '40px', overflow: 'hidden', boxShadow: 'inset 0 1px 3px rgba(0,0,0,0.3)' }}>
                <div style={{ width: `${(loadingStepIdx / (LOADING_STEPS.length - 1)) * 100}%`, background: 'linear-gradient(90deg, #22d3ee, #7c5cff, #ec4899)', height: '100%', transition: 'width 0.6s cubic-bezier(0.4, 0, 0.2, 1)' }}></div>
              </div>
            </div>
          )}

          {results && m && ai && (
            <div style={{ animation: 'fadeInUp 0.6s cubic-bezier(0.16, 1, 0.3, 1)', display: 'flex', flexDirection: 'column', gap: '25px' }}>
              
              <div style={{ background: 'linear-gradient(145deg, rgba(18,20,48,0.8) 0%, rgba(6,8,24,0.9) 100%)', backdropFilter: 'blur(20px)', padding: '40px', borderRadius: '24px', border: '1px solid rgba(34,211,238,0.2)', boxShadow: '0 20px 40px -10px rgba(0,0,0,0.5)', position: 'relative', overflow: 'hidden' }} className="print-border-visible">
                <div style={{ position: 'absolute', top: '-100px', right: '-100px', width: '300px', height: '300px', background: 'radial-gradient(circle, rgba(34,211,238,0.15) 0%, rgba(0,0,0,0) 70%)', borderRadius: '50%', pointerEvents: 'none' }}></div>
                
                <div style={{ textAlign: 'center', marginBottom: '40px' }}>
                  <div style={{ fontSize: '0.85rem', color: '#8a93b2', textTransform: 'uppercase', letterSpacing: '2px', marginBottom: '10px' }}>Expected Median Value (p50)</div>
                  <div style={{ fontSize: '5rem', fontWeight: '900', color: '#fff', textShadow: '0 10px 30px rgba(34,211,238,0.3)', lineHeight: '1' }}>
                    {formatPrice(includeInflation ? (m.netOfTaxValueReal ?? m.estimatedValueReal) : (m.netOfTaxValue ?? m.p50), primaryCurrency)}
                  </div>
                  {m.estimatedTax > 0 && <div style={{ fontSize: '0.85rem', color: '#fb7185', marginTop: '10px' }}>Net of ~{formatPrice(m.estimatedTax, primaryCurrency)} estimated capital-gains tax</div>}
                  {includeInflation && <div style={{ fontSize: '0.8rem', color: '#6b7398', marginTop: '5px' }}>*Purchasing power adjusted for {inflationRate}% inflation</div>}
                </div>

                <div className="metrics-grid">
                  <MetricCard title="Real CAGR" value={`${(m.realCAGR * 100).toFixed(2)}%`} highlight={m.realCAGR > 0} sub="Median path, after inflation" />
                  <MetricCard title="Sharpe Ratio" value={m.sharpeRatio.toFixed(2)} highlight={m.sharpeRatio > 1} sub="Risk-adjusted Return" />
                  <MetricCard title="Sortino Ratio" value={m.sortino.toFixed(2)} highlight={m.sortino > 1.5} sub="Downside Protection" />
                  <MetricCard title="Vol (σ_annual)" value={`${(m.portVolAnnual * 100).toFixed(1)}%`} highlight={false} sub="Portfolio Volatility" color="#f59e0b" />
                </div>
              </div>

              {/* SECTOR & GEO HEATMAP */}
              <div style={{ background: 'rgba(18,20,48,0.8)', backdropFilter: 'blur(20px)', padding: '30px', borderRadius: '24px', border: '1px solid rgba(76,64,140,0.4)', boxShadow: '0 10px 30px -10px rgba(0,0,0,0.5)' }} className="print-border-visible">
                <h4 style={{ margin: '0 0 20px 0', color: '#fff', fontSize: '1.1rem' }}>Diversification Heatmap</h4>
                <div className="heatmap-grid">
                  <div>
                    <div style={{ fontSize: '0.8rem', color: '#8a93b2', marginBottom: '10px' }}>Geographic Exposure</div>
                    <HeatmapBar data={m.assets} groupKey="geo" colors={['#22d3ee', '#7c5cff', '#ec4899']} />
                  </div>
                  <div>
                    <div style={{ fontSize: '0.8rem', color: '#8a93b2', marginBottom: '10px' }}>Sector Exposure</div>
                    <HeatmapBar data={m.assets} groupKey="sector" colors={['#b6f24a', '#f59e0b', '#5b3fb0', '#7c5cff', '#fb7185', '#14b8a6']} />
                  </div>
                </div>
              </div>

              {/* INTERACTIVE CORRELATION MATRIX */}
              {m.corMat && (
                <div style={{ background: 'rgba(18,20,48,0.8)', backdropFilter: 'blur(20px)', padding: '30px', borderRadius: '24px', border: '1px solid rgba(76,64,140,0.4)', boxShadow: '0 10px 30px -10px rgba(0,0,0,0.5)' }} className="print-border-visible">
                  <h4 style={{ margin: '0 0 20px 0', color: '#fff', fontSize: '1.1rem' }}>Asset Correlation Matrix (Tail Dependence)</h4>
                  <CorrelationGrid corMat={m.corMat} assets={m.assets} />
                </div>
              )}

              {/* INTERACTIVE TRAJECTORY PATH */}
              {m.trajectoryPath && m.trajectoryPath.length > 0 && (
                <div style={{ background: 'rgba(18,20,48,0.8)', backdropFilter: 'blur(20px)', padding: '30px', borderRadius: '24px', border: '1px solid rgba(76,64,140,0.4)', boxShadow: '0 10px 30px -10px rgba(0,0,0,0.5)' }} className="print-border-visible print-page-break">
                  <h4 style={{ margin: '0 0 20px 0', color: '#fff', fontSize: '1.1rem' }}>Monte Carlo Trajectory (Wealth Over Time, before inflation &amp; tax)</h4>
                  <div style={{ width: '100%', height: '250px', position: 'relative' }}>
                  <TrajectoryChart pathData={m.trajectoryPath} startValue={currentPortfolioValue} periodUnit={periodUnit} periodValue={periodValue} currency={primaryCurrency} />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'center', gap: '20px', marginTop: '15px', fontSize: '0.8rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}><div style={{width:'10px', height:'3px', background:'#b6f24a'}}></div> Bull (p90)</div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}><div style={{width:'10px', height:'3px', background:'#22d3ee'}}></div> Median (p50)</div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}><div style={{width:'10px', height:'3px', background:'#fb7185'}}></div> Bear (p5)</div>
                  </div>
                </div>
              )}

              {/* RISK PANEL */}
              <div style={{ background: 'rgba(18,20,48,0.8)', backdropFilter: 'blur(20px)', padding: '30px', borderRadius: '24px', border: '1px solid rgba(76,64,140,0.4)', boxShadow: '0 10px 30px -10px rgba(0,0,0,0.5)' }} className="print-border-visible">
                <h4 style={{ margin: '0 0 25px 0', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '1.1rem' }}>Risk Exposure & Tails</span>
                  <span style={{ fontSize: '0.8rem', padding: '4px 10px', borderRadius: '20px', background: m.riskScore > 70 ? 'rgba(251,113,133,0.15)' : m.riskScore > 40 ? 'rgba(245,158,11,0.15)' : 'rgba(182,242,74,0.15)', color: m.riskScore > 70 ? '#fb7185' : m.riskScore > 40 ? '#f59e0b' : '#b6f24a', border: `1px solid ${m.riskScore > 70 ? 'rgba(251,113,133,0.3)' : m.riskScore > 40 ? 'rgba(245,158,11,0.3)' : 'rgba(182,242,74,0.3)'}` }}>
                    {m.riskLevel} ({m.riskScore}/100)
                  </span>
                </h4>
                <div className="risk-grid">
                  <div style={{ background: 'rgba(6,8,24,0.6)', padding: '15px', borderRadius: '12px', border: '1px solid rgba(251,113,133,0.2)' }}>
                    <div style={{ fontSize: '0.8rem', color: '#8a93b2', marginBottom: '5px' }}>VaR 95% ({m.varHorizonLabel || '1-year'})</div>
                    <div style={{ fontSize: '1.1rem', color: '#fb7185', fontWeight: 'bold' }}>-{formatPrice(m.VaR_95, primaryCurrency)}</div>
                  </div>
                  <div style={{ background: 'rgba(6,8,24,0.6)', padding: '15px', borderRadius: '12px', border: '1px solid rgba(251,113,133,0.2)' }}>
                    <div style={{ fontSize: '0.8rem', color: '#8a93b2', marginBottom: '5px' }}>CVaR 95% ({m.varHorizonLabel || '1-year'})</div>
                    <div style={{ fontSize: '1.1rem', color: '#fb7185', fontWeight: 'bold' }}>-{formatPrice(m.CVaR_95, primaryCurrency)}</div>
                  </div>
                  <div style={{ background: 'rgba(6,8,24,0.6)', padding: '15px', borderRadius: '12px', border: '1px solid rgba(76,64,140,0.5)' }}>
                    <div style={{ fontSize: '0.8rem', color: '#8a93b2', marginBottom: '5px' }}>Concentration (HHI)</div>
                    <div style={{ fontSize: '1.1rem', color: '#fff' }}>{m.HHI.toFixed(2)}</div>
                  </div>
                  <div style={{ background: 'rgba(6,8,24,0.6)', padding: '15px', borderRadius: '12px', border: '1px solid rgba(76,64,140,0.5)' }}>
                    <div style={{ fontSize: '0.8rem', color: '#8a93b2', marginBottom: '5px' }}>Chance of ending below invested</div>
                    <div style={{ fontSize: '1.1rem', color: '#fff' }}>{typeof m.probLoss === 'number' ? `${(m.probLoss * 100).toFixed(0)}%` : '—'}</div>
                  </div>
                </div>
              </div>

              {/* HISTORICAL STRESS TESTS */}
              {m.stressTests?.some(s => s.available) && (
                <div style={{ background: 'rgba(18,20,48,0.8)', backdropFilter: 'blur(20px)', padding: '30px', borderRadius: '24px', border: '1px solid rgba(76,64,140,0.4)' }}>
                  <h4 style={{ margin: '0 0 6px 0', color: '#fff', fontSize: '1.1rem' }}>Historical Stress Tests</h4>
                  <p style={{ margin: '0 0 16px 0', color: '#8a93b2', fontSize: '0.85rem' }}>What these holdings (in {primaryCurrency}) did in real crises. Holdings without data that far back use their index × beta.</p>
                  <div style={{ display: 'grid', gap: 10 }}>
                    {m.stressTests.filter(s => s.available).map(s => (
                      <div key={s.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline', flexWrap: 'wrap', background: 'rgba(6,8,24,0.6)', padding: '12px 15px', borderRadius: 12 }}>
                        <span style={{ color: '#e6e9f7' }}>{s.name} <span style={{ color: '#6b7398', fontSize: '0.78rem' }}>({s.basis})</span></span>
                        <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: s.portfolioReturn < 0 ? '#fb7185' : '#b6f24a' }}>
                          {s.portfolioReturn >= 0 ? '+' : ''}{(s.portfolioReturn * 100).toFixed(1)}% ({s.portfolioReturn >= 0 ? '+' : '−'}{formatPrice(Math.abs(s.dropVal), primaryCurrency)})
                        </span>
                      </div>
                    ))}
                  </div>
                  {m.notes?.length > 0 && (
                    <ul style={{ margin: '14px 0 0', paddingLeft: 18, color: '#f59e0b', fontSize: '0.8rem', lineHeight: 1.6 }}>
                      {m.notes.map((n, i) => <li key={i}>{n}</li>)}
                    </ul>
                  )}
                  <p style={{ margin: '14px 0 0', color: '#6b7398', fontSize: '0.78rem', lineHeight: 1.6 }}>
                    Model: {m.assumptions?.method} Projections are estimates, not guarantees.
                  </p>
                </div>
              )}

              {/* AI INTELLIGENCE */}
              <div style={{ background: 'linear-gradient(145deg, rgba(18,20,48,0.9) 0%, rgba(30,58,138,0.3) 100%)', backdropFilter: 'blur(20px)', padding: '35px', borderRadius: '24px', border: '1px solid rgba(124,92,255,0.3)', position: 'relative', overflow: 'hidden' }} className="print-border-visible">
                <div style={{ position: 'absolute', top: '0', left: '0', right: '0', height: '3px', background: 'linear-gradient(90deg, #22d3ee, #7c5cff, #ec4899)' }}></div>
                <h4 style={{ margin: '0 0 20px 0', color: '#fff', display: 'flex', alignItems: 'center', gap: '10px', fontSize: '1.2rem' }}>
                  <span style={{ fontSize: '1.5rem' }}>🧠</span> AI Chief Investment Officer
                </h4>
                <p style={{ fontSize: '1rem', lineHeight: '1.6', color: '#c3c9e0', margin: '0 0 25px 0' }}>{ai.narrativeSummary}</p>
                
                <div className="ai-grid">
                  <div style={{ background: 'rgba(6,8,24,0.5)', padding: '20px', borderRadius: '16px', borderLeft: '4px solid #fb7185' }}>
                    <strong style={{ display: 'block', fontSize: '0.8rem', color: '#fb7185', textTransform: 'uppercase', letterSpacing: '1px', marginBottom: '8px' }}>Top Risk Vector</strong>
                    <span style={{ fontSize: '0.95rem', color: '#f4f6ff' }}>{ai.topRisk}</span>
                  </div>
                  <div style={{ background: 'rgba(6,8,24,0.5)', padding: '20px', borderRadius: '16px', borderLeft: '4px solid #f59e0b' }}>
                    <strong style={{ display: 'block', fontSize: '0.8rem', color: '#f59e0b', textTransform: 'uppercase', letterSpacing: '1px', marginBottom: '8px' }}>Macro Impact</strong>
                    <span style={{ fontSize: '0.95rem', color: '#f4f6ff' }}>{ai.macroImpact}</span>
                  </div>
                </div>

                <div style={{ marginBottom: '25px' }}>
                  <span style={{ fontSize: '0.85rem', background: 'rgba(6,8,24,0.8)', padding: '8px 16px', borderRadius: '20px', color: '#fff', border: '1px solid rgba(76,64,140,0.6)' }}>Verdict: <strong>{ai.allocationVerdict}</strong></span>
                </div>

                <h5 style={{ color: '#fff', margin: '0 0 15px 0', fontSize: '1rem' }}>Actionable Reallocation Strategy</h5>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
                  {ai.suggestions.map((s, i) => (
                    <div key={i} style={{ display: 'flex', gap: '15px', background: 'rgba(6,8,24,0.6)', padding: '20px', borderRadius: '16px', border: '1px solid rgba(76,64,140,0.4)' }}>
                      <div style={{ flexShrink: 0, width: '4px', background: s.urgency === 'High' ? '#fb7185' : s.urgency === 'Medium' ? '#f59e0b' : '#b6f24a', borderRadius: '2px' }}></div>
                      <div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 'bold', color: '#fff', marginBottom: '6px' }}>{s.action}</div>
                        <div style={{ fontSize: '0.9rem', color: '#8a93b2', marginBottom: '10px' }}>{s.reason}</div>
                        <div style={{ fontSize: '0.9rem', color: '#22d3ee', fontWeight: '500', display: 'flex', alignItems: 'center', gap: '5px' }}>
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
                          {s.probableResult}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

            </div>
          )}
        </div>
      </div>
      <style dangerouslySetInnerHTML={{__html: `
        .metrics-grid {
          display: grid;
          grid-template-columns: repeat(4, 1fr);
          gap: 20px;
        }
        @media (max-width: 900px) {
          .metrics-grid {
            grid-template-columns: repeat(2, 1fr) !important;
            gap: 12px !important;
          }
        }
        @media (max-width: 480px) {
          .metrics-grid {
            grid-template-columns: 1fr !important;
          }
        }

        .heatmap-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 30px;
        }
        @media (max-width: 768px) {
          .heatmap-grid {
            grid-template-columns: 1fr !important;
            gap: 20px !important;
          }
        }

        .risk-grid {
          display: grid;
          grid-template-columns: repeat(4, 1fr);
          gap: 15px;
        }
        @media (max-width: 900px) {
          .risk-grid {
            grid-template-columns: repeat(2, 1fr) !important;
            gap: 10px !important;
          }
        }
        @media (max-width: 480px) {
          .risk-grid {
            grid-template-columns: 1fr !important;
          }
        }

        .ai-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 20px;
          margin-bottom: 25px;
        }
        @media (max-width: 768px) {
          .ai-grid {
            grid-template-columns: 1fr !important;
            gap: 15px !important;
          }
        }

        @media (max-width: 1024px) {
          .layout-grid {
            grid-template-columns: 1fr !important;
            gap: 20px !important;
          }
        }

        @keyframes spin { 100% { transform: rotate(360deg); } }
        @keyframes fadeInUp { from { opacity: 0; transform: translateY(20px); } to { opacity: 1; transform: translateY(0); } }
        .search-result-row:hover { background: rgba(34,211,238,0.1) !important; }
        .quick-add-btn:hover { background: rgba(34,211,238,0.1) !important; border-color: rgba(34,211,238,0.4) !important; color: #22d3ee !important; }
        .asset-card:hover { border-color: rgba(34,211,238,0.4) !important; }
        .delete-btn:hover { background: rgba(251,113,133,0.2) !important; }
        .run-btn:hover:not(:disabled) { transform: translateY(-2px); box-shadow: 0 15px 25px -5px rgba(124,92,255,0.5) !important; }
        .run-btn:active:not(:disabled) { transform: translateY(1px); }
        .optimize-btn:hover { background: rgba(182,242,74,0.2) !important; transform: translateY(-1px); }
        
        input[type=range] {
          -webkit-appearance: none;
          width: 100%;
          background: transparent;
        }
        input[type=range]::-webkit-slider-thumb {
          -webkit-appearance: none;
          height: 16px;
          width: 16px;
          border-radius: 50%;
          background: #22d3ee;
          cursor: pointer;
          margin-top: -6px;
          box-shadow: 0 0 10px rgba(34,211,238,0.5);
        }
        input[type=range]::-webkit-slider-runnable-track {
          width: 100%;
          height: 4px;
          cursor: pointer;
          background: rgba(76,64,140,0.8);
          border-radius: 2px;
        }
        input[type=range]:focus {
          outline: none;
        }

        @media print {
          body { background: #0a0f24 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .hide-on-print { display: none !important; }
          .layout-grid { display: block !important; }
          .print-full-width { width: 100% !important; margin: 0 !important; padding: 0 !important; }
          .simulator-container { padding: 0 !important; }
          .print-border-visible { border: 1px solid #334155 !important; margin-bottom: 20px !important; page-break-inside: avoid; }
          .print-page-break { page-break-before: always; }
        }
      `}} />
    </div>
  );
}

function MetricCard({ title, value, highlight, sub, color }) {
  const mainColor = color || (highlight ? '#b6f24a' : '#fff');
  return (
    <div style={{ background: 'rgba(6,8,24,0.5)', padding: '20px', borderRadius: '16px', border: '1px solid rgba(76,64,140,0.4)' }}>
      <div style={{ fontSize: '0.8rem', color: '#8a93b2', marginBottom: '8px' }}>{title}</div>
      <div style={{ fontSize: '1.6rem', fontWeight: 'bold', color: mainColor }}>{value}</div>
      {sub && <div style={{ fontSize: '0.75rem', color: '#6b7398', marginTop: '8px' }}>{sub}</div>}
    </div>
  );
}

function HeatmapBar({ data, groupKey, colors }) {
  if (!data) return null;
  const groups = {};
  data.forEach(a => {
    const k = a[groupKey] || 'Other';
    if(!groups[k]) groups[k] = 0;
    groups[k] += a.weight;
  });
  
  const entries = Object.entries(groups).sort((a,b) => b[1] - a[1]);
  
  return (
    <div>
      <div style={{ display: 'flex', width: '100%', height: '12px', borderRadius: '6px', overflow: 'hidden', marginBottom: '15px' }}>
        {entries.map(([k, w], i) => (
          <div key={k} style={{ width: `${w * 100}%`, background: colors[i % colors.length], transition: 'width 0.5s ease' }} title={`${k}: ${(w*100).toFixed(1)}%`}></div>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
        {entries.map(([k, w], i) => (
          <div key={k} style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', color: '#c3c9e0' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: colors[i % colors.length] }}></span>
            {k} ({(w*100).toFixed(1)}%)
          </div>
        ))}
      </div>
    </div>
  );
}

function CorrelationGrid({ corMat, assets }) {
  if (!corMat || !assets || assets.length === 0) return null;
  const N = assets.length;
  
  const getColor = (r) => {
    if (r >= 0) return `rgba(34, 197, 94, ${Math.max(0.1, r * 0.8)})`;
    return `rgba(239, 68, 68, ${Math.max(0.1, Math.abs(r) * 0.8)})`;
  };

  return (
    <div style={{ overflowX: 'auto', paddingBottom: '10px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: `100px repeat(${N}, 1fr)`, gap: '4px', minWidth: `${N * 60 + 100}px` }}>
        {/* Header Row */}
        <div></div>
        {assets.map((a, i) => (
          <div key={`h-${i}`} style={{ fontSize: '0.7rem', color: '#8a93b2', textAlign: 'center', transform: 'rotate(-45deg)', transformOrigin: 'bottom center', height: '40px', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
            {a.symbol.split('.')[0]}
          </div>
        ))}
        
        {/* Matrix Rows */}
        {corMat.map((row, i) => (
          <div key={`r-${i}`} style={{ display: 'contents' }}>
            <div style={{ fontSize: '0.75rem', color: '#e6e9f7', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', paddingRight: '10px' }}>
              {assets[i].symbol.split('.')[0]}
            </div>
            {row.map((val, j) => {
              const isSelf = i === j;
              return (
                <div key={`c-${i}-${j}`} style={{ background: isSelf ? 'rgba(76,64,140,0.5)' : getColor(val), color: isSelf ? '#6b7398' : '#fff', fontSize: '0.75rem', fontWeight: 'bold', display: 'flex', alignItems: 'center', justifyContent: 'center', height: '45px', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.05)' }} title={`${assets[i].symbol} vs ${assets[j].symbol}: ${val.toFixed(2)}`}>
                  {isSelf ? '-' : val.toFixed(2)}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

function TrajectoryChart({ pathData, startValue, periodUnit, periodValue, currency = 'USD' }) {
  if (!pathData || pathData.length === 0) return null;

  // ── Layout constants ──────────────────────────────────────────────────────
  const PAD = { top: 24, right: 24, bottom: 52, left: 80 };
  const W = 960;
  const H = 300;
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;

  // ── Convert fractional-year index to display label ────────────────────────
  const toLabel = (yearFrac) => {
    const unit = periodUnit || 'Years';
    if (unit === 'Days')   return Math.round(yearFrac * 365);
    if (unit === 'Weeks')  return Math.round(yearFrac * 52);
    if (unit === 'Months') return Math.round(yearFrac * 12);
    return +yearFrac.toFixed(1); // Years
  };

  // ── Scale helpers ─────────────────────────────────────────────────────────
  const maxYear = Math.max(...pathData.map(d => d.year));
  const getX = (yearFrac) => (maxYear === 0 ? 0 : (yearFrac / maxYear) * innerW);

  let minVal = Infinity, maxVal = -Infinity;
  pathData.forEach(d => {
    minVal = Math.min(minVal, d.p5);
    maxVal = Math.max(maxVal, d.p90);
  });
  minVal = Math.max(0, minVal * 0.9);
  maxVal = maxVal * 1.05;
  const range = maxVal - minVal || 1;
  const getY = (val) => innerH - ((val - minVal) / range) * innerH;

  // ── Build SVG path strings ────────────────────────────────────────────────
  const pathStr = (key) =>
    pathData.map((d, i) => `${i === 0 ? 'M' : 'L'} ${getX(d.year)} ${getY(d[key])}`).join(' ');

  const d5  = pathStr('p5');
  const d50 = pathStr('p50');
  const d90 = pathStr('p90');
  const coneTop    = pathData.map((d, i) => `${i === 0 ? 'M' : 'L'} ${getX(d.year)} ${getY(d.p90)}`).join(' ');
  const coneBottom = pathData.slice().reverse().map(d => `L ${getX(d.year)} ${getY(d.p5)}`).join(' ');
  const conePath   = `${coneTop} ${coneBottom} Z`;

  // ── Y-axis ticks (5 evenly spaced) ───────────────────────────────────────
  const formatMoney = (v) => {
    return formatPriceCompact(v, currency || 'USD');
  };
  const Y_TICKS = 5;
  const yTicks = Array.from({ length: Y_TICKS + 1 }, (_, i) => minVal + (range * i) / Y_TICKS);

  // ── X-axis ticks (up to 8 evenly spaced from data points) ─────────────────
  const xTickCount = Math.min(pathData.length - 1, 8);
  const xTicks = Array.from({ length: xTickCount + 1 }, (_, i) => {
    const idx = Math.round((i / xTickCount) * (pathData.length - 1));
    return pathData[idx];
  });

  const unitLabel = periodUnit || 'Years';
  const lastP = pathData[pathData.length - 1];

  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: '100%', overflow: 'visible' }}>
      {/* ── Gradient defs ── */}
      <defs>
        <linearGradient id="coneGrad" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.15" />
          <stop offset="100%" stopColor="#22d3ee" stopOpacity="0.02" />
        </linearGradient>
      </defs>

      <g transform={`translate(${PAD.left},${PAD.top})`}>
        {/* ── Y grid lines + labels ── */}
        {yTicks.map((v, i) => (
          <g key={i}>
            <line x1={0} y1={getY(v)} x2={innerW} y2={getY(v)}
              stroke="rgba(255,255,255,0.07)" strokeWidth="1" />
            <text x={-8} y={getY(v) + 4} textAnchor="end"
              fill="#6b7398" fontSize="11" fontFamily="Inter,sans-serif">
              {formatMoney(v)}
            </text>
          </g>
        ))}

        {/* ── X grid lines + labels ── */}
        {xTicks.map((d, i) => (
          <g key={i}>
            <line x1={getX(d.year)} y1={0} x2={getX(d.year)} y2={innerH}
              stroke="rgba(255,255,255,0.06)" strokeWidth="1" strokeDasharray="3,3" />
            <text x={getX(d.year)} y={innerH + 20} textAnchor="middle"
              fill="#6b7398" fontSize="11" fontFamily="Inter,sans-serif">
              {toLabel(d.year)}
            </text>
          </g>
        ))}

        {/* ── Axis labels ── */}
        <text x={innerW / 2} y={innerH + 44} textAnchor="middle"
          fill="#8a93b2" fontSize="12" fontFamily="Inter,sans-serif">
          {unitLabel}
        </text>
        <text x={-innerH / 2} y={-58} textAnchor="middle"
          fill="#8a93b2" fontSize="12" fontFamily="Inter,sans-serif"
          transform="rotate(-90)">
          Wealth ({currencySymbol(currency || 'USD').trim()})
        </text>

        {/* ── Start baseline ── */}
        <line x1={0} y1={getY(startValue)} x2={innerW} y2={getY(startValue)}
          stroke="rgba(255,255,255,0.12)" strokeWidth="1" strokeDasharray="4,4" />

        {/* ── Cone fill ── */}
        <path d={conePath} fill="url(#coneGrad)" />

        {/* ── Bear line (p5) ── */}
        <path d={d5} fill="none" stroke="#fb7185" strokeWidth="2"
          strokeDasharray="6,4" strokeLinecap="round" />

        {/* ── Median line (p50) ── */}
        <path d={d50} fill="none" stroke="#22d3ee" strokeWidth="3"
          strokeLinecap="round" />

        {/* ── Bull line (p90) ── */}
        <path d={d90} fill="none" stroke="#b6f24a" strokeWidth="2"
          strokeDasharray="6,4" strokeLinecap="round" />

        {/* ── Terminal dots ── */}
        <circle cx={getX(lastP.year)} cy={getY(lastP.p90)} r="5" fill="#b6f24a" />
        <circle cx={getX(lastP.year)} cy={getY(lastP.p50)} r="6" fill="#22d3ee" />
        <circle cx={getX(lastP.year)} cy={getY(lastP.p5)}  r="5" fill="#fb7185" />

        {/* ── Terminal value labels ── */}
        <text x={getX(lastP.year) + 8} y={getY(lastP.p90) + 4}
          fill="#b6f24a" fontSize="11" fontFamily="Inter,sans-serif" fontWeight="600">
          {formatMoney(lastP.p90)}
        </text>
        <text x={getX(lastP.year) + 8} y={getY(lastP.p50) + 4}
          fill="#22d3ee" fontSize="11" fontFamily="Inter,sans-serif" fontWeight="600">
          {formatMoney(lastP.p50)}
        </text>
        <text x={getX(lastP.year) + 8} y={getY(lastP.p5) + 4}
          fill="#fb7185" fontSize="11" fontFamily="Inter,sans-serif" fontWeight="600">
          {formatMoney(lastP.p5)}
        </text>
      </g>
    </svg>
  );
}
