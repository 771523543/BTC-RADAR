import { MODES, atr as marketAtr, calculateLevels, ema as marketEma, rsi as marketRsi, selectStructuralTradeLevels, type Level, type TradingMode } from "./market";
import { buildSharedTradeLevels } from "./trade-engine";

/** Shared decision engine used by Instant and historical walk-forward replay. */
export type Frame = "5m" | "15m" | "1h" | "4h";
export type C = { time:number; closeTime:number; open:number; high:number; low:number; close:number; volume:number };
export type Trend4H = { ema20:number; ema50:number; direction:"صاعد"|"هابط"|"محايد" };
export type Data = { price:number; mark:number; funding:number; oi:number; oiDelta:number|null; candles:C[]; chartCandles:C[]; marketCandles:Record<Frame,C[]>; volumeAverage15m:number; trend1h:Trend4H; trend4h:Trend4H; updated:number };
export type TrainedWeights = {symbol:string;timeframe:string;weights:Record<string,number>;feature_stats:Record<string,{mean:number;std:number}>;rules_top20?:Array<{feature:string;weight:number}>;training_metrics?:{candles_downloaded?:number;test_rows?:number;accuracy_percent_above_threshold?:number}};
export type Side = "LONG" | "SHORT" | "NO TRADE";
export type BreakType = "BROKEN_SUPPORT" | "BROKEN_RESISTANCE";
export type BreakStatus = "instant" | "confirmed" | "retest" | "retest-confirmed" | "retest-bounce" | "retest-rejection" | "reclaimed" | "expired";
export type BreakTracker = {frame:Frame;level:number|null;type:BreakType|null;status:BreakStatus|null;remaining:number;lastCandleTime:number;detail:string;impactLong:number;impactShort:number;breakVolumeRatio?:number;testVolumeRatio?:number};
export type ReportCategory = "candles" | "levels" | "trades";
export type ReportEvent = "CANDLE_CLOSE" | "OPEN_TRADE" | "TP1_PARTIAL" | "SUPPORT_BREAK" | "RESISTANCE_BREAK" | "RETEST_OR_RECLAIM" | "TRADE_CLOSED_OR_EXPIRED" | "STREAK_GUARD";
export type EventReport = {id:string;time:number;frame:Frame;price:number;category:ReportCategory;events:ReportEvent[];title:string;reason:string;interpretation:string;figures:string;followUp:string;fullText:string};
export const fmt=(v:number,d=2)=>Number.isFinite(v)?v.toLocaleString("en-US",{minimumFractionDigits:d,maximumFractionDigits:d}):"—";
export const avg=(a:number[])=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
export type CandleCompressionMetrics={sampleSize:number;windowRange:number;averageCandleRange:number;medianCandleRange:number;windowRangeAtr:number|null;averageCandleRangeAtr:number|null;medianCandleRangeAtr:number|null};
/** Descriptive volatility diagnostic only; it never changes LONG/SHORT activation. */
export function measureCandleCompression(candles:C[],atrValue:number,lookback=20):CandleCompressionMetrics{
 const valid=Number.isInteger(lookback)&&lookback>0?candles.slice(-lookback).filter(x=>[x.high,x.low].every(Number.isFinite)&&x.high>=x.low):[];
 const ranges=valid.map(x=>Math.max(0,x.high-x.low));
 const sorted=[...ranges].sort((a,b)=>a-b);
 const averageCandleRange=avg(ranges),medianCandleRange=sorted.length?(sorted.length%2?sorted[(sorted.length-1)/2]:(sorted[sorted.length/2-1]+sorted[sorted.length/2])/2):0;
 const windowRange=valid.length?Math.max(...valid.map(x=>x.high))-Math.min(...valid.map(x=>x.low)):0;
 const validAtr=Number.isFinite(atrValue)&&atrValue>0;
 return{sampleSize:valid.length,windowRange,averageCandleRange,medianCandleRange,windowRangeAtr:validAtr?windowRange/atrValue:null,averageCandleRangeAtr:validAtr?averageCandleRange/atrValue:null,medianCandleRangeAtr:validAtr?medianCandleRange/atrValue:null};
}
// Thin adapters keep Instant's existing scalar interface while all indicator math lives in market.ts.
export function ema(values:number[],period:number){return marketEma(values,period).at(-1)??0;}
export function rsi(values:number[],period=14){return marketRsi(values,period)??50;}
export function atr(candles:C[],period=14){return marketAtr(candles,period);}
export type Pattern={name:string;nameAr:string;kind:"bull"|"bear"|"neutral";score:number;type:string;confirmation:number;status:"confirmed"|"pending"|"failed"|"weak"|"none";detail:string;signal:C|null;volumeConfirmed:boolean};
export type PatternContext={support:number|null;resistance:number|null;nearSupport:boolean;nearResistance:boolean;sweepLow:boolean;sweepHigh:boolean;atr:number};
export type LevelEvidenceInput={priceBelowSupport:boolean;priceAboveResistance:boolean;nearSupport:boolean;nearResistance:boolean;supportBounce:boolean;resistanceRejection:boolean;supportSweep:boolean;resistanceSweep:boolean};
export function resolveLevelEvidence(input:LevelEvidenceInput){
 // Use the current price-relative S/R zones supplied by the caller.
 // A previously broken resistance can become support, and a broken support can become resistance.
 // An older break elsewhere must not suppress a valid reaction at the nearest current zone.
 const supportSweep=input.supportSweep;
 const resistanceSweep=input.resistanceSweep;
 // Proximity is context only: it must never award directional LONG/SHORT points.
 // A level becomes directional evidence only after a confirmed bounce/rejection or sweep.
 const support=input.supportBounce||supportSweep;
 const resistance=input.resistanceRejection||resistanceSweep;
 return{support,resistance,supportSweep,resistanceSweep};
}
export type EntryTriggerInput={levelReaction:boolean;breakConfirmed:boolean;retestConfirmed:boolean;patternConfirmed:boolean};
/** A directional score is not enough: every entry needs at least one completed trigger. */
export function hasDirectionalEntryTrigger(input:EntryTriggerInput){
 return input.levelReaction||input.breakConfirmed||input.retestConfirmed||input.patternConfirmed;
}
/** Prevent a completed but stale level reaction from authorizing a late chase. */
export function isPriceNearLevel(price:number,level:number,maxDistance:number){
 return Number.isFinite(price)&&Number.isFinite(level)&&Number.isFinite(maxDistance)&&maxDistance>=0&&Math.abs(price-level)<=maxDistance;
}
/** A confirmed break is actionable only while price remains near the broken level and on its new side. */
export function isFreshBreakEntry(price:number,level:number,direction:"LONG"|"SHORT",maxDistance:number){
 return isPriceNearLevel(price,level,maxDistance)&&(direction==="LONG"?price>level:price<level);
}
export type CrossedLevel={type:BreakType;level:number};
/** Find a real pivot level crossed between two consecutive prices.
 * Pivot identity comes from marketLevels.all, never from nearest-above/below display lists.
 */
export function findCrossedLevel(levels:Array<{price:number;side:"support"|"resistance"}>,fromPrice:number,toPrice:number):CrossedLevel|null{
 if(!Number.isFinite(fromPrice)||!Number.isFinite(toPrice)||fromPrice===toPrice)return null;
 const crossed=levels.filter(level=>Number.isFinite(level.price)&&level.price>0&&(
  level.side==="support"?fromPrice>=level.price&&toPrice<level.price:
  fromPrice<=level.price&&toPrice>level.price
 ));
 if(!crossed.length)return null;
 crossed.sort((a,b)=>Math.abs(fromPrice-a.price)-Math.abs(fromPrice-b.price));
 const level=crossed[0];
 return{type:level.side==="support"?"BROKEN_SUPPORT":"BROKEN_RESISTANCE",level:level.price};
}
export function pattern(c:C[],ctx:PatternContext):Pattern{
 const empty:Pattern={name:"لا يوجد نموذج قوي",nameAr:"لا يوجد نموذج واضح",kind:"neutral",score:0,type:"—",confirmation:0,status:"none",detail:"لا يوجد نموذج مكتمل ضمن آخر الشموع المغلقة",signal:null,volumeConfirmed:false};
 if(c.length<4)return empty;
 const n=c.length,confirmCandle=c[n-1],a=c[n-3],b=c[n-2],prior=c[n-4];
 const body=(z:C)=>Math.abs(z.close-z.open);
 const range=(z:C)=>Math.max(0,z.high-z.low);
 const upper=(z:C)=>Math.max(0,z.high-Math.max(z.open,z.close));
 const lower=(z:C)=>Math.max(0,Math.min(z.open,z.close)-z.low);
 const safeRatio=(v:number,d:number)=>d>0&&Number.isFinite(v)&&Number.isFinite(d)?v/d:0;
 const bull=(z:C)=>z.close>z.open,bear=(z:C)=>z.close<z.open;
 const small=(z:C)=>safeRatio(body(z),range(z))<=.32;
 const large=(z:C)=>safeRatio(body(z),range(z))>=.55;
 type Candidate={name:string;nameAr:string;kind:"bull"|"bear"|"neutral";type:string;signal:C;model:C[];baseScore:number};
 let found:Candidate|null=null;
 const priorDown=prior.close>a.close,priorUp=prior.close<a.close;
 const rb=range(b),bb=body(b),bu=upper(b),bl=lower(b),bodyRatio=safeRatio(bb,rb);
 // One-candle reversal patterns: the signal is the penultimate closed candle;
 // the latest closed candle is reserved exclusively for confirmation.
 if(!found&&bl>=2*bb&&small(b)&&bu<=Math.max(bb,rb*.25)&&priorDown)
  found={name:"Hammer / Bullish Pin Bar",nameAr:"المطرقة / شمعة دبوس صاعدة",kind:"bull",type:"انعكاسي صاعد",signal:b,model:[b],baseScore:8};
 if(!found&&bu>=2*bb&&small(b)&&bl<=Math.max(bb,rb*.25)&&priorUp)
  found={name:"Shooting Star / Bearish Pin Bar",nameAr:"الشهاب / شمعة دبوس هابطة",kind:"bear",type:"انعكاسي هابط",signal:b,model:[b],baseScore:8};
 const doji=bodyRatio<=.1,dragonfly=doji&&safeRatio(bu,rb)<=.1&&safeRatio(bl,rb)>=.65,gravestone=doji&&safeRatio(bl,rb)<=.1&&safeRatio(bu,rb)>=.65;
 if(!found&&dragonfly&&priorDown)found={name:"Dragonfly Doji",nameAr:"دوجي اليعسوب عند القاع",kind:"bull",type:"انعكاسي صاعد",signal:b,model:[b],baseScore:7};
 if(!found&&gravestone&&priorUp)found={name:"Gravestone Doji",nameAr:"دوجي شاهد القبر عند القمة",kind:"bear",type:"انعكاسي هابط",signal:b,model:[b],baseScore:7};
 if(!found&&!doji&&safeRatio(bb,rb)>=.9&&safeRatio(bu,rb)<=.05&&safeRatio(bl,rb)<=.05)
  found={name:"Marubozu",nameAr:"ماروبوزو · شمعة زخم",kind:bull(b)?"bull":"bear",type:"استمراري",signal:b,model:[b],baseScore:7};
 // Two-candle reversal patterns, with the last closed candle confirming them.
 if(!found&&bear(a)&&bull(b)&&b.open<=a.close&&b.close>=a.open&&body(b)>=body(a))
  found={name:"Bullish Engulfing",nameAr:"الابتلاع الشرائي",kind:"bull",type:"انعكاسي صاعد",signal:b,model:[a,b],baseScore:9};
 if(!found&&bull(a)&&bear(b)&&b.open>=a.close&&b.close<=a.open&&body(b)>=body(a))
  found={name:"Bearish Engulfing",nameAr:"الابتلاع البيعي",kind:"bear",type:"انعكاسي هابط",signal:b,model:[a,b],baseScore:9};
 // Three-candle reversal formations; the fourth/latest candle confirms the pattern.
 if(!found&&bear(prior)&&small(a)&&bull(b)&&large(prior)&&b.close>(prior.open+prior.close)/2)
  found={name:"Morning Star",nameAr:"نجمة الصباح",kind:"bull",type:"انعكاسي صاعد",signal:b,model:[prior,a,b],baseScore:10};
 if(!found&&bull(prior)&&small(a)&&bear(b)&&large(prior)&&b.close<(prior.open+prior.close)/2)
  found={name:"Evening Star",nameAr:"نجمة المساء",kind:"bear",type:"انعكاسي هابط",signal:b,model:[prior,a,b],baseScore:10};
 // Indecision patterns are informational and never generate directional points.
 if(!found&&doji)found={name:"Doji",nameAr:"دوجي · حيرة وتردد",kind:"neutral",type:"حيرة",signal:b,model:[b],baseScore:0};
 if(!found&&bodyRatio<=.35&&safeRatio(Math.min(bu,bl),rb)>=.15&&Math.abs(bu-bl)/Math.max(rb,1e-12)<=.35)
  found={name:"Spinning Top",nameAr:"سبينينغ توب · قمة دوارة",kind:"neutral",type:"حيرة",signal:b,model:[b],baseScore:0};
 if(!found)return empty;
 const modelHigh=Math.max(...found.model.map(z=>z.high)),modelLow=Math.min(...found.model.map(z=>z.low));
 const confirmation=found.kind==="bull"?modelHigh:found.kind==="bear"?modelLow:(modelHigh+modelLow)/2;
 const status=found.kind==="bull"?(confirmCandle.close>confirmation?"confirmed":"pending"):found.kind==="bear"?(confirmCandle.close<confirmation?"confirmed":"pending"):"pending";
 const signalIndex=c.findIndex(x=>x.time===found!.signal.time);
 const signalVolumeAverage=signalIndex>0?avg(c.slice(Math.max(0,signalIndex-20),signalIndex).map(x=>x.volume).filter(Number.isFinite)):0;
 const signalVolumeRatio=signalVolumeAverage>0&&Number.isFinite(found.signal.volume)?found.signal.volume/signalVolumeAverage:0;
 const volumeConfirmed=signalVolumeRatio>=1.1;
 const signalLow=found.signal.low,signalHigh=found.signal.high;
 const nearSupportContext=ctx.nearSupport||ctx.sweepLow||(ctx.support!==null&&ctx.atr>0&&Math.abs(signalLow-ctx.support)<=Math.max(ctx.atr*.5,ctx.support*.001));
 const nearResistanceContext=ctx.nearResistance||ctx.sweepHigh||(ctx.resistance!==null&&ctx.atr>0&&Math.abs(signalHigh-ctx.resistance)<=Math.max(ctx.atr*.5,ctx.resistance*.001));
 const correctContext=found.kind==="bull"?nearSupportContext:found.kind==="bear"?nearResistanceContext:true;
 const weakContext=found.type.startsWith("انعكاسي")&&!correctContext;
 const finalStatus=weakContext?"weak":status;
 const score=found.kind==="neutral"||weakContext||status!=="confirmed"?0:found.baseScore*(volumeConfirmed?1:.65);
 const detail=weakContext?"ضعيف السياق: النموذج الانعكاسي ظهر بعيداً عن "+(found.kind==="bull"?"الدعم / Sweep أسفل الدعم":"المقاومة / Sweep أعلى المقاومة")+".":status==="confirmed"?(volumeConfirmed?"تأكيد بالإغلاق؛ حجم شمعة النموذج ≥ 1.1× متوسط 20 شمعة سابقة":"تأكيد بالإغلاق؛ حجم شمعة النموذج أقل من 1.1× متوسط 20 شمعة سابقة"):"بانتظار التأكيد عند "+fmt(confirmation)+" ⏳ · يلزم إغلاق الشمعة التالية "+(found.kind==="bull"?"فوق المستوى":found.kind==="bear"?"تحت المستوى":"خارج نطاق الحيرة");
 return {...found,confirmation,status:finalStatus,score,detail,volumeConfirmed};
}
export type FinalSignalMetrics={schema:string;core:{longPct:number;shortPct:number;gapPoints:number;activation:{minimumScore:number;minimumGapPoints:number;passed:boolean}};readinessPct:number;contextPct:number;flowBreakPct:number;rrScorePct:number;rewardRiskRatio:number;riskPercent:number;decision:string;explanation:string;inputs:{closedCandles:number;liveC0Available:boolean;trend4h:string;trend1h:string;volumeRatio:number;oiDelta:number|null;funding:number|null;postBreakStatus:string;postBreakQuality:number;support:number|null;resistance:number|null}};
export type Evaluation={decision:Side;longPct:number;shortPct:number;gapPoints:number;minimumScore:number;minimumGapPoints:number;mode:TradingMode;riskPercent:number;entry:number;sl:number;tp1:number;tp2:number;riskDistance:number;rewardRiskRatio:number;activationPassed:boolean};
export type Plan={supportLevels:Level[];resistanceLevels:Level[];evaluation:Evaluation;signalLabel:string;mode:TradingMode;minimumScore:number;minimumGap:number;rangeTrading:boolean;rangePosition:number|null;trainedWeightBias:number;trainedWeightAdjustment:number;trainedWeightStatus:string;trainedWeightTopFeatures:string[];finalSignalMetrics:FinalSignalMetrics;side:Side;confidence:number;longScore:number;shortScore:number;longEntryTrigger:boolean;shortEntryTrigger:boolean;candidateLevelReaction:boolean;candidateBreakConfirmed:boolean;candidateRetestConfirmed:boolean;candidatePatternConfirmed:boolean;longRaw:number;shortRaw:number;longPositive:number;shortPositive:number;longDeductions:number;shortDeductions:number;longImpact:number;shortImpact:number;postBreakStatus:string;postBreakDetail:string;postBreakLevel:number|null;postBreakType:BreakType|null;postBreakRemaining:number;longReasons:string[];shortReasons:string[];reason:string;entry:number;sl:number;tp1:number;tp2:number;riskDistance:number;atr:number;rangeWidth:number;rangeSqueeze:boolean;rangeExpansion:boolean;emaCompression:boolean;emaGapPct:number;emaDistanceAtr:number;emaExtended:boolean;riskWarning:string;pattern:string;patternAr:string;patternType:string;patternScore:number;patternKind:"bull"|"bear"|"neutral";patternVolumeConfirmed:boolean;confirmation:number;confirmationStatus:string;confirmationDetail:string;volumeText:string;sweepText:string;fundingText:string;oiText:string;rsi:number;ema20:number;ema50:number;support:number|null;resistance:number|null;supportDistance:number|null;resistanceDistance:number|null;priceLocation:string;levelWarning:string;levelDetail:string;overallTrend:string;trend1h:string;counterTrend:boolean;chop:boolean;chopReason:string;lowLiquidity:boolean;postBreakEventType:string;postBreakConfirmation:string;postBreakElapsed:number;postBreakWindow:number;postBreakDistance:number|null;postBreakDistancePct:number|null;postBreakDistanceAtr:number|null;postBreakBand:number;postBreakBandLow:number|null;postBreakBandHigh:number|null;postBreakInvalidation:number|null;postBreakVolumeRatio:number;postBreakBreakoutVolumeRatio:number|null;postBreakTestVolumeRatio:number|null;postBreakVolumeState:string;postBreakWick:string;postBreakSweep:string;postBreakQuality:number;postBreakQualityFactors:string[];postBreakLifecycle:string;postBreakMachineText:string};
export const clamp=(v:number,min=0,max=100)=>Number.isFinite(v)?Math.max(min,Math.min(max,v)):min;
export function isDirectionalTrendAligned(trend:Trend4H,lastClosedPrice:number,direction:"LONG"|"SHORT"){
 if(!Number.isFinite(lastClosedPrice)||!Number.isFinite(trend.ema20)||!Number.isFinite(trend.ema50))return false;
 return direction==="LONG"?trend.direction==="صاعد"&&trend.ema20>trend.ema50&&lastClosedPrice>trend.ema20:trend.direction==="هابط"&&trend.ema20<trend.ema50&&lastClosedPrice<trend.ema20;
}
export function analyze(s:Data,frame:Frame,tracker:BreakTracker,trainedWeights:TrainedWeights|null,trainedWeightsStatus:string,mode:TradingMode,asOfTime=Date.now(),closedCandleOnly=false,ignoreRangeSqueezeBlocker=false):Plan{
 const modeConfig=MODES[mode];
 const c=s.candles,last=c[c.length-1],closes=c.map(x=>x.close),a=atr(c),e20=ema(closes,20),e50=ema(closes,50),rv=rsi(closes);
 const safePrice=Number.isFinite(s.price)&&s.price>0?s.price:last.close,entry=safePrice;
 const latestClosedPrice=(rows:C[])=>rows.filter(x=>x.closeTime<asOfTime).slice(-1)[0]?.close??Number.NaN;
 const h1Up=isDirectionalTrendAligned(s.trend1h,latestClosedPrice(s.marketCandles["1h"]),"LONG"),h1Down=isDirectionalTrendAligned(s.trend1h,latestClosedPrice(s.marketCandles["1h"]),"SHORT");
 const h4Up=isDirectionalTrendAligned(s.trend4h,latestClosedPrice(s.marketCandles["4h"]),"LONG"),h4Down=isDirectionalTrendAligned(s.trend4h,latestClosedPrice(s.marketCandles["4h"]),"SHORT");
 const localTrendUp=last.close>e20&&e20>e50,localTrendDown=last.close<e20&&e20<e50;
 // The exported model file contains unsigned feature importances, not signed predictions.
 // Keep them informational only until real directional model outputs are integrated.
 const trainedWeightBias=0,trainedWeightAdjustment=0;
 const trainedWeightTopFeatures=trainedWeights?Object.entries(trainedWeights.weights).sort((x,y)=>y[1]-x[1]).slice(0,5).map(([name,value])=>name+" "+(value*100).toFixed(1)+"%"):[];
 const volAvg=avg(c.slice(-21,-1).map(x=>x.volume).filter(Number.isFinite)),volRatio=volAvg>0&&Number.isFinite(last.volume)?last.volume/volAvg:0;
 // All dashboard surfaces use the same multi-timeframe support/resistance engine.
 const marketLevels=calculateLevels(s.marketCandles["5m"],s.marketCandles["15m"],s.marketCandles["1h"],s.marketCandles["4h"],entry,asOfTime);
 const support=marketLevels.support[0]?.price??null;
 const resistance=marketLevels.resistance[0]?.price??null;
 // Keep nearest levels for reaction/context scoring, but use only medium/strong
 // structural levels to constrain stop and target geometry.
 const tradeGeometryLevels=selectStructuralTradeLevels(marketLevels.all,entry);
 const previousClosed=c.length>1?c[c.length-2]:last;
 const closedBreakCandidate=findCrossedLevel(marketLevels.all,previousClosed.close,last.close);
 const liveBreakCandidate=findCrossedLevel(marketLevels.all,last.close,entry);
 const brokenSupport=marketLevels.all.filter(level=>level.side==="support"&&level.price>entry).sort((x,y)=>x.price-y.price)[0]??null;
 const brokenResistance=marketLevels.all.filter(level=>level.side==="resistance"&&level.price<entry).sort((x,y)=>y.price-x.price)[0]??null;
 const levelWindow=c.slice(-80);
 const rangeLow=levelWindow.length?Math.min(...levelWindow.map(x=>x.low)):null;
 const rangeHigh=levelWindow.length?Math.max(...levelWindow.map(x=>x.high)):null;
 const rangeSpan=rangeLow!==null&&rangeHigh!==null?rangeHigh-rangeLow:0;
 const rangePosition=rangeSpan>0?(entry-rangeLow!)/rangeSpan:null;
 const rangeLong=mode!=="conservative"&&rangePosition!==null&&rangePosition>=0&&rangePosition<.15;
 const rangeShort=mode!=="conservative"&&rangePosition!==null&&rangePosition>.85&&rangePosition<=1;
 const rangeTrading=rangeLong||rangeShort;
 const supportDistance=support===null?null:Math.abs(entry-support)/entry*100,resistanceDistance=resistance===null?null:Math.abs(resistance-entry)/entry*100;
 const nearThreshold=Math.max(.15,(a/entry*100)*.5);
 const nearSupport=support!==null&&entry>=support&&last.close>=support&&supportDistance!==null&&supportDistance<=nearThreshold;
 const nearResistance=resistance!==null&&entry<=resistance&&last.close<=resistance&&resistanceDistance!==null&&resistanceDistance<=nearThreshold;
 // A reaction must actually trade into a narrow level band; half an ATR is too wide
 // and was incorrectly turning ordinary proximity into a confirmed bounce/rejection.
 const levelTouchBuffer=Math.max(a*.12,entry*.00025);
 const levelCloseBuffer=Math.max(a*.05,entry*.0001);
 // A reaction candle is only actionable while live price remains close to its level.
 // This prevents a completed bounce/rejection from becoming a late chase several candles later.
 const reactionMaxDistance=Math.max(a*.35,entry*.0008);
 const supportReactionNear=support!==null&&isPriceNearLevel(entry,support,reactionMaxDistance);
 const resistanceReactionNear=resistance!==null&&isPriceNearLevel(entry,resistance,reactionMaxDistance);
 const supportBounce=support!==null&&supportReactionNear&&entry>=support&&last.low<=support+levelTouchBuffer&&last.low>=support-levelTouchBuffer&&last.close>support+levelCloseBuffer&&last.close>last.open;
 const resistanceRejection=resistance!==null&&resistanceReactionNear&&entry<=resistance&&last.high>=resistance-levelTouchBuffer&&last.high<=resistance+levelTouchBuffer&&last.close<resistance-levelCloseBuffer&&last.close<last.open;
 const priceBelowSupport=brokenSupport!==null,priceAboveResistance=brokenResistance!==null;
 const supportSweep=support!==null&&supportReactionNear&&entry>=support&&last.low<support-levelTouchBuffer&&last.close>support+levelCloseBuffer&&last.close>last.open;
 const resistanceSweep=resistance!==null&&resistanceReactionNear&&entry<=resistance&&last.high>resistance+levelTouchBuffer&&last.close<resistance-levelCloseBuffer&&last.close<last.open;
 const levelEvidence=resolveLevelEvidence({priceBelowSupport,priceAboveResistance,nearSupport,nearResistance,supportBounce,resistanceRejection,supportSweep,resistanceSweep});
 const supportSweepEvidence=levelEvidence.supportSweep,resistanceSweepEvidence=levelEvidence.resistanceSweep;
 const supportEvidence=levelEvidence.support,resistanceEvidence=levelEvidence.resistance;
 const priorWindow=c.slice(-21,-1),oldLow=priorWindow.length?Math.min(...priorWindow.map(x=>x.low)):last.low,oldHigh=priorWindow.length?Math.max(...priorWindow.map(x=>x.high)):last.high;
 const sweepLow=last.low<oldLow&&last.close>oldLow,sweepHigh=last.high>oldHigh&&last.close<oldHigh;
 const pat=pattern(c,{support,resistance,nearSupport:nearSupport&&!priceBelowSupport,nearResistance:nearResistance&&!priceAboveResistance,sweepLow:sweepLow||supportSweepEvidence,sweepHigh:sweepHigh||resistanceSweepEvidence,atr:a});
 const atrBuffer=Math.max(a*.2,entry*.0001),breakTriggerMaxDistance=Math.max(a*.75,entry*.0015),breakdownConfirmed=closedBreakCandidate?.type==="BROKEN_SUPPORT"&&last.close<closedBreakCandidate.level-atrBuffer&&last.close<last.open&&volRatio>=1.05&&isFreshBreakEntry(entry,closedBreakCandidate.level,"SHORT",breakTriggerMaxDistance),breakoutConfirmed=closedBreakCandidate?.type==="BROKEN_RESISTANCE"&&last.close>closedBreakCandidate.level+atrBuffer&&last.close>last.open&&volRatio>=1.05&&isFreshBreakEntry(entry,closedBreakCandidate.level,"LONG",breakTriggerMaxDistance);
 const supportScoreEvidence=supportEvidence&&!(pat.status==="weak"&&pat.kind==="bull");
 const resistanceScoreEvidence=resistanceEvidence&&!(pat.status==="weak"&&pat.kind==="bear");
 const supportOverrun=brokenSupport?brokenSupport.price-entry:0;
 const resistanceOverrun=brokenResistance?entry-brokenResistance.price:0;
 const supportOverrunPct=brokenSupport?supportOverrun/brokenSupport.price*100:0;
 const resistanceOverrunPct=brokenResistance?resistanceOverrun/brokenResistance.price*100:0;
 const supportBreakConfirmed=breakdownConfirmed,resistanceBreakConfirmed=breakoutConfirmed;
 // Stateful post-break tracking: closed candles confirm the break; live price only marks an intrabar breach/retest.
 if(tracker.frame!==frame)Object.assign(tracker,{frame,level:null,type:null,status:null,remaining:0,lastCandleTime:0,detail:"",impactLong:0,impactShort:0,breakVolumeRatio:undefined,testVolumeRatio:undefined});
 const liveCandle=s.chartCandles.length?s.chartCandles[s.chartCandles.length-1]:last;
 const buffer=Math.max(a*.15,entry*.0001);
 const volumeOk=Number.isFinite(volRatio)&&volRatio>=1.05;
 const closedBelow=(lvl:number)=>last.close<lvl;
 const closedAbove=(lvl:number)=>last.close>lvl;
 const confirmationText=(type:BreakType,lvl:number)=>{
  const outside=type==="BROKEN_SUPPORT"?last.close<lvl-buffer:last.close>lvl+buffer;
  return "إغلاق شمعة مكتملة "+(type==="BROKEN_SUPPORT"?"أسفل الدعم":"أعلى المقاومة")+" · "+(outside?"هامش الأمان ATR تحقق":"الإغلاق خارج المستوى لكن هامش ATR لم يتحقق")+" · "+(volumeOk?"الفوليوم داعم ≥ 1.05× المتوسط":"الفوليوم ضعيف (< 1.05× المتوسط)")+".";
 };
 if(tracker.lastCandleTime!==last.time){
  tracker.lastCandleTime=last.time;
  if(tracker.type&&tracker.level!==null&&tracker.status!=="reclaimed"&&tracker.status!=="expired"){
   tracker.remaining=Math.max(0,tracker.remaining-1);
   const lvl=tracker.level,type=tracker.type;
   const closeBeyond=type==="BROKEN_SUPPORT"?closedBelow(lvl):closedAbove(lvl);
   const reclaimed=type==="BROKEN_SUPPORT"?closedAbove(lvl):closedBelow(lvl);
   const candleTouched=last.low<=lvl+buffer&&last.high>=lvl-buffer;
   if(candleTouched)tracker.testVolumeRatio=volRatio;
   if(tracker.status==="instant"){
    if(closeBeyond){
     tracker.status="confirmed";tracker.remaining=Math.max(1,tracker.remaining);
     tracker.detail=(type==="BROKEN_SUPPORT"?"كسر مؤكد بإغلاق شمعة — ":"اختراق مؤكد بإغلاق شمعة — ")+confirmationText(type,lvl);
    }else if(reclaimed){tracker.status="reclaimed";tracker.detail="استعادة المستوى بإغلاق شمعة؛ فشل الكسر اللحظي.";}
    else tracker.detail="كسر لحظي فقط؛ آخر شمعة مغلقة لم تغلق خارج المستوى المرجعي.";
   }else if(tracker.status==="retest-bounce"||tracker.status==="retest-rejection"){
    if(tracker.remaining<=0){tracker.status="expired";tracker.detail="انتهت نافذة متابعة المستوى بعد 12 شمعة مغلقة.";}
   }else if(type==="BROKEN_RESISTANCE"&&last.low<=lvl+buffer&&last.close>lvl&&last.close>last.open){
    tracker.status="retest-bounce";
    tracker.detail="اختبار وارتداد من المقاومة المخترقة: أدنى الشمعة "+fmt(last.low)+" لامس نطاق المستوى "+fmt(lvl)+" (حد القرب "+fmt(buffer)+" USDT)، ثم أغلقت صاعدة أعلى المستوى عند "+fmt(last.close)+". الفوليوم "+fmt(volRatio,2)+"× المتوسط.";
   }else if(type==="BROKEN_SUPPORT"&&last.high>=lvl-buffer&&last.close<lvl&&last.close<last.open){
    tracker.status="retest-rejection";
    tracker.detail="اختبار ورفض من الدعم المكسور: أعلى الشمعة "+fmt(last.high)+" لامس نطاق المستوى "+fmt(lvl)+" (حد القرب "+fmt(buffer)+" USDT)، ثم أغلقت هابطة أدنى المستوى عند "+fmt(last.close)+". الفوليوم "+fmt(volRatio,2)+"× المتوسط.";
   }else if(reclaimed){
    tracker.status="reclaimed";tracker.detail="استعادة المستوى بإغلاق شمعة؛ فشل الكسر / الاختراق.";
   }else if(candleTouched&&tracker.status!=="retest-confirmed"){
    const retestDirection=type==="BROKEN_SUPPORT"?last.close<lvl-buffer&&last.close<last.open:last.close>lvl+buffer&&last.close>last.open;
    if(retestDirection&&volumeOk){
     tracker.status="retest-confirmed";
     tracker.detail=type==="BROKEN_SUPPORT"?"إعادة اختبار مؤكدة في اتجاه الكسر: رُفض الدعم المكسور كمقاومة، والإغلاق والفوليوم يؤيدان الهبوط.":"إعادة اختبار مؤكدة في اتجاه الاختراق: تماسكت المقاومة المخترقة كدعم، والإغلاق والفوليوم يؤيدان الصعود.";
    }else{
     tracker.status="confirmed";
     tracker.detail="لامست الشمعة المغلقة المستوى المكسور، لكن نتيجة الاختبار لم تتأكد بعد — "+(retestDirection?"اتجاه الإغلاق مناسب لكن الفوليوم غير كافٍ.":"لم يظهر إغلاق رفض/تماسك مكتمل.");
    }
   }else if(tracker.remaining<=0){tracker.status="expired";tracker.detail="انتهت نافذة متابعة المستوى بعد 12 شمعة مغلقة.";}
   else if(tracker.status!=="retest-confirmed")tracker.detail="متابعة المستوى المرجعي المكسور · متبقٍ "+tracker.remaining+" شمعة مغلقة.";
  }
  if(!tracker.type||tracker.status==="reclaimed"||tracker.status==="expired"){
   const brokeSupport=closedBreakCandidate?.type==="BROKEN_SUPPORT";
   const brokeResistance=closedBreakCandidate?.type==="BROKEN_RESISTANCE";
   if(brokeSupport||brokeResistance){
    const newType:BreakType=closedBreakCandidate!.type;
    const newLevel=closedBreakCandidate!.level;
    if(newLevel!==null){
     tracker.level=newLevel;tracker.type=newType;tracker.status="confirmed";tracker.remaining=12;
     tracker.breakVolumeRatio=volRatio;tracker.testVolumeRatio=undefined;tracker.detail=(brokeSupport?"كسر مؤكد بإغلاق شمعة — ":"اختراق مؤكد بإغلاق شمعة — ")+confirmationText(newType,newLevel);
    }
   }
  }
 }
 // Keep the exact reference fixed while the radar is active; live price cannot silently replace it.
 if(!closedCandleOnly&&(!tracker.type||tracker.status==="reclaimed"||tracker.status==="expired")&&liveBreakCandidate?.type==="BROKEN_SUPPORT"){
  tracker.level=liveBreakCandidate.level;tracker.type="BROKEN_SUPPORT";tracker.status="instant";tracker.remaining=12;tracker.detail="كسر لحظي للدعم المرجعي "+fmt(liveBreakCandidate.level)+"؛ السعر الحالي أسفل المستوى لكن آخر شمعة مغلقة لم تؤكد الكسر.";
 }else if(!closedCandleOnly&&(!tracker.type||tracker.status==="reclaimed"||tracker.status==="expired")&&liveBreakCandidate?.type==="BROKEN_RESISTANCE"){
  tracker.level=liveBreakCandidate.level;tracker.type="BROKEN_RESISTANCE";tracker.status="instant";tracker.remaining=12;tracker.detail="اختراق لحظي للمقاومة المرجعية "+fmt(liveBreakCandidate.level)+"؛ السعر الحالي أعلى المستوى لكن آخر شمعة مغلقة لم تؤكد الاختراق.";
 }
 const activeBreak=!!tracker.type&&tracker.level!==null&&tracker.status!=="reclaimed"&&tracker.status!=="expired";
 if(!closedCandleOnly&&activeBreak&&tracker.status!=="instant"&&tracker.status!=="retest-confirmed"){
  const lvl=tracker.level as number;
  const liveTouch=liveCandle.low<=lvl+buffer&&liveCandle.high>=lvl-buffer;
  const currentDistance=Math.abs(entry-lvl);
  const currentNear=Number.isFinite(currentDistance)&&currentDistance<=buffer;
  const approachingFromBreakSide=tracker.type==="BROKEN_SUPPORT"?entry<lvl:entry>lvl;
  if(liveTouch&&currentNear&&approachingFromBreakSide&&tracker.status==="confirmed"){
   tracker.status="retest";tracker.detail=tracker.type==="BROKEN_RESISTANCE"?"اختبار لحظي للمقاومة المخترقة: أدنى الشمعة "+fmt(liveCandle.low)+" وصل إلى نطاق المستوى "+fmt(lvl)+"، والسعر الحالي "+fmt(entry)+" عاد أعلى المستوى ضمن حد القرب "+fmt(buffer)+" USDT؛ ننتظر الإغلاق لتأكيد الارتداد.":"اختبار لحظي للدعم المكسور: أعلى الشمعة "+fmt(liveCandle.high)+" وصل إلى نطاق المستوى "+fmt(lvl)+"، والسعر الحالي "+fmt(entry)+" عاد أسفل المستوى ضمن حد القرب "+fmt(buffer)+" USDT؛ ننتظر الإغلاق لتأكيد الرفض.";
  }else if(tracker.status==="retest"&&(!liveTouch||!currentNear||!approachingFromBreakSide)){
   tracker.status="confirmed";
   tracker.detail="اختراق مؤكد قيد المتابعة — السعر ابتعد عن المستوى المرجعي بمقدار "+fmt(currentDistance)+" USDT، وبانتظار عودة فعلية إلى نطاق القرب ("+fmt(buffer)+" USDT) لاختباره.";
  }else if(tracker.status==="confirmed"){
   tracker.detail="متابعة بعد "+(tracker.type==="BROKEN_SUPPORT"?"كسر الدعم":"اختراق المقاومة")+" — السعر يبعد "+fmt(currentDistance)+" USDT عن المستوى المرجعي؛ بانتظار عودة فعلية إلى نطاق القرب ("+fmt(buffer)+" USDT) لاختباره.";
  }
 }
 const instantBreak=activeBreak&&tracker.status==="instant";
 const breakStatus:BreakStatus|null=activeBreak?tracker.status:null;
 const breakLevel=activeBreak?tracker.level:null;
 const breakDetail=tracker.detail||"لا يوجد كسر أو اختراق مرجعي قيد المتابعة.";
 const retestNear=activeBreak&&tracker.level!==null&&isPriceNearLevel(entry,tracker.level,buffer);
 const retestLong=activeBreak&&retestNear&&tracker.type==="BROKEN_RESISTANCE"&&entry>tracker.level!&&(tracker.status==="retest-confirmed"||tracker.status==="retest-bounce");
 const retestShort=activeBreak&&retestNear&&tracker.type==="BROKEN_SUPPORT"&&entry<tracker.level!&&(tracker.status==="retest-confirmed"||tracker.status==="retest-rejection");
 const retestLongPending=activeBreak&&tracker.type==="BROKEN_RESISTANCE"&&tracker.status==="retest";
 const retestShortPending=activeBreak&&tracker.type==="BROKEN_SUPPORT"&&tracker.status==="retest";
 const breakImpactLong=retestLong?20:retestLongPending?4:0,breakImpactShort=retestShort?20:retestShortPending?4:0;
 tracker.impactLong=breakImpactLong;tracker.impactShort=breakImpactShort;

 const postBreakActive=!!tracker.type&&tracker.level!==null;
 const postBreakDistance=postBreakActive?Math.abs(entry-tracker.level!):null;
 const postBreakDistancePct=postBreakActive&&tracker.level!>0?postBreakDistance!/tracker.level!*100:null;
 const postBreakDistanceAtr=postBreakActive&&a>0?postBreakDistance!/a:null;
 const proximityBand=Math.max(a*.5,entry*.0015);
 const postBreakBandLow=postBreakActive?tracker.level!-proximityBand:null,postBreakBandHigh=postBreakActive?tracker.level!+proximityBand:null;
 const postBreakInvalidation=postBreakActive?(tracker.type==="BROKEN_RESISTANCE"?tracker.level!-buffer:tracker.level!+buffer):null;
 const liveTouchesReference=!closedCandleOnly&&postBreakActive&&liveCandle.low<=tracker.level!+proximityBand&&liveCandle.high>=tracker.level!-proximityBand;
 const closedTouchesReference=postBreakActive&&last.low<=tracker.level!+proximityBand&&last.high>=tracker.level!-proximityBand;
 const postBreakElapsed=postBreakActive?Math.max(0,12-tracker.remaining):0,postBreakWindow=12;
 const postBreakVolumeRatio=postBreakActive?volRatio:0;
 const postBreakBreakoutVolumeRatio=postBreakActive&&Number.isFinite(tracker.breakVolumeRatio)?tracker.breakVolumeRatio!:null;
 const postBreakTestVolumeRatio=postBreakActive&&Number.isFinite(tracker.testVolumeRatio)?tracker.testVolumeRatio!:null;
 const wickRatio=(z:C,side:"upper"|"lower")=>{const range=Math.max(z.high-z.low,1e-12),wick=side==="upper"?z.high-Math.max(z.open,z.close):Math.min(z.open,z.close)-z.low;return wick/range;};
 const rejectionWick=postBreakActive?(tracker.type==="BROKEN_RESISTANCE"?wickRatio(liveCandle,"upper"):wickRatio(liveCandle,"lower")):0;
 const postBreakWick=postBreakActive?(rejectionWick>=.45?"ذيل رفض كبير ≥45% من نطاق الشمعة الحية":closedTouchesReference&&(tracker.type==="BROKEN_RESISTANCE"?wickRatio(last,"upper"):wickRatio(last,"lower"))>=.45?"ذيل رفض كبير ≥45% من نطاق آخر شمعة مغلقة":"لا يوجد ذيل رفض كبير مرصود"):"غير متاح";
 const postBreakSweep=postBreakActive?(tracker.type==="BROKEN_RESISTANCE"?(sweepHigh||resistanceSweep?"سحب سيولة أعلى المنطقة مرصود":"لا يوجد Sweep مؤكد"):(sweepLow||supportSweep?"سحب سيولة أسفل المنطقة مرصود":"لا يوجد Sweep مؤكد")):"غير متاح";
 const postBreakVolumeState=postBreakActive?(volRatio>=1.5?"قوي ≥1.50×":volRatio>=1.05?"داعم ≥1.05×":volRatio>0?"ضعيف <1.05×":"غير متاح"):"غير متاح";
 const postBreakConfirmation=postBreakActive?(tracker.status==="instant"?"لحظي غير مؤكد":tracker.status==="confirmed"||tracker.status==="retest"||tracker.status==="retest-confirmed"||tracker.status==="retest-bounce"||tracker.status==="retest-rejection"?"مؤكد بإغلاق شمعة":"إغلاق عكسي / منتهٍ"):"لا يوجد حدث نشط";
 const postBreakTrend4=postBreakActive&&(tracker.type==="BROKEN_RESISTANCE"?h4Up:h4Down);
 const postBreakTrend1=postBreakActive&&(tracker.type==="BROKEN_RESISTANCE"?h1Up:h1Down);
 const lastThree=c.slice(-3),candleAlignment=postBreakActive?lastThree.filter(z=>tracker.type==="BROKEN_RESISTANCE"?z.close>z.open:z.close<z.open).length:0;
 const closeBeyondReference=postBreakActive&&(tracker.type==="BROKEN_RESISTANCE"?last.close>tracker.level!+buffer:last.close<tracker.level!-buffer);
 const reverseClose=postBreakActive&&(tracker.type==="BROKEN_RESISTANCE"?last.close<tracker.level!-buffer:last.close>tracker.level!+buffer);
 const postBreakQualityFactors:string[]=[];let postBreakQuality=0;
 if(postBreakActive){
  const closePts=closeBeyondReference?25:tracker.status==="instant"?0:15;postBreakQuality+=closePts;postBreakQualityFactors.push("تأكيد الإغلاق: "+closePts+"/25");
  const volPts=volRatio>=1.5?25:volRatio>=1.2?20:volRatio>=1.05?15:volRatio>=.8?8:0;postBreakQuality+=volPts;postBreakQualityFactors.push("الفوليوم النسبي "+fmt(volRatio,2)+"×: "+volPts+"/25");
  const trendPts=(postBreakTrend4?12:0)+(postBreakTrend1?8:0);postBreakQuality+=trendPts;postBreakQualityFactors.push("توافق 4H/1H: "+trendPts+"/20");
  const candlePts=Math.min(30,Math.round(candleAlignment/3*20)+(candleAlignment>=2?10:0));postBreakQuality+=candlePts;postBreakQualityFactors.push("اتساق آخر 3 شمعات مغلقة ("+candleAlignment+"/3): "+candlePts+"/30");
  if(reverseClose){postBreakQuality=Math.min(postBreakQuality,25);postBreakQualityFactors.push("إغلاق عكسي: سقف الجودة 25/100");}
  if(tracker.status==="instant")postBreakQuality=Math.min(postBreakQuality,45);
 }
 postBreakQuality=clamp(Math.round(postBreakQuality));
 const postBreakLifecycle=!postBreakActive?"لا يوجد حدث نشط":reverseClose||tracker.status==="reclaimed"?"فشل الكسر / إغلاق عكسي يُبطل أو يُضعف السيناريو":tracker.status==="expired"?"ابتعاد وتمدد بعيد عن المستوى — انتهت نافذة المتابعة":tracker.status==="retest-confirmed"||tracker.status==="retest-bounce"||tracker.status==="retest-rejection"?"إعادة اختبار مؤكدة بإغلاق شمعة وثبات":liveTouchesReference&&postBreakDistance!==null&&postBreakDistance<=proximityBand?"اختبار لحظي داخل الشمعة الحالية — بانتظار الإغلاق":postBreakDistance!==null&&postBreakDistance<=proximityBand?"ضمن نطاق القرب بانتظار الاختبار":"ابتعاد وتمدد بعيد عن المستوى";
 const postBreakEventType=!postBreakActive?"لا يوجد":tracker.type==="BROKEN_RESISTANCE"?"اختراق مقاومة":"كسر دعم";
 const postBreakMachineText=["POST_BREAK_SCHEMA=1","ACTIVE="+(postBreakActive&&tracker.status!=="reclaimed"&&tracker.status!=="expired"?"true":"false"),"REFERENCE_LEVEL="+(postBreakActive?fmt(tracker.level!,8):"null"),"EVENT_TYPE="+postBreakEventType,"TIMEFRAME="+frame,"CONFIRMATION="+postBreakConfirmation,"LIFECYCLE="+postBreakLifecycle,"ELAPSED_CANDLES="+postBreakElapsed,"REMAINING_CANDLES="+(postBreakActive?tracker.remaining:0),"WINDOW_CANDLES="+postBreakWindow,"DISTANCE_USDT="+(postBreakDistance===null?"null":fmt(postBreakDistance,8)),"DISTANCE_PERCENT="+(postBreakDistancePct===null?"null":fmt(postBreakDistancePct,6)),"DISTANCE_ATR14="+(postBreakDistanceAtr===null?"null":fmt(postBreakDistanceAtr,4)),"PROXIMITY_BAND_LOW="+(postBreakBandLow===null?"null":fmt(postBreakBandLow,8)),"PROXIMITY_BAND_HIGH="+(postBreakBandHigh===null?"null":fmt(postBreakBandHigh,8)),"INVALIDATION="+(postBreakInvalidation===null?"null":fmt(postBreakInvalidation,8)),"BREAKOUT_VOLUME_RATIO_20="+(postBreakBreakoutVolumeRatio===null?"null":fmt(postBreakBreakoutVolumeRatio,4)),"TEST_VOLUME_RATIO_20="+(postBreakTestVolumeRatio===null?"null":fmt(postBreakTestVolumeRatio,4)),"LATEST_CLOSED_VOLUME_RATIO_20="+fmt(postBreakVolumeRatio,4),"VOLUME_STATE="+postBreakVolumeState,"REJECTION_WICK="+postBreakWick,"LIQUIDITY_SWEEP="+postBreakSweep,"QUALITY_SCORE="+postBreakQuality,"QUALITY_FACTORS="+postBreakQualityFactors.join(" | "),"TREND_4H="+(h4Up?"صاعد":h4Down?"هابط":"محايد"),"TREND_1H="+(h1Up?"صاعد":h1Down?"هابط":"محايد")].join("\n");
 const levelDetail=(priceBelowSupport?"تجاوز الدعم: "+fmt(supportOverrun)+" USDT / "+fmt(supportOverrunPct,3)+"%":priceAboveResistance?"تجاوز المقاومة: "+fmt(resistanceOverrun)+" USDT / "+fmt(resistanceOverrunPct,3)+"%":"لا يوجد تجاوز حالي لمستوى الدعم أو المقاومة.")+" · حالة الرادار: "+(tracker.status==="instant"?"كسر لحظي":tracker.status==="confirmed"?"كسر/اختراق مؤكد":tracker.status==="retest"?"إعادة اختبار":tracker.status==="retest-confirmed"?"إعادة اختبار مؤكدة":tracker.status==="retest-bounce"?"اختبار وارتداد":tracker.status==="retest-rejection"?"اختبار ورفض":tracker.status==="reclaimed"?"استعادة المستوى / فشل الكسر":tracker.status==="expired"?"انتهت المتابعة":"لا يوجد")+(tracker.level!==null?" · المرجع "+fmt(tracker.level):"")+" · "+(tracker.detail||"");
 const fundBull=s.funding<-.00005,fundBear=s.funding>.00005;
 const emaGapPct=e50>0?Math.abs(e20-e50)/entry*100:Infinity;
 // Compression must use the same medium/strong structural pivots as trade geometry.
 // Weak watch-only pivots remain useful for reaction context, but must not create a
 // false narrow-range blocker merely because two minor pivots sit close to price.
 const structuralSupport=tradeGeometryLevels.support;
 const structuralResistance=tradeGeometryLevels.resistance;
 const hasRangeLevels=structuralSupport!==null&&structuralResistance!==null&&structuralResistance>structuralSupport;
 const rangeWidth=hasRangeLevels?structuralResistance!-structuralSupport!:0;
 const rangeSqueeze=hasRangeLevels&&Number.isFinite(a)&&a>0&&rangeWidth<a*1.15;
 const priorCandleRanges=c.slice(-21,-1).map(x=>Math.max(0,x.high-x.low)).filter(Number.isFinite);
 const avgCandleRange=avg(priorCandleRanges),currentCandleRange=Math.max(0,last.high-last.low);
 const rangeExpansion=hasRangeLevels&&!rangeSqueeze&&a>0&&rangeWidth>=a*1.15&&avgCandleRange>0&&currentCandleRange>=avgCandleRange*1.1&&volRatio>=1.1;
 const emaDistanceAtr=Math.abs(entry-e20)/Math.max(a,1);
 const emaExtended=Number.isFinite(emaDistanceAtr)&&emaDistanceAtr>=1.8;
 const tightRange=rangeSqueeze&&!ignoreRangeSqueezeBlocker;
 const emaCompression=emaGapPct<=.08;
 const chop=tightRange||emaCompression,chopReason=tightRange?"انضغاط النطاق: عرضه أقل من 1.15× ATR14":emaCompression?"EMA20 وEMA50 متلاصقتان (≤ 0.08%)":"لا يوجد تذبذب ضيق مؤكد";
 const dead=!Number.isFinite(a)||a/entry*100<.08,lowLiquidity=volRatio<.7&&!sweepLow&&!sweepHigh;
 const score=(direction:"LONG"|"SHORT")=>{
  let positive=0,trendPenalty=0,marketPenalty=0,momentumPenalty=0,flowPenalty=0;
  const parts:string[]=[];
  const add=(value:number,label:string)=>{positive+=value;parts.push(label+" +"+value);};
  const h4=direction==="LONG"?h4Up:h4Down,h1=direction==="LONG"?h1Up:h1Down;
  const h4Against=direction==="LONG"?h4Down:h4Up,h1Against=direction==="LONG"?h1Down:h1Up;
  if(h4)add(20,"4H موافق");else if(h4Against){trendPenalty+=12;parts.push("4H معاكس −12");}else parts.push("4H محايد +0");
  if(h1)add(15,"1H موافق");else if(h1Against){trendPenalty+=10;parts.push("1H معاكس −10");}else parts.push("1H محايد +0");
  const localAligned=direction==="LONG"?localTrendUp:localTrendDown,localAgainst=direction==="LONG"?localTrendDown:localTrendUp;
  if(localAligned)add(8,"اتجاه الفريم الحالي مؤكد بالسعر وEMA20/50");
  else if(localAgainst){trendPenalty+=6;parts.push("السعر في الجانب المعاكس لاتجاه EMA20/50 للفريم الحالي −6");}
  else parts.push("اتجاه الفريم الحالي غير مكتمل +0");
  // Opposing higher-timeframe and local signals are correlated: cap their combined deduction.
  trendPenalty=Math.min(15,trendPenalty);
  const bounce=direction==="LONG"?supportScoreEvidence:resistanceScoreEvidence,breakout=direction==="LONG"?breakoutConfirmed:breakdownConfirmed,sweep=direction==="LONG"?supportSweepEvidence:resistanceSweepEvidence;
  const candleDirection=direction==="LONG"?last.close>last.open:last.close<last.open;
  if(breakout)add(25,"كسر/اختراق حقيقي مع هامش ATR");
  else if(sweep)add(17,"Liquidity Sweep واضح");
  else if(bounce)add(16,direction==="LONG"?"ارتداد/تماسك دعم":"رفض/تماسك مقاومة");
  else {marketPenalty+=5;parts.push("لا تأكيد من مستوى فني −5");}
  if(rangeSqueeze){marketPenalty+=12;parts.push("انضغاط النطاق −12");}
  else if(rangeExpansion&&candleDirection)add(8,"توسع نطاق مع فوليوم ≥1.1×");
  if(emaExtended&&((entry>e20&&direction==="LONG")||(entry<e20&&direction==="SHORT"))){marketPenalty+=12;parts.push("تمدد عن EMA20 في اتجاه الصفقة −12");}
  // Avoid stacking several descriptions of the same adverse market structure.
  marketPenalty=Math.min(15,marketPenalty);
  const rsiGood=direction==="LONG"?rv>=52&&rv<=70:rv<=48&&rv>=30,rsiBad=direction==="LONG"?rv>78||rv<38:rv<22||rv>62;
  if(rsiGood)add(10,"RSI بزخم ملائم");else if(rsiBad){momentumPenalty+=8;parts.push("RSI متطرف/معاكس −8");}else parts.push("RSI دون تعزيز +0");
  if(volRatio>=1.15&&candleDirection)add(10,"حجم واتجاه شمعة مؤيدان");
  else if(volRatio<.7){flowPenalty+=10;parts.push("فوليوم ضعيف −10");}
  else if(volRatio>=1.15){momentumPenalty+=4;parts.push("حجم مرتفع دون اتجاه مؤيد −4");}
  // Open Interest change alone measures position participation, not which side is in control.
  parts.push("تغير Open Interest غير اتجاهي بمفرده: 0 نقطة");
  const fundingAligned=direction==="LONG"?fundBull:fundBear,fundingOpposite=direction==="LONG"?fundBear:fundBull;
  if(fundingAligned)add(5,"Funding داعم");else if(fundingOpposite){flowPenalty+=4;parts.push("Funding مزدحم/معاكس −4");}else parts.push("Funding محايد +0");
  // Derivatives and weak-volume deductions share one capped flow bucket.
  flowPenalty=Math.min(10,flowPenalty);
  const patternAligned=(direction==="LONG"&&pat.kind==="bull")||(direction==="SHORT"&&pat.kind==="bear");
  if(patternAligned&&pat.status==="confirmed"&&pat.score>0)add(Math.round(pat.score),"نموذج "+pat.name+" · مؤكد · "+(pat.volumeConfirmed?"فوليوم مؤيد":"فوليوم غير كافٍ"));
  else if(patternAligned&&(pat.status==="weak"||pat.status==="pending"))parts.push("نموذج "+pat.name+" · "+(pat.status==="weak"?"ضعيف السياق":"غير مؤكد")+": 0 نقطة");
  else if(pat.type==="حيرة")parts.push("شمعة حيرة: انتظار تأكيد دون نقاط اتجاهية");
  const postBreakImpact=direction==="LONG"?breakImpactLong:breakImpactShort;
  if(postBreakImpact)add(postBreakImpact,"رادار ما بعد الكسر · أثر الحدث");
  momentumPenalty=Math.min(10,momentumPenalty);
  const deductions=trendPenalty+marketPenalty+momentumPenalty+flowPenalty;
  if(deductions>0)parts.push("إجمالي الخصومات بعد موازنة الفئات −"+deductions+" (اتجاه "+trendPenalty+" · بنية السوق "+marketPenalty+" · زخم "+momentumPenalty+" · سيولة/مشتقات "+flowPenalty+")");
  const totalPoints=Number.isFinite(positive-deductions)?positive-deductions:0;
  const finalScore=Math.round(Math.min(100,Math.max(0,totalPoints)));
  return{value:finalScore,totalPoints,positivePoints:positive,deductions,parts,postBreakImpact};
 };
 const ls=score("LONG"),ss=score("SHORT"),longScore=ls.value,shortScore=ss.value;
 const higher=Math.max(longScore,shortScore),gap=Math.abs(longScore-shortScore),candidate:Side=longScore>shortScore?"LONG":"SHORT";
 // Range location is context only; it must never reverse the higher-scoring direction.
 const effectiveCandidate:Side=candidate;
 const blockers:string[]=[];
 // A high score is not an entry trigger. Require an actual level reaction,
 // a volume-confirmed break/retest, or a completed directional candle pattern.
 const longEntryTrigger=hasDirectionalEntryTrigger({levelReaction:supportScoreEvidence,breakConfirmed:breakoutConfirmed,retestConfirmed:retestLong,patternConfirmed:pat.kind==="bull"&&pat.status==="confirmed"&&pat.score>0});
 const shortEntryTrigger=hasDirectionalEntryTrigger({levelReaction:resistanceScoreEvidence,breakConfirmed:breakdownConfirmed,retestConfirmed:retestShort,patternConfirmed:pat.kind==="bear"&&pat.status==="confirmed"&&pat.score>0});
 if(effectiveCandidate==="LONG"&&!longEntryTrigger)blockers.push("لا يوجد محفز دخول LONG مؤكد: لا ارتداد دعم أو Sweep أو اختراق/إعادة اختبار أو نموذج صاعد مكتمل");
 if(effectiveCandidate==="SHORT"&&!shortEntryTrigger)blockers.push("لا يوجد محفز دخول SHORT مؤكد: لا رفض مقاومة أو Sweep أو كسر/إعادة اختبار أو نموذج هابط مكتمل");
 if(higher<modeConfig.threshold*100)blockers.push("الدرجة الأعلى أقل من "+Math.round(modeConfig.threshold*100)+"%");
 if(gap<modeConfig.minDiff)blockers.push("الفارق بين LONG وSHORT أقل من "+modeConfig.minDiff+" نقطة");
 if(lowLiquidity)blockers.push("ضعف سيولة حاد: الفوليوم أقل من 0.7× دون Sweep");
 if(chop)blockers.push("تذبذب ضيق محصور داخل هامش ATR");
 if(dead)blockers.push("ATR ضعيف جداً");
 if(!Number.isFinite(entry)||entry<=0||!Number.isFinite(a)||a<=0)blockers.push("بيانات السعر/ATR غير صالحة");
 const side:Side=blockers.length?"NO TRADE":effectiveCandidate;
 const selectedReasons=effectiveCandidate==="LONG"?ls.parts:ss.parts;
 const decisionAlerts=[rangeSqueeze?"تحذير: انضغاط / نطاق ضيق (Squeeze) — مساحة الأهداف محدودة":rangeExpansion?"بداية توسع نطاق مع ارتفاع الفوليوم (Range Expansion)": "",emaExtended?"تمدد سعري مرتفع عن EMA20 ("+fmt(emaDistanceAtr,2)+" ATR)":""].filter(Boolean).join(" · ");
 const decisionDetails="LONG خام "+ls.totalPoints+" → نهائي "+longScore+"% (أثر الرادار "+ls.postBreakImpact+") ["+ls.parts.join("، ")+"] · SHORT خام "+ss.totalPoints+" → نهائي "+shortScore+"% (أثر الرادار "+ss.postBreakImpact+") ["+ss.parts.join("، ")+"]"+(decisionAlerts?" · "+decisionAlerts:"");
 let reason=side==="NO TRADE"?"NO TRADE — "+blockers[0]+(blockers.length>1?"؛ "+blockers.slice(1).join("؛ "):"")+" · "+decisionDetails:"إشارة "+side+" · "+selectedReasons.join("، ")+" · الدرجة "+higher+"% والفارق "+gap+" نقطة."+(decisionAlerts?" · "+decisionAlerts:"");
 const sharedLevels=side!=="NO TRADE"
  ?buildSharedTradeLevels({direction:side,entry,atr:a,support:tradeGeometryLevels.support,resistance:tradeGeometryLevels.resistance})
  :null;
 const sl=sharedLevels?.valid?sharedLevels.stopLoss:0;
 const tp1=sharedLevels?.valid?sharedLevels.takeProfit1:0;
 const tp2=sharedLevels?.valid?sharedLevels.takeProfit2:0;
 const riskDistance=sharedLevels?.valid?sharedLevels.riskDistance:0;
 const finalSide:Side=side!=="NO TRADE"&&sharedLevels?.valid?side:"NO TRADE",confidence=higher;
 if(side!=="NO TRADE"&&!sharedLevels?.valid)blockers.push(sharedLevels?.reason??"تعذر بناء خطة مخاطرة صالحة.");
 if(finalSide==="NO TRADE"&&side!=="NO TRADE")reason="NO TRADE — "+blockers.join("؛ ");
  const counterTrend=(finalSide==="LONG"&&(h4Down||h1Down))||(finalSide==="SHORT"&&(h4Up||h1Up));
  const breakAligned=finalSide==="LONG"?(tracker.type==="BROKEN_RESISTANCE"&&["retest-confirmed","retest-bounce"].includes(tracker.status??"")):(tracker.type==="BROKEN_SUPPORT"&&["retest-confirmed","retest-rejection"].includes(tracker.status??""));
  const trend4Aligned=finalSide==="LONG"?h4Up:h4Down;
  const trend1Aligned=finalSide==="LONG"?h1Up:h1Down;
  const riskTier=finalSide==="NO TRADE"?0:breakAligned&&postBreakQuality>=75&&volRatio>=1.2&&trend4Aligned&&trend1Aligned&&!lowLiquidity&&!chop?1.5:breakAligned&&postBreakQuality>=55&&volRatio>=1&&(trend4Aligned||trend1Aligned)&&!lowLiquidity&&!chop?1:0.5;
  const dynamicRisk=Math.min(modeConfig.riskCap,riskTier);
  const evaluation:Evaluation={decision:finalSide,longPct:longScore,shortPct:shortScore,gapPoints:gap,minimumScore:Math.round(modeConfig.threshold*100),minimumGapPoints:modeConfig.minDiff,mode,riskPercent:dynamicRisk,entry:finalSide==="NO TRADE"?0:entry,sl:finalSide==="NO TRADE"?0:sl,tp1:finalSide==="NO TRADE"?0:tp1,tp2:finalSide==="NO TRADE"?0:tp2,riskDistance:finalSide==="NO TRADE"?0:riskDistance,rewardRiskRatio:finalSide==="NO TRADE"?0:(sharedLevels?.rewardRiskRatio??0),activationPassed:finalSide!=="NO TRADE"};
 // FINAL SIGNAL analytics: derived layers are explanatory only and never override the core activation gate.
 const clampPct=(v:number)=>Math.round(Math.max(0,Math.min(100,Number.isFinite(v)?v:0)));
 const readinessScore=clampPct(Math.min(1,higher/(modeConfig.threshold*100))*50+Math.min(1,gap/modeConfig.minDiff)*30+(blockers.length===0?20:Math.max(0,20-blockers.length*5)));
 const signalDirection=effectiveCandidate;
 const closedContext=c.slice(-3);
 const candleVotes=closedContext.reduce((sum,x)=>sum+(signalDirection==="LONG"?(x.close>x.open?1:x.close<x.open?-1:0):(x.close<x.open?1:x.close>x.open?-1:0)),0);
 const candleContextScore=(candleVotes+3)/6*45;
 const sequenceAligned=signalDirection==="LONG"?closedContext.length===3&&closedContext[0].close<closedContext[1].close&&closedContext[1].close<closedContext[2].close:closedContext.length===3&&closedContext[0].close>closedContext[1].close&&closedContext[1].close>closedContext[2].close;
 const trendContextScore=(signalDirection==="LONG"?h4Up:h4Down)?15:!(h4Up||h4Down)?7:0;
 const trend1ContextScore=(signalDirection==="LONG"?h1Up:h1Down)?15:!(h1Up||h1Down)?7:0;
 const liveC0=closedCandleOnly?null:liveCandle;
 const c0Aligned=!!liveC0&&(signalDirection==="LONG"?liveC0.close>liveC0.open:liveC0.close<liveC0.open);
 const contextScore=clampPct(candleContextScore+(sequenceAligned?10:0)+trendContextScore+trend1ContextScore+(c0Aligned?5:0)-(chop?15:0));
 const volumeFlowScore=Math.min(35,Math.max(0,volRatio/1.5*35));
 // Neutral baseline: OI change without a matched price move is not directional evidence.
 const oiFlowScore=10;
 const fundingFlowScore=!Number.isFinite(s.funding)?5:(signalDirection==="LONG"?s.funding<-.00005:s.funding>.00005)?10:(signalDirection==="LONG"?s.funding>.00005:s.funding<-.00005)?0:5;
 const breakSupportsDirection=tracker.type===null?false:(signalDirection==="LONG"?tracker.type==="BROKEN_RESISTANCE":tracker.type==="BROKEN_SUPPORT");
 const breakWarnsDirection=tracker.status==="reclaimed"||tracker.status==="expired"||(tracker.type!==null&&!breakSupportsDirection);
 const breakFlowScore=tracker.status==="retest-confirmed"||tracker.status==="retest-bounce"||tracker.status==="retest-rejection"?Math.min(25,Math.max(0,postBreakQuality*.25)):tracker.status==="confirmed"&&breakSupportsDirection?Math.min(18,Math.max(0,postBreakQuality*.18)):tracker.status==="instant"||tracker.status==="retest"?Math.min(10,Math.max(0,postBreakQuality*.1)):!tracker.status?12:breakWarnsDirection?0:8;
 const flowBreakScore=clampPct(volumeFlowScore+oiFlowScore+fundingFlowScore+breakFlowScore);
 // R:R in all analytics surfaces comes from the same validated trade plan.
 const rewardRisk=evaluation.rewardRiskRatio;
 const rrScore=clampPct(evaluation.rewardRiskRatio/2.5*100);
 const finalSignalMetrics={schema:"FINAL_SIGNAL_V2",core:{longPct:evaluation.longPct,shortPct:evaluation.shortPct,gapPoints:evaluation.gapPoints,activation:{minimumScore:evaluation.minimumScore,minimumGapPoints:evaluation.minimumGapPoints,passed:evaluation.activationPassed}},readinessPct:readinessScore,contextPct:contextScore,flowBreakPct:flowBreakScore,rrScorePct:rrScore,rewardRiskRatio:evaluation.rewardRiskRatio,riskPercent:evaluation.riskPercent,decision:evaluation.decision,explanation:finalSide==="NO TRADE"?"الشروط الأساسية أو خطة المخاطرة غير مكتملة: "+blockers.join("؛ "):"اجتازت الإشارة الشروط الأساسية وخطة المخاطرة؛ النسب المساندة تصف جودة السياق ولا تغيّر بوابة التفعيل.",inputs:{closedCandles:closedContext.length,liveC0Available:!!liveC0,trend4h:(h4Up?"صاعد":h4Down?"هابط":"محايد"),trend1h:(h1Up?"صاعد":h1Down?"هابط":"محايد"),volumeRatio:Number(volRatio.toFixed(3)),oiDelta:s.oiDelta,funding:Number.isFinite(s.funding)?s.funding:null,postBreakStatus:tracker.status??"none",postBreakQuality:clampPct(postBreakQuality),support,resistance}};

 const stopDistance=finalSide!=="NO TRADE"?Math.abs(entry-sl):0;
 const riskWarning=finalSide!=="NO TRADE"&&a>0&&stopDistance<a*.6?"تنبيه مخاطري: المسافة إلى الوقف أقل من 0.6× ATR14؛ قد يضربه ضجيج السوق العشوائي.":"";
 const levelWarning=finalSide==="LONG"&&resistanceScoreEvidence?"تنبيه: توجد مقاومة قريبة/اختبار رفض أمام السعر.":finalSide==="SHORT"&&supportScoreEvidence?"تنبيه: يوجد دعم قريب/اختبار ارتداد أمام السعر.":"";
 const priceLocation=priceBelowSupport?"كسر الدعم الأقرب (أسفل الدعم)":priceAboveResistance?"اختراق المقاومة الأقرب (أعلى المقاومة)":supportSweep?"سحب سيولة أسفل الدعم مع إغلاق مرتد فوقه":resistanceSweep?"سحب سيولة أعلى المقاومة مع إغلاق رافض تحتها":supportBounce?"اختبار وارتداد فعلي من الدعم":resistanceRejection?"اختبار ورفض فعلي من المقاومة":nearSupport?"قرب دعم":nearResistance?"قرب مقاومة":"في منتصف النطاق";
 return{supportLevels:marketLevels.support,resistanceLevels:marketLevels.resistance,evaluation,signalLabel:finalSide,mode,minimumScore:Math.round(modeConfig.threshold*100),minimumGap:modeConfig.minDiff,rangeTrading,rangePosition,trainedWeightBias,trainedWeightAdjustment:frame==="15m"&&trainedWeights?trainedWeightAdjustment:0,trainedWeightStatus:frame==="15m"?(trainedWeights?"أهمية الميزات محمّلة للعرض فقط · لا تؤثر في قرار LONG/SHORT":trainedWeightsStatus):"ملف أهمية الميزات مخصص لفريم 15m فقط",trainedWeightTopFeatures,side:finalSide,confidence,finalSignalMetrics,longScore,shortScore,longEntryTrigger,shortEntryTrigger,candidateLevelReaction:effectiveCandidate==="LONG"?supportScoreEvidence:resistanceScoreEvidence,candidateBreakConfirmed:effectiveCandidate==="LONG"?breakoutConfirmed:breakdownConfirmed,candidateRetestConfirmed:effectiveCandidate==="LONG"?retestLong:retestShort,candidatePatternConfirmed:effectiveCandidate==="LONG"?(pat.kind==="bull"&&pat.status==="confirmed"&&pat.score>0):(pat.kind==="bear"&&pat.status==="confirmed"&&pat.score>0),longRaw:ls.totalPoints,shortRaw:ss.totalPoints,longPositive:ls.positivePoints,shortPositive:ss.positivePoints,longDeductions:ls.deductions,shortDeductions:ss.deductions,longImpact:ls.postBreakImpact,shortImpact:ss.postBreakImpact,postBreakStatus:breakStatus??"none",postBreakDetail:breakDetail,postBreakLevel:breakLevel,postBreakType:activeBreak?tracker.type:null,postBreakRemaining:activeBreak?tracker.remaining:0,postBreakEventType,postBreakConfirmation,postBreakElapsed,postBreakWindow,postBreakDistance,postBreakDistancePct,postBreakDistanceAtr,postBreakBand:proximityBand,postBreakBandLow,postBreakBandHigh,postBreakInvalidation,postBreakVolumeRatio,postBreakBreakoutVolumeRatio,postBreakTestVolumeRatio,postBreakVolumeState,postBreakWick,postBreakSweep,postBreakQuality,postBreakQualityFactors,postBreakLifecycle,postBreakMachineText,longReasons:ls.parts,shortReasons:ss.parts,reason:finalSide==="NO TRADE"&&side!=="NO TRADE"?"NO TRADE — "+blockers.join("؛ ")+" · "+decisionDetails:reason,entry:finalSide==="NO TRADE"?0:entry,sl:finalSide==="NO TRADE"?0:sl,tp1:finalSide==="NO TRADE"?0:tp1,tp2:finalSide==="NO TRADE"?0:tp2,riskDistance:finalSide==="NO TRADE"?0:riskDistance,atr:a,rangeWidth,rangeSqueeze,rangeExpansion,emaCompression,emaGapPct,emaDistanceAtr,emaExtended,riskWarning,overallTrend:(h4Up?"صاعد":h4Down?"هابط":"محايد"),trend1h:(h1Up?"صاعد":h1Down?"هابط":"محايد"),counterTrend,chop,chopReason,lowLiquidity,pattern:pat.name,patternAr:pat.nameAr,patternType:pat.type,patternScore:pat.score,patternKind:pat.kind,patternVolumeConfirmed:pat.volumeConfirmed,confirmation:pat.confirmation,confirmationStatus:pat.status,confirmationDetail:pat.detail,volumeText:fmt(volRatio,2)+"× متوسط 20 شمعة · "+(volRatio>=1.15?"مرتفع":volRatio<.7?"ضعيف":"عادي"),sweepText:sweepLow?"سحب سيولة أسفل قاع سابق":sweepHigh?"سحب سيولة أعلى قمة سابقة":"لا يوجد Sweep مؤكد",fundingText:(Number.isFinite(s.funding)?(s.funding*100).toFixed(4):"—")+"% · "+(s.funding>0?"موجب":s.funding<0?"سالب":"محايد"),oiText:fmt(s.oi,0)+" BTC",rsi:rv,ema20:e20,ema50:e50,support,resistance,supportDistance,resistanceDistance,priceLocation,levelWarning,levelDetail};
}
