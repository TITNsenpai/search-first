// Snapshot only. Escaped JSON and textContent keep labels out of executable markup.
export function dashboard(report, benchmark) {
  const data = JSON.stringify(report).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Search First • استخدام المهارات</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f7f7;color:#182d39;font:16px/1.65 Tahoma,Arial,sans-serif}main,header>div{max-width:1180px;padding:0 5%;margin:auto}
header{background:#102c37;color:#fff}header>div,nav,.brand,.row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header>div,.row{justify-content:space-between}header>div{min-height:70px}.brand{font:bold 19px Arial;letter-spacing:-.6px}.logo{border:3px solid #7aead1;width:18px;height:18px;border-radius:50%;position:relative;margin-right:3px}.logo:after{content:'';position:absolute;height:3px;width:9px;background:#7aead1;transform:rotate(45deg);bottom:-4px;right:-7px}header small{color:#a3e5d7}
h1{font-size:30px;margin:36px 0 2px}h2{font-size:19px;margin:0}p{color:#506571;margin:4px 0 18px}.cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:24px 0}
article,section{border:1px solid #dce5e6;border-radius:15px;background:white;overflow:hidden}article{padding:18px}article:first-child{background:#114e50;color:white}article b{font:700 32px/1.6 Arial;display:block;direction:ltr;text-align:right;letter-spacing:-.7px}article small{opacity:.8}
button,input,select{font:inherit;color:inherit;border:1px solid #d9e3e4;border-radius:8px;padding:6px 12px;background:white;max-width:100%}button{cursor:pointer}button[aria-pressed=true]{color:white;background:#11695e;border-color:#11695e}
section .row{padding:20px}nav{gap:6px}input{width:184px}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums;white-space:nowrap}
th,td{padding:13px 16px;text-align:right;border-top:1px solid #e5eced}th{background:#f6f9fa;font-weight:normal;color:#435c6a}td:first-child{font-weight:bold}td:nth-child(4){color:#a33928}td:nth-child(6){color:#00685a}
.bar{width:60px;background:#e0eeea;height:5px;border-radius:5px;display:inline-block;margin-right:8px;vertical-align:middle;overflow:hidden}.bar i{display:block;height:5px;background:#188579}
aside{margin:19px 0 40px;background:#e6f1ee;padding:18px;border-radius:12px}aside small{color:#425966;display:block}
@media(max-width:800px){.cards{grid-template-columns:1fr 1fr}article{padding:12px}article b{font-size:25px}h1{font-size:24px}body{font-size:14px}nav{width:100%}button{flex:1}input{flex:1;min-width:120px}}
</style>
<header><div><span class="brand" dir="ltr"><span class="logo"></span>search-first</span><small>تقرير محلي · الإصدار 16</small></div></header>
<main><h1>استخدام المهارات</h1><p>ملخّص المشروع وقت إنشاء التقرير. أعد تصديره لعرض أحدث النتائج.</p>
<div class="cards"></div>
<section><div class="row"><nav><button data-tab="skills">المهارات</button><button data-tab="tasks">المهام</button><button data-tab="models">النماذج</button></nav>
<div class="row" style="padding:0"><input type="search" placeholder="ابحث بالاسم" aria-label="بحث"><select aria-label="الترتيب"><option value="loads">الأكثر قراءة</option><option value="quality">الأعلى جودة</option><option value="input">الأكثر إدخالًا</option><option value="failures">الأكثر فشلًا</option></select></div></div>
<div class="scroll"><table><thead></thead><tbody></tbody></table></div></section>
<aside><h2>دقة الاختيار في الاختبار المحلي · ${benchmark.correct} من ${benchmark.total}</h2>
<small>اختبار ثابت على ${benchmark.fixtures} مهارات تجريبية. حجم ردود البحث المقدّر انخفض من ${benchmark.estimatedSearchTokens.detailed} إلى ${benchmark.estimatedSearchTokens.lean} توكن. النتائج تخص حالات الاختبار فقط.</small>
<small>التوفير تقدير للنص المؤجّل عند القراءة. أعداد الإدخال والإخراج يبلّغ عنها الوكيل. التكلفة بالدولار، والشرطة تعني أن البيانات غير متاحة. معرّفات المهام مختصرة لحماية الخصوصية.</small>
<small>درجة الجودة من ١٠٠ تعتمد على النتائج المسجلة وفحوص العقود وكفاءة التحميل. المهام والنماذج تعرض أرقام الاستهلاك المتاحة فقط.</small></aside>
</main>
<script>
const data=${data}, t=data.totals, $=s=>document.querySelector(s);
const fmt=n=>n==null?"—":n.toLocaleString('en-US',{maximumFractionDigits:7});
function el(parent,tag,text){const e=document.createElement(tag);e.textContent=text;parent.append(e);return e}
for(const [title,num,note] of [
["التوفير المقدّر",fmt(t.deferredTokens),"توكن مؤجّلة في القراءات"],
["قراءات المهارات",fmt(t.loads),fmt(data.skills.length)+" مهارات مسجّلة"],
["نجاح المهام",t.successRate==null?"—":t.successRate+"%",fmt(t.failures)+" فشل · "+fmt(t.corrections)+" تصحيح"],
["التكلفة المعروفة",t.reportedUSD==null&&t.calculatedUSD==null?"—":"$"+fmt(t.reportedUSD+t.calculatedUSD),fmt(t.unpriced)+" سجلات بلا سعر"]
]){const a=el($('.cards'),'article',title);el(a,'b',num);el(a,'small',note)}
let tab="skills";
function paint(){
  document.querySelectorAll("button").forEach(b=>b.setAttribute("aria-pressed",b.dataset.tab===tab));
  const q=$('input').value.toLowerCase(), k=$('select').value;
  const rows=data[tab].filter(r=>r.id.toLowerCase().includes(q)).sort((a,b)=>(b[k]??-1)-(a[k]??-1));
  $('thead').replaceChildren();$('tbody').replaceChildren();
  const h=el($('thead'),'tr','');
  const cols=tab==="skills"?["المهارة","الجودة","نجاح","فشل","قراءات","توفير تقديري"]:[tab==="tasks"?"المهمة":"النموذج"];
  for(const title of [...cols,"إدخال","إخراج","تكلفة مبلّغة","تكلفة محسوبة"])el(h,'th',title);
  if(!rows.length)el(el($('tbody'),'tr',''),'td',q?"لا توجد نتائج":"لا توجد بيانات مسجّلة لهذا المشروع بعد.").colSpan=cols.length+4;
  for(const r of rows){const tr=el($('tbody'),'tr','');el(tr,'td',r.id).dir="auto";
    if(tab==="skills"){
      const cell=el(tr,'td',fmt(r.quality));
      if(r.quality!=null){const bar=el(cell,'span','');bar.className='bar';el(bar,'i','').style.width=r.quality+'%'}
      for(const n of [r.successes,r.failures,r.loads,r.deferredTokens])el(tr,'td',fmt(n))
    }
    const hasUsage=r.unpriced||r.calculatedUSD!=null||r.reportedUSD!=null;
    for(const n of [hasUsage?r.input:null,hasUsage?r.output:null,r.reportedUSD,r.calculatedUSD])el(tr,'td',fmt(n))
  }
}
document.querySelectorAll("button").forEach(b=>b.onclick=()=>{tab=b.dataset.tab;$('input').value='';paint()});
$('input').oninput=paint;$('select').onchange=paint;paint();
</script></html>`;
}
