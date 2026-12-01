"use client";
import { useEffect, useRef, useState } from "react";
import { RotateCcw, ShoppingCart, TrendingDown } from "lucide-react";
import { fetchFuturesSnapshot, subscribeBinanceLive } from "@/lib/market";
import { advanceManagedTrade, SIMULATED_FEE_RATE } from "@/lib/trade-engine";

type Trade={id:number;side:"buy"|"sell"|"short"|"cover";price:number;qty:number;total:number;fee:number;time:string;pnl?:number};
type Account={cash:number;btc:number;averageEntry:number;shortBtc:number;shortAverageEntry:number;realized:number;trades:Trade[]};
type AutoPaperTrade={id:string;openedAt:number;frame:string;side:"LONG"|"SHORT";entry:number;sl:number;tp1:number;tp2:number;qty:number;remainingQty?:number;tp1Hit?:boolean;realizedPnl?:number;notional:number;status:string;closePrice?:number;pnl?:number;snapshot:{volumeRatio:number;longScore:number;shortScore:number;trend1h:string;trend4h:string;support:number|null;resistance:number|null;funding:number;oi:number;pattern:string;reason:string}};
const START=10000,FEE=SIMULATED_FEE_RATE;
const money=(n:number,d=2)=>Number.isFinite(n)?n.toLocaleString("en-US",{minimumFractionDigits:d,maximumFractionDigits:d}):"—";
const blank=():Account=>({cash:START,btc:0,averageEntry:0,shortBtc:0,shortAverageEntry:0,realized:0,trades:[]});

export default function PaperTradingPage(){
 const [price,setPrice]=useState(0),[connected,setConnected]=useState(false);
 const [account,setAccount]=useState<Account>(blank),[ready,setReady]=useState(false),[autoTrades,setAutoTrades]=useState<AutoPaperTrade[]>([]);
 const [mode,setMode]=useState<"buy"|"sell"|"short">("buy"),[amount,setAmount]=useState("100"),[notice,setNotice]=useState("");
 const orderLock=useRef(false);
 useEffect(()=>{try{const saved=localStorage.getItem("btc-radar-paper-account-v1");if(saved){const p=JSON.parse(saved) as Account;if(Number.isFinite(p.cash)&&p.cash>=0&&Number.isFinite(p.btc)&&p.btc>=0&&Number.isFinite(p.averageEntry)&&p.averageEntry>=0&&Number.isFinite(p.realized)&&Array.isArray(p.trades))setAccount({...blank(),...p,shortBtc:Number.isFinite(p.shortBtc)&&p.shortBtc>=0?p.shortBtc:0,shortAverageEntry:Number.isFinite(p.shortAverageEntry)&&p.shortAverageEntry>=0?p.shortAverageEntry:0,trades:p.trades.filter((t:Trade)=>t&&Number.isFinite(t.price)&&Number.isFinite(t.qty)&&Number.isFinite(t.total)).slice(0,100)});}}catch{}setReady(true);},[]);
 useEffect(()=>{if(ready)try{localStorage.setItem("btc-radar-paper-account-v1",JSON.stringify(account));}catch{}},[account,ready]);
 useEffect(()=>{const refresh=()=>{try{const raw=localStorage.getItem("btc-radar-signal-log-v1");const parsed=raw?JSON.parse(raw):[];setAutoTrades(Array.isArray(parsed)?parsed.filter((x:any)=>x&&typeof x.id==="string"&&Number.isFinite(x.entry)&&Number.isFinite(x.qty)).slice(0,200):[]);}catch{setAutoTrades([]);}};refresh();window.addEventListener("storage",refresh);window.addEventListener("btc-radar-paper-trades-updated",refresh);return()=>{window.removeEventListener("storage",refresh);window.removeEventListener("btc-radar-paper-trades-updated",refresh);};},[]);
 useEffect(()=>{
  let active=true,lastLiveAt=0;
  const unsubscribe=subscribeBinanceLive(update=>{
   if(!active)return;
   setConnected(update.status==="live");
   if(update.price!==undefined&&Number.isFinite(update.price)&&update.price>0){
    lastLiveAt=Date.now();setPrice(update.price);setConnected(true);
   }
  });
  const fallback=async()=>{
   try{
    const snapshot=await fetchFuturesSnapshot(["15m"],1);
    if(!active)return;
    if(Date.now()-lastLiveAt>=12000){setPrice(snapshot.price);setConnected(true);}
   }catch{if(active&&Date.now()-lastLiveAt>=12000)setConnected(false);}
  };
  void fallback();const timer=setInterval(()=>{if(Date.now()-lastLiveAt>=12000)void fallback();},12000);
  return()=>{active=false;unsubscribe();clearInterval(timer);};
 },[]);
 useEffect(()=>{
  if(!price||!autoTrades.length)return;
  const next=autoTrades.map(t=>advanceManagedTrade(t,price));
  if(next.some((t,i)=>t.status!==autoTrades[i]?.status)){
   setAutoTrades(next);
   try{localStorage.setItem("btc-radar-signal-log-v1",JSON.stringify(next));window.dispatchEvent(new Event("btc-radar-paper-trades-updated"));}catch{}
  }
 },[price,autoTrades]);
 const isAutoOpen=(t:AutoPaperTrade)=>t.status==="مفتوحة"||t.status==="حقق TP1 جزئياً";
 const autoFloating=(t:AutoPaperTrade)=>{
  if(!price||price<=0)return 0;
  const qty=t.remainingQty??t.qty;
  const gross=(t.side==="LONG"?(price-t.entry):(t.entry-price))*qty;
  return gross-(t.entry+price)*qty*FEE;
 };
 const autoRealized=autoTrades.reduce((sum,t)=>sum+(isAutoOpen(t)?(t.realizedPnl??0):(t.pnl??t.realizedPnl??0)),0);
 const autoUnrealized=autoTrades.filter(t=>isAutoOpen(t)&&price>0).reduce((sum,t)=>sum+autoFloating(t),0);
 const equity=account.cash+account.btc*price-account.shortBtc*price+autoRealized+autoUnrealized,positionValue=account.btc*price;
 const longUnrealized=account.btc>0&&price>0?(price-account.averageEntry)*account.btc:0,shortUnrealized=account.shortBtc>0&&price>0?(account.shortAverageEntry-price)*account.shortBtc:0,unrealized=longUnrealized+shortUnrealized+autoUnrealized,totalPnl=account.realized+autoRealized+unrealized;
 const execute=()=>{if(orderLock.current)return;orderLock.current=true;setNotice("");const value=Number(amount);if(!price||!Number.isFinite(value)||value<=0){setNotice("أدخل كمية صحيحة وانتظر السعر المباشر.");orderLock.current=false;return;}if(mode==="buy"){if(account.shortBtc>0){const qty=Math.min(account.shortBtc,value/price),total=qty*price,fee=total*FEE;if(total+fee>account.cash){setNotice("الرصيد النقدي التجريبي لا يكفي لإغلاق الشورت مع الرسوم.");orderLock.current=false;return;}const pnl=(account.shortAverageEntry-price)*qty-fee,remaining=Math.max(0,account.shortBtc-qty),trade:Trade={id:Date.now(),side:"cover",price,qty,total,fee,pnl,time:new Date().toLocaleString("ar")};setAccount(old=>({...old,cash:old.cash-total-fee,shortBtc:remaining,shortAverageEntry:remaining<1e-12?0:old.shortAverageEntry,realized:old.realized+pnl,trades:[trade,...old.trades].slice(0,100)}));setNotice("تم الشراء لإغلاق "+money(qty,8)+" BTC من الشورت. الربح/الخسارة: "+money(pnl)+" USDT.");}else{const fee=value*FEE;if(value+fee>account.cash){setNotice("الرصيد التجريبي لا يكفي مع الرسوم.");orderLock.current=false;return;}const qty=value/price,nextQty=account.btc+qty,nextAverage=(account.btc*account.averageEntry+value+fee)/nextQty,trade:Trade={id:Date.now(),side:"buy",price,qty,total:value,fee,time:new Date().toLocaleString("ar")};setAccount(old=>({...old,cash:old.cash-value-fee,btc:nextQty,averageEntry:nextAverage,trades:[trade,...old.trades].slice(0,100)}));setNotice("تم الشراء التجريبي فقط؛ لم يُرسل أي أمر إلى Binance.");}}else if(mode==="sell"){const qty=value;if(account.btc<=1e-12){setNotice("لا تملك BTC للبيع. اختر «فتح SHORT» للبيع دون امتلاك البيتكوين.");orderLock.current=false;return;}if(qty>account.btc+1e-12){setNotice("الكمية أكبر من رصيد BTC المملوك؛ خفّض الكمية أو اختر فتح SHORT.");orderLock.current=false;return;}const total=qty*price,fee=total*FEE,proceeds=total-fee,pnl=proceeds-qty*account.averageEntry,remaining=Math.max(0,account.btc-qty),trade:Trade={id:Date.now(),side:"sell",price,qty,total,fee,pnl,time:new Date().toLocaleString("ar")};setAccount(old=>({...old,cash:old.cash+proceeds,btc:remaining,averageEntry:remaining<1e-12?0:old.averageEntry,realized:old.realized+pnl,trades:[trade,...old.trades].slice(0,100)}));setNotice("تم بيع BTC المملوك تجريبياً. نتيجة العملية: "+money(pnl)+" USDT.");}else{const qty=value,total=qty*price,fee=total*FEE;if(total+fee>account.cash){setNotice("قيمة الشورت تتجاوز رأس المال النقدي المتاح في المحاكاة؛ خفّض كمية BTC.");orderLock.current=false;return;}const netProceeds=total-fee,nextQty=account.shortBtc+qty,nextAverage=(account.shortBtc*account.shortAverageEntry+netProceeds)/nextQty,trade:Trade={id:Date.now(),side:"short",price,qty,total,fee,time:new Date().toLocaleString("ar")};setAccount(old=>({...old,cash:old.cash+netProceeds,shortBtc:nextQty,shortAverageEntry:nextAverage,trades:[trade,...old.trades].slice(0,100)}));setNotice("تم فتح شورت مباشرةً دون الحاجة لامتلاك BTC. اشترِ لاحقاً من تبويب الشراء لإغلاقه؛ محاكاة فقط.");}orderLock.current=false;};
 const reset=()=>{if(window.confirm("هل تريد تصفير الحساب التجريبي وحذف سجل الصفقات؟")){setAccount(blank());setAmount("100");setNotice("عاد الحساب إلى 10,000 USDT افتراضية.");}};
 return <main className="shell paper-only">
  <section className="paper-section-head"><div><div className="eyebrow">محاكاة تعليمية · لا أموال حقيقية</div><h2>التداول التجريبي</h2><p>طبّق ما تعلمته من التحليل على شراء وبيع افتراضيين، بما في ذلك فتح الشورت بالبيع أولاً ثم إغلاقه بالشراء.</p></div><span className={"paper-live "+(connected?"online":"")}>{connected?"السعر متصل":"بانتظار السعر"}</span></section>
  <section className="paper-live-price panel"><div><span>سعر البيتكوين المباشر · BTC/USDT</span><strong>{price?money(price)+" USDT":"جارٍ تحميل السعر..."}</strong></div><span className={"paper-live "+(connected?"online":"")}>{connected?"● متصل الآن":"○ غير متصل"}</span></section>
  <section className="paper-account-grid">
   <article className="panel paper-balance"><span className="muted">إجمالي قيمة الحساب</span><strong>{money(equity)} <small>USDT</small></strong><span className={"paper-pnl "+(totalPnl>=0?"positive":"negative")}>{totalPnl>=0?"+":""}{money(totalPnl)} USDT · الربح/الخسارة الكلي</span></article>
   <article className="panel paper-stat"><span className="muted">الرصيد النقدي</span><strong>{money(account.cash)} <small>USDT</small></strong></article>
   <article className="panel paper-stat"><span className="muted">قيمة BTC المملوك</span><strong>{money(positionValue)} <small>USDT</small></strong><span className="muted">{money(account.btc,8)} BTC</span></article>
   <article className="panel paper-stat"><span className="muted">الشورت المفتوح</span><strong>{money(account.shortBtc,8)} <small>BTC</small></strong><span className="muted">متوسط البيع: {account.shortAverageEntry?money(account.shortAverageEntry):"—"} USDT</span></article>
   <article className="panel paper-stat"><span className="muted">غير المحقق</span><strong className={unrealized>=0?"positive":"negative"}>{unrealized>=0?"+":""}{money(unrealized)}</strong><span className="muted">يتغير مع السعر</span></article>
   <article className="panel paper-stat"><span className="muted">صافي الربح/الخسارة المحقق</span><strong className={account.realized>=0?"positive":"negative"}>{account.realized>=0?"+":""}{money(account.realized)}</strong></article>
  </section>
  <section className="panel paper-history"><div className="section-head"><div><h3>صفقات المحرك التلقائية · BTC RADAR</h3><p className="muted">تُفتح آلياً من الإشارات الصالحة · لا تحتاج ضغط زر · تجريبي فقط</p></div><span className="paper-demo-tag">{autoTrades.filter(isAutoOpen).length} مفتوحة</span></div>
   <div className="paper-estimate"><span>ربح/خسارة محقق<b>{money(autoRealized)} USDT</b></span><span>ربح/خسارة عائم<b>{money(autoUnrealized)} USDT</b></span><span>عدد الصفقات<b>{autoTrades.length}</b></span></div>
   {autoTrades.length?<div className="paper-table-wrap"><table className="paper-table"><thead><tr><th>الإشارة</th><th>الدخول / SL</th><th>TP1 / TP2</th><th>الحجم BTC</th><th>الفوليوم</th><th>النتيجة</th></tr></thead><tbody>{autoTrades.map(t=><tr key={t.id}><td><b className={t.side==="LONG"?"positive":"negative"}>{t.side} · {t.frame}</b><div className="muted">{new Date(t.openedAt).toLocaleString("ar")}</div></td><td>{money(t.entry)} / {money(t.sl)}</td><td>{money(t.tp1)} / {money(t.tp2)}</td><td>{money(t.qty,6)}</td><td>{money(t.snapshot?.volumeRatio??0,2)}×</td><td><b className={isAutoOpen(t)?"":(t.pnl??0)>=0?"positive":"negative"}>{t.status}</b><div>{isAutoOpen(t)?money((t.realizedPnl??0)+autoFloating(t)):money(t.pnl??0)} USDT</div></td></tr>)}</tbody></table></div>:<div className="paper-empty">بانتظار أول إشارة مؤهلة من محرك BTC RADAR. لا تُفتح صفقة عند NO TRADE.</div>}
   {autoTrades.length>0&&<p className="paper-disclaimer">تُحفظ لقطة الفوليوم والاتجاهات والدعم والمقاومة والتمويل والفائدة المفتوحة وسبب الإشارة في سجل الإشارات بصفحة المساعد لتحليل الصفقات الخاسرة. صفقات المحرك منفصلة عن أوامر الشراء والبيع اليدوية.</p>}
  </section>
  <section className="panel paper-trade-panel"><div className="section-head"><div><h3>تنفيذ صفقة تدريبية</h3><p className="muted">السعر الحالي: {price?money(price)+" USDT":"جارٍ التحميل"} · رسوم المحاكاة 0.10%</p></div><span className="paper-demo-tag">تجريبي فقط</span></div>
   <div className="paper-tabs"><button className={mode==="buy"?"buy-active":""} onClick={()=>{setMode("buy");setNotice("");}}><ShoppingCart size={16}/> شراء / إغلاق SHORT</button><button className={mode==="sell"?"sell-active":""} onClick={()=>{setMode("sell");setNotice("");}}><TrendingDown size={16}/> بيع المملوك</button><button className={mode==="short"?"sell-active":""} onClick={()=>{setMode("short");setNotice("");setAmount("0.001");}}>فتح SHORT مباشرة</button></div>
   <label className="paper-label">{mode==="buy"?"المبلغ بالـ USDT":"كمية BTC المراد "+(mode==="short"?"بيعها على المكشوف":"بيعها من رصيدك")}</label><div className="paper-input-row"><input type="number" inputMode="decimal" min="0" step="any" value={amount} onChange={e=>setAmount(e.target.value)}/><span>{mode==="buy"?"USDT":"BTC"}</span></div>
   <div className="paper-quick">{mode==="buy"?<><button onClick={()=>setAmount("100")}>100</button><button onClick={()=>setAmount("500")}>500</button><button onClick={()=>setAmount("1000")}>1,000</button><button onClick={()=>setAmount(String(Math.max(0,account.cash/(1+FEE)).toFixed(2)))}>استخدم المتاح</button></>:mode==="short"?<><button onClick={()=>setAmount("0.001")}>0.001 BTC</button><button onClick={()=>setAmount("0.005")}>0.005 BTC</button><button onClick={()=>setAmount("0.01")}>0.01 BTC</button></>:<><button onClick={()=>setAmount(account.btc>0?(account.btc*.25).toFixed(8):"0.001")}>25% من BTC</button><button onClick={()=>setAmount(account.btc>0?(account.btc*.5).toFixed(8):"0.005")}>50% من BTC</button><button onClick={()=>setAmount(account.btc>0?account.btc.toFixed(8):"0.01")}>بيع الكل</button></>}</div>
   <div className="paper-estimate"><span>الكمية/القيمة التقديرية<b>{price&&Number(amount)>0?(mode==="buy"?money(Number(amount)/price,8)+" BTC":money(Number(amount)*price)+" USDT"):"—"}</b></span><span>الرسوم التقديرية<b>{price&&Number(amount)>0?money((mode==="buy"?Number(amount):Number(amount)*price)*FEE)+" USDT":"—"}</b></span><span>متوسط الشراء<b>{account.averageEntry?money(account.averageEntry)+" USDT":"—"}</b></span></div>
   <button className={"paper-submit "+(mode==="buy"?"buy":"sell")} onClick={execute} disabled={!ready||!price}>{mode==="buy"?(account.shortBtc>0?"شراء لإغلاق الشورت":"شراء تجريبي"):mode==="short"?"تأكيد فتح SHORT":"بيع BTC المملوك"}</button>{notice&&<p className="paper-notice">{notice}</p>}<p className="paper-disclaimer">المحاكاة لا تتصل بحساب Binance ولا تنفذ صفقات حقيقية. قد يختلف سعر التنفيذ الفعلي عن السعر المعروض.</p>
  </section>
  <section className="panel paper-history"><div className="section-head"><div><h3>آخر الصفقات</h3><p className="muted">يحفظ الحساب على هذا الجهاز والمتصفح</p></div><button className="clear-btn" onClick={reset}><RotateCcw size={14}/> إعادة ضبط الحساب</button></div>
   {account.trades.length?<div className="paper-table-wrap"><table className="paper-table"><thead><tr><th>العملية</th><th>السعر</th><th>الكمية BTC</th><th>الإجمالي</th><th>الرسوم</th><th>النتيجة</th></tr></thead><tbody>{account.trades.map(t=><tr key={t.id}><td><b className={t.side==="buy"?"positive":"negative"}>{t.side==="buy"?"شراء":t.side==="sell"?"بيع":t.side==="short"?"فتح شورت":"إغلاق شورت"}</b></td><td>{money(t.price)}</td><td>{money(t.qty,8)}</td><td>{money(t.total)}</td><td>{money(t.fee)}</td><td className={t.pnl===undefined?"":t.pnl>=0?"positive":"negative"}>{t.pnl===undefined?"—":(t.pnl>=0?"+":"")+money(t.pnl)}</td></tr>)}</tbody></table></div>:<div className="paper-empty">لم تنفذ أي صفقة بعد. ابدأ بكمية صغيرة للتدرب.</div>}
    </section><footer><span>BTC RADAR · لوحة واحدة</span><span>بيانات السوق من Binance</span><span>التداول التجريبي فقط</span></footer>
 </main>;
}
