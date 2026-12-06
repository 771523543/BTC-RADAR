"use client";

const placeholders = ["—", "—", "—", "—"];

function MetricCard({ label }: { label: string }) {
  return <div className="blank-metric"><span>{label}</span><strong>—</strong><small>لا توجد بيانات</small></div>;
}

function EmptyPanel({ title, children }: { title: string; children?: React.ReactNode }) {
  return <section className="blank-panel"><div className="blank-panel-head"><h2>{title}</h2><span className="blank-tag">فارغ</span></div>{children ?? <div className="blank-empty">مساحة مخصصة للمحتوى</div>}</section>;
}

export default function Home() {
  return (
    <main className="blank-site" dir="rtl">
      <div className="blank-container">
        <header className="blank-header">
          <div className="blank-brand">
            <div className="blank-logo">₿</div>
            <div><strong>BTC RADAR</strong><small>QUANT TERMINAL</small></div>
          </div>
          <div className="blank-header-actions"><span className="blank-status"><i /> غير متصل</span><span className="blank-outline">لوحة التحكم</span></div>
        </header>

        <section className="blank-hero">
          <div><span className="blank-eyebrow">MARKET OVERVIEW</span><h1>لوحة مراقبة السوق</h1><p>واجهة العرض الرئيسية</p></div>
          <div className="blank-tabs"><span className="active">BTC / USDT</span><span>15m</span><span>1h</span><span>4h</span></div>
        </section>

        <section className="blank-metrics">
          <MetricCard label="السعر الحالي" />
          <MetricCard label="التغير" />
          <MetricCard label="حجم التداول" />
          <MetricCard label="حالة السوق" />
        </section>

        <div className="blank-layout">
          <div className="blank-main-column">
            <EmptyPanel title="الرسم البياني · PRICE CHART">
              <div className="blank-chart">
                <div className="blank-chart-grid" />
                <div className="blank-chart-center"><span>مساحة الرسم البياني</span><small>CHART AREA</small></div>
                <div className="blank-chart-labels"><span>—</span><span>—</span><span>—</span><span>—</span></div>
              </div>
            </EmptyPanel>
            <EmptyPanel title="تحليل السوق · MARKET ANALYSIS">
              <div className="blank-metrics compact"><MetricCard label="الاتجاه العام" /><MetricCard label="قوة الحركة" /><MetricCard label="التذبذب" /></div>
              <div className="blank-placeholder-lines"><i /><i /><i /></div>
            </EmptyPanel>
            <EmptyPanel title="مستويات الدعم والمقاومة · SUPPORT / RESISTANCE">
              <div className="blank-two-col"><div className="blank-level"><b>المقاومة</b>{placeholders.map((x,i)=><span key={"r"+i}>—</span>)}</div><div className="blank-level support"><b>الدعم</b>{placeholders.map((x,i)=><span key={"s"+i}>—</span>)}</div></div>
            </EmptyPanel>
          </div>
          <aside className="blank-side-column">
            <EmptyPanel title="قرار السوق · MARKET SIGNAL">
              <div className="blank-signal"><strong>—</strong><span>بانتظار البيانات</span></div>
              <div className="blank-meter"><i /></div>
              <div className="blank-two-col"><MetricCard label="LONG" /><MetricCard label="SHORT" /></div>
            </EmptyPanel>
            <EmptyPanel title="مؤشرات فنية · INDICATORS">
              <div className="blank-stat-list">{["RSI","EMA 20","EMA 50","ATR 14","MACD"].map(x=><div key={x}><span>{x}</span><b>—</b></div>)}</div>
            </EmptyPanel>
            <EmptyPanel title="خطة التداول · TRADE PLAN">
              <div className="blank-stat-list">{["نقطة الدخول","وقف الخسارة","الهدف الأول","الهدف الثاني"].map(x=><div key={x}><span>{x}</span><b>—</b></div>)}</div>
              <div className="blank-wide-placeholder">مساحة مخصصة للخطة</div>
            </EmptyPanel>
          </aside>
        </div>

        <div className="blank-bottom-grid">
          <EmptyPanel title="رادار الاختراق · BREAKOUT RADAR" />
          <EmptyPanel title="إدارة المخاطر · RISK MANAGEMENT" />
          <EmptyPanel title="سجل الأحداث · EVENT LOG" />
          <EmptyPanel title="سجل الإشارات · SIGNAL HISTORY" />
        </div>
        <footer className="blank-footer"><span>BTC RADAR</span><span>DESIGN TEMPLATE</span></footer>
      </div>
    </main>
  );
}
