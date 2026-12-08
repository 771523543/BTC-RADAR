const { test } = require("node:test");
const assert = require("node:assert/strict");
const ts = require("typescript");
require.extensions[".ts"] = (mod, filename) => {
  const fs = require("node:fs");
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  mod._compile(output, filename);
};
const core = require("../lib/technical-analysis.ts");
function candles(n=260) {
  const now=Date.now();
  return Array.from({length:n},(_,i)=>{
    const close=100+i*0.12+Math.sin(i/5)*2;
    const open=close-0.3;
    return {openTime:now-(n-i)*60000,closeTime:now-(n-i)*60000+59999,open,high:close+0.8,low:open-0.7,close,volume:100+i%17,quoteVolume:(100+i%17)*close,trades:10};
  });
}
const tf=core.TIMEFRAMES.find(x=>x.id==="1m");
test("SMA and EMA return deterministic values",()=>{
  assert.equal(core.sma([1,2,3,4,5],3),4);
  assert.equal(core.ema([1,2,3,4,5],3),4);
  assert.equal(core.sma([1,2],3),null);
});
test("RSI stays within 0..100 and handles monotonic rises",()=>{
  const v=core.rsi(Array.from({length:20},(_,i)=>i+1));
  assert.equal(v,100);
});
test("data validation removes duplicates and rejects insufficient samples",()=>{
  const data=candles(30);
  const result=core.validateCandles([...data,data[4]],tf);
  assert.ok(result.warnings.some(x=>x.includes("مكررة")));
  assert.equal(result.status,"insufficient");
});
test("analysis computes indicator values and bounded component scores",()=>{
  const a=core.analyzeTimeframe(candles(),tf);
  assert.equal(a.status,"ready");
  assert.ok(a.indicators.rsi14>=0&&a.indicators.rsi14<=100);
  const score=core.scoreComponents([a],{available:false,score:null});
  for(const c of Object.values(score.components))if(c.score!==null)assert.ok(c.score>=0&&c.score<=100);
  assert.ok(score.overall===null||(score.overall>=0&&score.overall<=100));
});
test("support and resistance zones are bounded and classified",()=>{
  const z=core.findZones(candles(), "1m", 120);
  assert.ok(z.support.every(x=>x.type==="support"&&x.low<=x.high));
  assert.ok(z.resistance.every(x=>x.type==="resistance"&&x.low<=x.high));
});
test("liquidity is unknown when order book is missing; no fabricated depth or slippage",()=>{
  const l=core.analyzeLiquidity(null,null,1,100);
  assert.equal(l.score,null);
  assert.equal(l.bidDepth,null);
  assert.equal(l.slippagePct,null);
  assert.equal(l.available,false);
});
test("missing order-book data cannot produce a liquidity score",()=>{
  const a=core.analyzeTimeframe(candles(),tf);
  const score=core.scoreComponents([a],{available:false,score:null});
  assert.equal(score.components.liquidity.score,null);
});

test("one-second interval is not selectable for Futures",()=>{
  assert.equal(core.TIMEFRAMES.some(x=>x.id==="1s"),false);
});
test("missing candle count is reported instead of hidden",()=>{
  const data=candles(80);
  const result=core.validateCandles(data.filter((_,i)=>i!==40),tf);
  assert.equal(result.missingCandles,1);
});
test("missing Futures order book does not turn order count into zero",()=>{
  const result=core.analyzeLiquidity(null,null,null,100);
  assert.equal(result.largeOrders,null);
});
