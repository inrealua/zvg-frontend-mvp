import copy
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import pymupdf as fitz
import pilot_v2 as v2
import worker
from test_pilot import fixture

F={"category":"heating","quote":"Gasheizung vorhanden","de":"Gasheizung","ru":"Газовое отопление","en":"Gas heating"}

class TestPilotV2(unittest.TestCase):
    def test_isolate_bad_elements(self):
        items=[F,{"category":"heating"},dict(F,category="heating|building"),dict(F,quote="Nicht im Text"),dict(F,sourceId="wrong")]
        findings,rejected=v2.validate_items(items,"d",1,"text","Gasheizung vorhanden.")
        self.assertEqual(len(findings),2)
        self.assertEqual(rejected,3)
        self.assertEqual(findings[1]["sourceId"],"d")
        self.assertEqual(len(v2.dedup(findings)),1)
        self.assertEqual(v2.parse('{"items":[]}'),[])
        with self.assertRaises(v2.ModelError):v2.parse('not json')
    def test_retries_preserve_prior_valid_findings(self):
        with tempfile.TemporaryDirectory() as d:
            c=v2.Client(11435,Path(d)/"errors.jsonl");c.metrics={"modelCalls":{},"modelSeconds":{},"discardedItems":0}
            with patch.object(c,"call",side_effect=[[F,{}],v2.ModelError("invalid_model_json")]):
                r=v2.model_unit(c,worker.TEXT,"prompt","d",1,"text",source="Gasheizung vorhanden.")
            self.assertEqual(r["status"],"PARTIAL");self.assertEqual(len(r["findings"]),1)
            self.assertEqual(c.metrics["discardedItems"],1)
            with patch.object(c,"call",side_effect=[[F,{}],[]]):
                r=v2.model_unit(c,worker.TEXT,"prompt","d",1,"text",source="Gasheizung vorhanden.")
            self.assertEqual(r["status"],"PARTIAL")
            with patch.object(c,"call",side_effect=[v2.ModelError("http_500","out of memory"),v2.ModelError("http_500","out of memory"),[F]]) as call,patch.object(c,"unload"),patch("pilot_v2.time.sleep"):
                r=v2.model_unit(c,worker.TEXT,"prompt","d",1,"text",source="Gasheizung vorhanden.")
            self.assertEqual(r["status"],"OK")
            self.assertEqual([x.kwargs["attempt"] for x in call.call_args_list],[0,1,2])
            self.assertEqual(c.mode[worker.TEXT],2)
            self.assertIn("out of memory",(Path(d)/"errors.jsonl").read_text())
    def test_real_pdf_checkpoint_resume(self):
        t=fixture()["tasks"][0]
        with fitz.open() as pdf:
            for i in range(3):
                p=pdf.new_page();p.insert_text((20,40),"Gasheizung vorhanden. Das Gebaeude hat zwei Etagen und einen Keller.")
            data=pdf.tobytes()
        digest=hashlib.sha256(data).hexdigest();t["documents"][0]["sha256"]=digest
        s=v2.empty_state(t)
        with tempfile.TemporaryDirectory() as d:
            c=v2.Client(11435,Path(d)/"errors.jsonl")
            saves=[]
            def save():saves.append(copy.deepcopy(s))
            good={"findings":v2.validate_items([F],"d",1,"text","Gasheizung vorhanden")[0],"status":"OK","errors":[]}
            with patch("worker.download",return_value=(data,digest)),patch("pilot_v2.model_unit",side_effect=[good,KeyboardInterrupt]):
                with self.assertRaises(KeyboardInterrupt):v2.process_case(t,s,c,save)
            self.assertIn("d:1",s["units"]);self.assertNotIn("d:2",s["units"])
            self.assertFalse(s["finished"])
            self.assertEqual(v2.report_state(t,s)["status"],"PROCESSING")
            with patch("worker.download",return_value=(data,digest)),patch("pilot_v2.model_unit",side_effect=[{"status":"FAILED","findings":[],"errors":["http_500"]},dict(good,findings=v2.validate_items([F],"d",3,"text","Gasheizung vorhanden")[0])]) as model:
                v2.process_case(t,s,c,save)
            self.assertEqual(model.call_count,2);r=v2.report_state(t,s)
            self.assertEqual(r["status"],"REVIEW_REQUIRED")
            self.assertEqual(r["coverage"]["pagesOK"],2)
            self.assertEqual(r["coverage"]["pagesFailed"],1)
            self.assertEqual(len(r["report"]["findings"]),2)
            with patch("worker.download",return_value=(data,digest)),patch("pilot_v2.model_unit",return_value={"status":"OK","findings":v2.validate_items([F],"d",2,"text","Gasheizung vorhanden")[0],"errors":[]}) as model:
                v2.process_case(t,s,c,save,retry=True)
            self.assertEqual(model.call_count,1)
            r=v2.report_state(t,s);self.assertEqual(r["status"],"READY")
            self.assertEqual(len(r["report"]["findings"]),3)
            html=v2.render_report(fixture(),{t["propertyId"]:r})
            self.assertIn("страницы без ошибок 3/3",html)
            self.assertIn("test.pdf#page=2",html)
    def test_schema_and_cpu_payload(self):
        with tempfile.TemporaryDirectory() as d:
            c=v2.Client(11435,Path(d)/"errors.jsonl");c.metrics={"modelCalls":{},"modelSeconds":{},"discardedItems":0}
            with patch.object(c,"request",return_value={"message":{"content":'{"items":[]}'}}) as req:
                c.call(worker.TEXT,"prompt",attempt=2)
            payload=req.call_args.args[1]
            self.assertEqual(payload["options"]["num_gpu"],0)
            self.assertIn("enum",payload["format"]["properties"]["items"]["items"]["properties"]["category"])
            self.assertEqual(c.metrics["modelCalls"][worker.TEXT],1)

if __name__=="__main__":unittest.main()
