"""Offline, resumable ten-case pilot using the exact same production processing function."""
import argparse
from collections import Counter
import hashlib
import html
import json
import os
from pathlib import Path
import re
import threading
import time
import urllib.parse
import worker

HOSTS={"zvg-de.com","www.zvg-de.com"}
ROOT=Path(__file__).resolve().parent
SCHEMA="zvg-local-ai-pilot-10.v1"
LABELS={"livingArea":"Жилая площадь", "usableArea":"Полезная площадь", "plotArea":"Участок", "yearBuilt":"Год постройки", "heating":"Отопление", "occupancyStatus":"Использование", "analysisVersion":"Предыдущая версия"}
CATS={"building":"Здание","condition":"Состояние","heating":"Отопление","occupancy":"Использование","plot":"Участок","legal":"Правовые сведения","repair":"Ремонт","visual":"Наблюдение по фото"}

def validate_manifest(m):
    if m.get("schema")!=SCHEMA or not isinstance(m.get("tasks"),list):
        raise ValueError("Wrong pilot manifest")
    tasks=m["tasks"]
    if len(tasks)!=10 or len({t["propertyId"] for t in tasks})!=10:
        raise ValueError("Expected ten unique properties")
    if Counter((t["region"],t["cohort"]) for t in tasks)!=Counter({("ni","bridge"):3,("ni","none"):2,("by","bridge"):3,("by","none"):2}):
        raise ValueError("Unexpected sample cohorts")
    for t in tasks:
        worker.verify_task({**t,"leaseToken":"0"*64})
        if t["state"]!={"ni":"Niedersachsen","by":"Bayern"}[t["region"]] or len(t["photos"])>6:
            raise ValueError("Unexpected region or photo count")
        expected="zvg-luna.v84.typed-field-bridge.no-valuation" if t["cohort"]=="bridge" else None
        if t["existing"]["analysisVersion"]!=expected:
            raise ValueError("Unexpected previous analysis")
        ids=set()
        for a in t["documents"]+t["photos"]:
            worker.check_url(a["url"],HOSTS)
            if not isinstance(a["id"],str) or not a["id"] or a["id"] in ids:
                raise ValueError("Invalid source id")
            ids.add(a["id"])
            if (a in t["documents"] or a.get("sha256") is not None) and not re.fullmatch(r"[a-fA-F0-9]{64}",a.get("sha256") or ""):
                raise ValueError("Invalid source SHA")
        worker.check_url(t["propertyUrl"],HOSTS)
    return tasks

def atomic(path, content):
    tmp=path.with_suffix(path.suffix+".tmp")
    tmp.write_text(content,encoding="utf-8")
    tmp.replace(path)

def save_json(path, data):
    atomic(path,json.dumps(data,ensure_ascii=False,indent=2))

def run_case(t):
    metrics={"modelCalls":{}, "modelSeconds":{}, "discardedItems":0}
    original_call,original_validated=worker.ollama,worker.validated
    start=time.monotonic()
    def instrument_call(model,*a,**kw):
        metrics["modelCalls"][model]=metrics["modelCalls"].get(model,0)+1
        mark=time.monotonic()
        try:return original_call(model,*a,**kw)
        finally:metrics["modelSeconds"][model]=round(metrics["modelSeconds"].get(model,0)+time.monotonic()-mark,2)
    def instrument_validation(items,*a,**kw):
        result=original_validated(items,*a,**kw)
        metrics["discardedItems"]+=len(items)-len(result)
        return result
    worker.ollama,worker.validated=instrument_call,instrument_validation
    try:
        report=worker.process(t,HOSTS,threading.Event())
        status="REVIEW_REQUIRED" if report["truncated"] or not report["findings"] else "READY"
        error=None
    except Exception as e:
        error=str(e) if isinstance(e,worker.WorkerError) and re.fullmatch(r"[a-z0-9_]{1,60}",str(e)) else type(e).__name__
        report=None
        status="FAILED"
    finally:
        worker.ollama,worker.validated=original_call,original_validated
    return {"propertyId":t["propertyId"],"fingerprint":t["fingerprint"],"status":status,"error":error,"seconds":round(time.monotonic()-start,2),"metrics":metrics,"report":report}

def esc(value):
    return html.escape(str(value if value is not None else "—"),quote=True)

def source_link(url,label,page=None):
    url=worker.check_url(url,HOSTS)
    if page is not None:
        p=urllib.parse.urlsplit(url)
        url=urllib.parse.urlunsplit(p._replace(fragment="page="+str(page)))
    return f'<a href="{esc(url)}" target="_blank" rel="noopener noreferrer">{esc(label)}</a>'

def review_control(key):
    return f'<div class="review" data-key="{esc(key)}"><select aria-label="Результат проверки"><option value="">Не проверено</option><option value="correct">Правильно</option><option value="error">Ошибка</option><option value="unsure">Не уверен</option></select><textarea rows="2" placeholder="Комментарий / что пропущено"></textarea></div>'

def render(m,results):
    tasks=m["tasks"]
    completed=len(results)
    counts=Counter(r["status"] for r in results.values())
    lines=['<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ZVG-DE — проверка 10 объектов</title><style>body{font:16px/1.5 system-ui,sans-serif;background:#f5f6f7;color:#17233a;max-width:1120px;margin:32px auto;padding:0 16px}article{background:white;border:1px solid #dfe4eb;border-radius:12px;padding:22px;margin:20px 0}h1,h2,h3{line-height:1.2}a{color:#075ca4;overflow-wrap:anywhere}table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #ddd;padding:8px;vertical-align:top;text-align:left}blockquote{border-left:3px solid #9faab8;background:#f5f6f7;padding:12px;margin:12px 0;white-space:pre-wrap}section.finding{border-top:1px solid #e3e7ed;padding:16px 0}.review{display:flex;gap:12px;flex-wrap:wrap;margin:8px 0}.review textarea{flex:1;min-width:220px}select,textarea,button{font:inherit;padding:8px}button{cursor:pointer;background:#075ca4;color:white;border:0;border-radius:7px}.muted{color:#526071;font-size:14px}.warning{color:#9e3b15}details{margin:12px 0}nav li{margin:5px 0}</style><body><h1>ZVG-DE · локальный пилот</h1>',
           f'<p><b>Готово: {completed}/10</b> · отчёты: {counts["READY"]} · требуют внимания: {counts["REVIEW_REQUIRED"]} · ошибки: {counts["FAILED"]}</p>',
           '<p>Модели: qwen3:8b и qwen2.5vl:7b. Ни одного платного запроса. Результаты не внесены в базу. Цитата проверена на совпадение с извлечённым текстом; для OCR сверяйте её со сканом. Наблюдения по фото не являются диагнозом скрытых дефектов. Проверяйте смысл, переводы и пропущенные сведения. Это не рыночная оценка.</p>',
           '<button id="export">Скачать результаты ручной проверки (JSON)</button><p class="muted">Перед обновлением страницы сохраните оценки. При поддержке браузером они сохраняются также локально; экспорт надёжнее. Отчёт обновляется после каждого объекта.</p><nav><ol>']
    for t in tasks:
        r=results.get(t["propertyId"],{})
        lines.append(f'<li><a href="#{esc(t["propertyId"])}">{esc(t["state"])} · {esc(t["city"])} · {esc(t["title"])}</a> — {esc(r.get("status","Ожидает"))}</li>')
    lines.append('</ol></nav>')
    for i,t in enumerate(tasks,1):
        pid=t["propertyId"]
        r=results.get(pid)
        lines.append(f'<article id="{esc(pid)}"><h2>{i}. {esc(t["title"])}</h2><p>{esc(t["state"])} · {esc(t["city"])} · {esc(t["propertyType"])} · {source_link(t["propertyUrl"],"Карточка объекта")}</p><p class="muted">{esc(t["canonicalId"])} · {"Частично заполненные поля" if t["cohort"]=="bridge" else "Без прежнего анализа"}</p><details><summary>Исходные поля базы (до локального анализа)</summary><table>')
        for k,v in t["existing"].items():
            lines.append(f'<tr><th>{esc(LABELS.get(k,k))}</th><td>{esc(v)}</td></tr>')
        lines.append('</table></details><details><summary>Исходные PDF и фотографии</summary><ul>')
        for d in t["documents"]:
            lines.append(f'<li>{source_link(d["url"],d["filename"])} · {esc(d["documentType"])}</li>')
        for j,p in enumerate(t["photos"],1):
            lines.append(f'<li>{source_link(p["url"],"Фото "+str(j))}</li>')
        lines.append('</ul></details>')
        if not r:
            lines.append('<p>Ожидает обработки.</p></article>')
            continue
        report=r["report"]
        lines.append(f'<p><b>{esc(r["status"])}</b> · {r["seconds"]/60:.1f} мин. · вызовов моделей: {sum(r["metrics"]["modelCalls"].values())} · отклонено цитат/элементов: {r["metrics"]["discardedItems"]}</p>')
        if not report:
            lines.append(f'<p class="warning">Ошибка обработки: {esc(r["error"])}. Полного отчёта нет.</p></article>')
            continue
        lines.append(f'<p>PDF: {len(report["documents"])} · страниц: {sum(d["pages"] for d in report["documents"])} · фото: {len(report["photos"])} · выводов: {len(report["findings"])}</p>')
        if report["truncated"]:lines.append('<p class="warning">Достигнут лимит 100 выводов: отчёт неполный.</p>')
        if not report["findings"]:lines.append('<p class="warning">Выводов нет: проверьте, почему извлечение ничего не дало.</p>')
        sources={s["id"]:s for s in t["documents"]+t["photos"]}
        for j,f in enumerate(report["findings"],1):
            s=sources[f["sourceId"]]
            ref=source_link(s["url"],s.get("filename","Оригинал фото")+(f" · стр. {f['page']}" if f["page"] else ""),f["page"])
            key=pid+":"+hashlib.sha256(json.dumps(f,sort_keys=True,ensure_ascii=False).encode()).hexdigest()[:20]
            lines.append(f'<section class="finding"><h3>{j}. {esc(CATS.get(f["category"],f["category"]))}</h3><p><b>RU:</b> {esc(f["ru"])}</p><p><b>DE:</b> {esc(f["de"])}</p><p><b>EN:</b> {esc(f["en"])}</p><p>Источник: {ref} · {esc(f["kind"])}</p>')
            if f["quote"]:lines.append(f'<blockquote>{esc(f["quote"])}</blockquote>')
            if f["kind"]=="ocr":lines.append('<p class="muted">Цитата получена распознаванием изображения. Сверить с оригиналом.</p>')
            lines.append(review_control(key)+'</section>')
        lines.append('<h3>Оценка объекта целиком / пропущенные факты</h3>'+review_control(pid+":overall")+'</article>')
    lines.append("""
<script>
const storageKey='zvg-pilot-review-v1:'+location.pathname;
let saved={};try{saved=JSON.parse(localStorage.getItem(storageKey)||'{}')||{}}catch{}
const controls=[...document.querySelectorAll('.review')];
function collect(){for(const row of controls){saved[row.dataset.key]={rating:row.querySelector('select').value,note:row.querySelector('textarea').value}}return saved;}
for(const row of controls){const prev=saved[row.dataset.key]||{};row.querySelector('select').value=prev.rating||'';row.querySelector('textarea').value=prev.note||'';row.addEventListener('input',()=>{try{localStorage.setItem(storageKey,JSON.stringify(collect()))}catch{}})}
document.getElementById('export').onclick=()=>{const blob=new Blob([JSON.stringify({schema:'zvg-pilot-manual-review-v1',reviews:collect()},null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='pilot-manual-review.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000)};
</script></body></html>""")
    return "\n".join(lines)

def refresh(m,results,out):
    summary=[]
    for t in m["tasks"]:
        r=results.get(t["propertyId"])
        if not r:
            summary.append({"propertyId":t["propertyId"],"state":t["state"],"status":"PENDING"})
            continue
        rep=r["report"] or {}
        summary.append({"propertyId":t["propertyId"],"state":t["state"],"cohort":t["cohort"],"status":r["status"],"error":r["error"],"seconds":r["seconds"],"pages":sum(d["pages"] for d in rep.get("documents",[])),"photos":len(rep.get("photos",[])),"findings":len(rep.get("findings",[])),"truncated":rep.get("truncated"),**r["metrics"]})
    save_json(out/"summary.json",{"schema":SCHEMA,"cases":summary})
    atomic(out/"pilot-review.html",render(m,results))

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--retry-failed",action="store_true")
    args=parser.parse_args()
    raw=(ROOT/"pilot-manifest.json").read_bytes()
    m=json.loads(raw)
    tasks=validate_manifest(m)
    installed={x["name"] for x in json.loads(worker.request(worker.OLLAMA+"/api/tags"))["models"]}
    if not {worker.TEXT,worker.VISION}<=installed:
        raise SystemExit("Required existing models missing; nothing downloaded.")
    out=ROOT/"pilot-results"/hashlib.sha256(raw).hexdigest()[:16]
    out.mkdir(parents=True,exist_ok=True)
    with (out/"pilot.lock").open("a+b") as lock:
        if os.name=="nt":
            import msvcrt
            lock.seek(0);lock.write(b"0");lock.flush();lock.seek(0)
            try:msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
            except OSError:raise SystemExit("Pilot already running")
        else:
            import fcntl
            try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except OSError:raise SystemExit("Pilot already running")
        results={}
        for t in tasks:
            p=out/("case-"+t["propertyId"]+".json")
            if p.exists():
                r=json.loads(p.read_bytes())
                if (r["propertyId"],r["fingerprint"])!=(t["propertyId"],t["fingerprint"]):
                    raise SystemExit("Existing report source mismatch")
                results[t["propertyId"]]=r
        refresh(m,results,out)
        print("[PILOT_REVIEW]",out/"pilot-review.html",flush=True)
        for i,t in enumerate(tasks,1):
            pid=t["propertyId"]
            if pid in results and not(args.retry_failed and results[pid]["status"]=="FAILED"):
                print("[SKIP]",i,pid,flush=True)
                continue
            print("[PILOT_START]",i,"/ 10",t["state"],pid,flush=True)
            r=run_case(t)
            save_json(out/("case-"+pid+".json"),r)
            results[pid]=r
            refresh(m,results,out)
            print("[PILOT_CASE]",i,r["status"],r["seconds"],r["error"] or "",flush=True)
        print("[PILOT_FINISHED]",dict(Counter(r["status"] for r in results.values())),flush=True)
        print("[PILOT_REVIEW]",out/"pilot-review.html",flush=True)

if __name__=="__main__":
    main()
