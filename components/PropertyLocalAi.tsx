import { publishedReport } from "@/lib/local-ai-server";
import { type Source, type Category } from "@/lib/local-ai-policy";
const labels={
 de:{title:"Lokale KI-Dokumentenanalyse",note:"Automatisch aus vorhandenen Unterlagen und ausgewählten Fotos abgeleitet. Ungeprüfte Hinweise; Originalunterlagen und Rechte selbst prüfen. Keine Marktwertschätzung.",page:"Seite",photo:"Foto",ocr:"OCR · prüfen",visual:"Sichtprüfung · prüfen",text:"Dokument · prüfen",building:"Gebäude / Grundriss",condition:"Zustand",heating:"Heizung",occupancy:"Nutzung / Vermietung",plot:"Grundstück",legal:"Rechtliche Hinweise",repair:"Sanierungshinweise"},
 ru:{title:"Локальный AI-анализ документов",note:"Автоматически составлено по имеющимся документам и выбранным фотографиям. Выводы не проверены: сверяйте оригиналы и права. Рыночная стоимость не оценивается.",page:"Страница",photo:"Фото",ocr:"OCR · проверить",visual:"Визуально · проверить",text:"Документ · проверить",building:"Здание / планировка",condition:"Состояние",heating:"Отопление",occupancy:"Использование / аренда",plot:"Участок",legal:"Юридические сведения",repair:"Необходимость ремонта"},
 en:{title:"Local AI document analysis",note:"Automatically derived from available documents and selected photos. Unverified observations; check original documents and rights. No market valuation.",page:"Page",photo:"Photo",ocr:"OCR · verify",visual:"Visual · verify",text:"Document · verify",building:"Building / layout",condition:"Condition",heating:"Heating",occupancy:"Use / tenancy",plot:"Plot",legal:"Legal information",repair:"Renovation observations"}
} as const;
export async function PropertyLocalAi({property,locale}:{property:Source;locale:"de"|"ru"|"en"}){
 const report=await publishedReport(property);
 if(!report?.findings.length)return null;
 const l=labels[locale];const categories=[...new Set(report.findings.map(f=>f.category))] as Category[];
 return <div className="info-section rich-object-section" id="local-ai-analysis">
  <h2>{l.title}</h2><p className="meta">{l.note}</p>
  {categories.map(c=><div key={c}><h3>{l[c]}</h3><ul>{report.findings.filter(f=>f.category===c).map((f,i)=>{
   const d=property.documents.find(x=>x.id===f.sourceId);
   return <li key={i}><p>{f[locale]}</p><small className="meta">{f.kind==="image"?l.photo:`${d?.filename??""} · ${l.page} ${f.page}`} · {l[f.kind==="image"?"visual":f.kind]}</small></li>;
  })}</ul></div>)}
 </div>;
}
