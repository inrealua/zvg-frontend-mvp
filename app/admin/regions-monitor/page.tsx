import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { RegionsMonitorRefresh } from "./refresh";
import { calculate,initialScenario,sourceFromProperty } from "@/lib/investment-score-v112";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";
export const metadata: Metadata = { title: "Regions Monitor · Admin", robots: { index: false, follow: false } };

type Metric = number | string | null;
type RegionHealth = { level:"critical"|"processing"|"quality"|"ok"; critical:number; quality:number; processing:number; fresh:boolean; dbAvailable:boolean; officialComplete:boolean };
type Region = { healthV116?: RegionHealth; region: string; collectedAt?: string; dbAt?: string; healthy?: boolean; collectorPhase?: string; collectorProgress?: string; metrics?: Record<string, Metric>; stages?: Record<string, number> };
type Detail = Record<string, string | undefined>;
type Snapshot = { schema: string; at: string; healthy: boolean; regions: Record<string, Region>; sharedQueue?: Record<string, number>; onlineResearch?: Record<string, number>; globalIssues?: Record<string, number>; recovery?: { worker?:string; v116?:Record<string,number>; v107RequestStates?:Record<string,number>; batchStates?: Record<string, number>; quarantinedBatches?: { runId: string; state: string; updated: string }[] }; issues?: Detail[]; portalCases?: Detail[]; outsidePortalCases?: Detail[]; detailCounts?: Record<string,number> };
type Scheduled = { name:string; state:string; logonType?:string; startWhenAvailable?:boolean; lastRun?:string; nextRun?:string; result?:string };
type Operations = { schema:string; at:string; heartbeat?:{at?:string; phase?:string}|null; lastCompletedAt?:string; updatePending?:boolean; tasks:Scheduled[] };
const regionalLabel = (h?:RegionHealth,legacy?:boolean) => h ? ({critical:"Критическое расхождение",processing:"Обработка продолжается",quality:"Сверено · вопросы качества",ok:"Сверено"})[h.level] : legacy ? "OK (прежняя сводка)" : "Требуется проверка (прежняя сводка)";
const names: Record<string,string> = { sn: "Sachsen", th: "Thüringen", st: "Sachsen-Anhalt", ni: "Niedersachsen", by: "Bayern" };
const marketDisabled = new Set(["ni","by"]);
const fmt=(x: unknown)=>x == null ? "—" : String(x);
const fmtDate=(x?: string)=>x && Number.isFinite(Date.parse(x)) ? new Intl.DateTimeFormat("ru-RU",{dateStyle:"short",timeStyle:"medium",timeZone:"Europe/Berlin"}).format(new Date(x)) : "—";
const cell = { padding: "8px 10px", borderBottom: "1px solid #dce5df", textAlign: "left" as const, verticalAlign:"top" as const };
const panel = { background: "white", border: "1px solid #dce5df", borderRadius: 16, padding: 18, marginBottom: 18 };
function Counts({title, values}: {title:string;values?:Record<string,number>}) {
  return <section style={panel}><h2>{title}</h2><table style={{width:"100%",borderCollapse:"collapse"}}><tbody>{Object.entries(values??{}).map(([k,v])=><tr key={k}><td style={{...cell,overflowWrap:"anywhere"}}>{k}</td><td style={cell}>{v}</td></tr>)}</tbody></table>{!Object.keys(values??{}).length&&<p>Нет данных</p>}</section>;
}
function total(values: Metric[]) {
  values=values.filter(v=>v!=="Отключено");
  if(values.length && values.every(v=>typeof v==="number")) return (values as number[]).reduce((a,b)=>a+b,0);
  if(values.length && values.every(v=>typeof v==="string" && /^\d+\s*\/\s*\d+$/.test(v))) {
    const pairs=(values as string[]).map(v=>v.split("/").map(Number));
    return pairs.reduce((s,p)=>s+p[0],0)+" / "+pairs.reduce((s,p)=>s+p[1],0);
  }
  return "—";
}
export default async function RegionsMonitorPage({searchParams}: {searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  // Always check authorization here, not only in routing middleware.
  // Never allow the repository's development fallback credentials to expose private operational data.
  if(!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD==="admin12345" || process.env.ADMIN_SESSION_TOKEN==="dev-admin-token-change-me") return <main className="container page-section"><h1>Regions Monitor</h1><p>Монитор недоступен: администратор должен настроить production ADMIN_PASSWORD и секрет сессии.</p></main>;
  if(!await isAdminAuthenticated()) redirect("/admin/login?next=%2Fadmin%2Fregions-monitor");
  let s:Snapshot|undefined;
  try {
    const rows=await prisma.$queryRaw<{payload:string}[]>`SELECT payload FROM zvg_regions_monitor_v111 WHERE id=1`;
    const parsed=rows.length?JSON.parse(rows[0].payload):null;
    if(parsed?.schema==="zvg-de.v111.admin-monitor" && parsed.regions && Number.isFinite(Date.parse(parsed.at))) s=parsed;
  } catch { /* Missing table/not yet published: never reveal SQL or configuration. */ }
  if(!s) return <main className="container page-section"><RegionsMonitorRefresh/><Link href="/admin">← Админ-панель</Link><h1>ZVG-DE · Regions Monitor</h1><p>Ожидание первой защищённой публикации монитора. Обновляется автоматически.</p></main>;
  let ops:Operations|undefined;
  try {
    const rows=await prisma.$queryRaw<{payload:string}[]>`SELECT payload FROM zvg_regions_operations_v116 WHERE id=1`;
    const parsed=rows.length?JSON.parse(rows[0].payload):null;
    if(parsed?.schema==="zvg-de.v116.operations" && Number.isFinite(Date.parse(parsed.at)) && Array.isArray(parsed.tasks)) ops=parsed;
  } catch { /* No operations observation yet; never infer that the PC is online. */ }
  const opsAge=ops?Math.floor((Date.now()-Date.parse(ops.at))/60000):null;
  const opsFresh=opsAge!==null && opsAge>=-5 && opsAge<=25;
  const heartbeatAge=ops?.heartbeat?.at&&Number.isFinite(Date.parse(ops.heartbeat.at)) ? Math.max(0,Math.floor((Date.now()-Date.parse(ops.heartbeat.at))/60000)) : null;
  const worker=ops?.tasks.find(t=>t.name==="ZVG-Saxony-Worker-V91");
  const params=await searchParams;
  const reg=typeof params.region==="string" && Object.prototype.hasOwnProperty.call(names,params.region)?params.region:"all";
  const view= params.view==="cases"?"cases":params.view==="outside"?"outside":"issues";
  const q=typeof params.q==="string"?params.q.trim().slice(0,100):"";
  const page=Math.max(1,Math.min(1000,Math.floor(Number(params.page)||1)));
  const entries=Object.entries(s.regions).filter(([k])=>Object.prototype.hasOwnProperty.call(names,k));
  const keys=Array.from(new Set(entries.flatMap(([,r])=>Object.keys(r.metrics??{}))));
  // Live V112 coverage uses the same deterministic function as the detail page.
  // Keep the worker's durable V111 snapshot and counters intact.
  let scoreCounts:Record<string,{active:number;property:number;deal:number;reference:number}>|null=null;
  try {
    const aliases:Record<string,string>={"sachsen":"sn","saxony":"sn","freistaat sachsen":"sn","sn":"sn","de-sn":"sn","thüringen":"th","thueringen":"th","thuringia":"th","freistaat thüringen":"th","th":"th","de-th":"th","sachsen-anhalt":"st","sachsen anhalt":"st","saxony-anhalt":"st","saxony anhalt":"st","st":"st","de-st":"st","niedersachsen":"ni","lower saxony":"ni","ni":"ni","de-ni":"ni","bayern":"by","bavaria":"by","freistaat bayern":"by","by":"by","de-by":"by"};
    const rows=await prisma.property.findMany({where:{publicationStatus:"PUBLISHED",status:"ACTIVE",state:{in:Object.keys(aliases)}},select:{state:true,marketJson:true,investmentJson:true,constructionRisksJson:true,legalRisksJson:true,bidReasonableEur:true,bidMaximumEur:true,renovationStandardBaseEur:true},take:20001});
    if(rows.length<=20000){
      scoreCounts=Object.fromEntries(Object.keys(names).map(k=>[k,{active:0,property:0,deal:0,reference:0}]));
      for(const row of rows){
        const id=aliases[row.state.toLowerCase().trim()];if(!id)continue;
        const c=scoreCounts[id];c.active++;
        if(marketDisabled.has(id))continue;
        const src=sourceFromProperty(row), x=calculate(src,initialScenario(src));if(x.propertyScore!==null)c.property++;if(x.score!==null){c.deal++;if(src.reasonableBid!==null)c.reference++;}
      }
    }
  } catch { /* Optional live counts do not interrupt the stored monitor. */ }

  const shared=new Set(["Сняты — счётчик публичной страницы","Сняты — публичная текущая выдача (весь сайт, не сумма)","V116 · Проверка публичного HTML","На главной: объектов в базе","На главной: на карте","На карте должно быть (текущая выдача)","Luna: активных батчей","Luna: факты за час / 24 ч"]);
  const stale=Date.now()-Date.parse(s.at)>45*60*1000;
  const h=entries.map(([,r])=>r.healthV116);
  const allV116=h.length===5&&h.every(Boolean);
  const critical=allV116&&h.some(x=>x?.level==="critical");
  const processing=allV116&&h.some(x=>x?.processing||x?.level==="processing");
  const quality=allV116&&h.some(x=>x?.quality||x?.level==="quality");
  const healthLabel=stale?"Сводка старше 45 минут — данные могут быть устаревшими":allV116?(critical?"Критические расхождения":processing?"Официальные данные сверены · обработка продолжается":quality?"Официальные данные сверены · вопросы качества":"Официальные данные сверены"):s.healthy?"OK (прежняя сводка)":"Требуется проверка (прежняя сводка)";
  const overallWarning=stale||critical||processing||quality||!s.healthy&&!allV116;
  const details=(view==="cases"?s.portalCases:view==="outside"?s.outsidePortalCases:s.issues)??[];
  const detailKey=view==="cases"?"portalCases":view==="outside"?"outsidePortalCases":"issues";
  const detailTruncated=(s.detailCounts?.[detailKey]??details.length)>details.length;
  const filtered=details.filter(r=>(reg==="all"||r.region===reg)&&(!q||Object.values(r).some(v=>typeof v==="string"&&v.toLowerCase().includes(q.toLowerCase()))));
  const pageCount=Math.max(1,Math.ceil(filtered.length/100));
  const currentPage=Math.min(page,pageCount);
  const href=(n:number)=>"/admin/regions-monitor?"+new URLSearchParams({region:reg,view,q,page:String(n)}).toString();
  return <main className="container page-section" style={{maxWidth:1400}}>
    <RegionsMonitorRefresh/>
    <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"center",marginBottom:16}}><Link href="/admin" className="btn btn-soft">← Админ-панель</Link><Link href="/admin/dashboard" className="btn btn-soft">Dashboard</Link><Link href={href(currentPage)} className="btn btn-soft">Обновить</Link></div>
    <h1>ZVG-DE · Regions Monitor</h1>
    <p>Последняя опубликованная сводка: <strong>{fmtDate(s.at)}</strong> (Берлин). Проверка каждые 60 секунд.</p>
    <section style={{...panel,background:critical?"#fde8e8":overallWarning?"#fff4d8":"#e7f6ec"}}><strong>{healthLabel}</strong><p>Официальная сводка и телеметрия ПК независимы. Отсутствие свежей телеметрии не доказывает, что компьютер выключен.</p></section>
    <section style={panel}><h2>V116 · Worker и планировщик Windows</h2>
      <p><strong>{!ops?"Нет наблюдения":!opsFresh?"Нет свежей связи с ПК":ops.updatePending?"Обновление запрошено":worker?.state==="Running"?(heartbeatAge!==null&&heartbeatAge<=30?"Worker выполняется":"Worker запущен · heartbeat требует проверки"):worker?.state==="Ready"?"Worker ожидает следующего запуска":worker?.state==="Disabled"?"Worker отключён":"Состояние worker требует проверки"}</strong> · {fmtDate(ops?.at)} (Берлин)</p>
      <p>Heartbeat: <strong>{fmtDate(ops?.heartbeat?.at)}</strong> · фаза <strong>{fmt(ops?.heartbeat?.phase)}</strong>{heartbeatAge!==null?" · "+heartbeatAge+" мин назад":""}</p>
      <p>Последний завершённый без аварии цикл: <strong>{fmtDate(ops?.lastCompletedAt)}</strong></p>
      <p className="meta">Watchdog сообщает состояние задач примерно каждые 10 минут. COMPLETE означает завершение цикла, а не отсутствие всех ошибок качества. Вход Password/S4U и StartWhenAvailable показаны по настройкам; это не подтверждает тест перезагрузки.</p>
      {!!ops?.tasks?.length&&<div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:780}}><thead><tr>{["Задача","Состояние","Последний запуск","Следующий запуск","Код завершения","Вход / пропущенный старт"].map(x=><th key={x} style={cell}>{x}</th>)}</tr></thead><tbody>{ops.tasks.map(t=><tr key={t.name}><td style={cell}>{t.name}</td><td style={{...cell,color:t.state==="Disabled"||t.state==="Unavailable"?"#a52424":undefined}}>{t.state}</td><td style={cell}>{fmtDate(t.lastRun)}</td><td style={cell}>{fmtDate(t.nextRun)}</td><td style={cell}>{t.state==="Running"?"Выполняется":fmt(t.result)}</td><td style={cell}>{fmt(t.logonType)} / {t.startWhenAvailable===true?"да":t.startWhenAvailable===false?"нет":"—"}</td></tr>)}</tbody></table></div>}
    </section>
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(230px,1fr))",gap:12}}>
      {entries.map(([key,r])=><section key={key} style={panel}><h2>{names[key]}</h2><p>{regionalLabel(r.healthV116,r.healthy)}</p>{r.healthV116&&<p>Критические записи: {r.healthV116.critical} · качество: {r.healthV116.quality} · этапы в работе: {r.healthV116.processing}</p>}<p>Снимок: {fmtDate(r.collectedAt)}</p><p>БД: {fmtDate(r.dbAt)}</p><p>{fmt(r.collectorPhase)} · {fmt(r.collectorProgress)}</p>{marketDisabled.has(key)?<p>Рыночный web-анализ отключён. Факты, площади и фото — в Batch.</p>:<><p><strong>{fmt(scoreCounts?.[key]?.deal)}</strong> — расчётных рейтингов V112</p><p className="meta">V111 (прежний AI Score): {fmt(r.metrics?.["V111 · Числовой Investment Score"])}</p></>}<Link href={"/admin/regions-monitor?region="+key+"#details"}>Подробности</Link></section>)}
    </div>
    <section style={panel}><h2>V112 · Математические рейтинги (данные сайта)</h2><p>Опубликованные активные объекты пяти регионов; для Niedersachsen и Bayern рыночный анализ отключён, рейтинги сделок не ожидаются. Рейтинг сделки проверен для начальной ставки калькулятора, а не для произвольной ставки посетителя. V111 ниже — исторические AI-баллы, не новые рейтинги.</p>{scoreCounts?<div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:520}}><thead><tr><th style={cell}>Регион</th><th style={cell}>Активные</th><th style={cell}>Рейтинг объекта</th><th style={cell}>Рейтинг сделки</th><th style={cell}>Из них при прежней разумной ставке</th></tr></thead><tbody>{Object.entries(scoreCounts).map(([k,c])=><tr key={k}><td style={cell}>{names[k]}</td><td style={cell}>{c.active}</td><td style={cell}>{marketDisabled.has(k)?"Отключено":c.property}</td><td style={cell}>{marketDisabled.has(k)?"Отключено":c.deal}</td><td style={cell}>{marketDisabled.has(k)?"Отключено":c.reference}</td></tr>)}</tbody></table></div>:<p>Расчёт недоступен; сохранённая сводка не изменена.</p>}</section>
    <section style={panel}><h2>Публикация и полнота по регионам</h2><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:650}}><thead><tr><th style={cell}>Показатель</th>{entries.map(([k])=><th key={k} style={cell}>{names[k]}</th>)}<th style={cell}>Всего</th></tr></thead><tbody>{keys.filter(k=>!shared.has(k)).map(k=>{const values=entries.map(([,r])=>r.metrics?.[k]??null);return <tr key={k}><td style={cell}>{k}</td>{values.map((v,i)=><td key={i} style={cell}>{fmt(v)}</td>)}<td style={cell}><b>{total(values)}</b></td></tr>})}</tbody></table></div></section>
    <section style={panel}><h2>Весь сайт · без суммирования по регионам</h2><p>HTML — наблюдение публичной выдачи с её фильтрами. Число записей выдачи не равно числу фактически отрисованных точек карты; расчёт из БД показан отдельно.</p><table style={{width:"100%",borderCollapse:"collapse"}}><tbody>{[...shared].filter(k=>k!=="Сняты — счётчик публичной страницы"||!keys.includes("Сняты — публичная текущая выдача (весь сайт, не сумма)")).filter(k=>k!=="Сняты — публичная текущая выдача (весь сайт, не сумма)"||keys.includes(k)).map(k=><tr key={k}><td style={cell}>{k==="На главной: на карте"?"HTML · число объектов текущей выдачи":k==="На карте должно быть (текущая выдача)"?"БД · расчётное число объектов с координатами (текущая выдача)":k==="Сняты — счётчик публичной страницы"?"HTML · сняты (весь сайт, не сумма)":k}</td><td style={cell}>{fmt(entries[0]?.[1].metrics?.[k])}</td></tr>)}</tbody></table></section>
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(260px,1fr))",gap:12}}><Counts title="Единая очередь · этапы текущих входов" values={s.sharedQueue}/><Counts title="Рыночные запросы Luna" values={s.onlineResearch}/><Counts title="Общие ошибки" values={s.globalIssues}/><Counts title="Восстановление · батчи (история)" values={s.recovery?.batchStates}/><Counts title="V116 · восстановление оплаченных ответов / повторы" values={s.recovery?.v116}/><Counts title="V107 · отдельные запросы (сохранённые состояния)" values={s.recovery?.v107RequestStates}/></div>
    {!!s.recovery?.quarantinedBatches?.length&&<section style={panel}><h2>Защитный карантин батчей</h2><ul>{s.recovery.quarantinedBatches.map(b=><li key={b.runId}>{b.runId} · {b.state} · {fmtDate(b.updated)}</li>)}</ul></section>}
    <section id="details" style={panel}><h2>Дела и причины расхождений</h2><form method="get" action="/admin/regions-monitor" style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:14}}><select aria-label="Регион" name="region" defaultValue={reg}><option value="all">Все земли</option>{Object.entries(names).map(([k,n])=><option key={k} value={k}>{n}</option>)}</select><select name="view" aria-label="Список" defaultValue={view}><option value="issues">Проблемы</option><option value="cases">Официальные дела</option><option value="outside">Вне выдачи</option></select><input name="q" aria-label="Поиск" placeholder="Дело, адрес, причина" defaultValue={q}/><button className="btn btn-primary" type="submit">Фильтр</button></form>
    <p>{detailTruncated&&"Список сокращён по размеру сводки; итоговые счётчики сохранены. "}Записей: {filtered.length} · страница {currentPage}/{pageCount}</p><div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:700,borderCollapse:"collapse"}}><thead><tr>{["Регион","Дело / объект","Адрес","Причина / статус","Поле"].map(x=><th key={x} style={cell}>{x}</th>)}</tr></thead><tbody>{filtered.slice((currentPage-1)*100,currentPage*100).map((r,i)=><tr key={i}><td style={cell}>{names[r.region??""]??fmt(r.region)}</td><td style={cell}>{r.court} {r.aktenzeichen}<br/>{r.siteId||r.id?<Link href={"/properties/"+encodeURIComponent(r.siteId||r.id||"")}>{r.canonicalId||"Карточка"}</Link>:fmt(r.canonicalId)}</td><td style={cell}>{fmt(r.address)}</td><td style={cell}>{fmt(r.reason||r.siteStatus||r.status)}</td><td style={cell}>{fmt(r.field||r.stage)}</td></tr>)}</tbody></table></div><div style={{display:"flex",gap:12,marginTop:12}}>{currentPage>1&&<Link className="btn btn-soft" href={href(currentPage-1)+"#details"}>Назад</Link>}{currentPage<pageCount&&<Link className="btn btn-soft" href={href(currentPage+1)+"#details"}>Далее</Link>}</div></section>
  </main>;
}
