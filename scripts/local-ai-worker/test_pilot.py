import copy
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import pilot
import worker

def fixture():
    tasks=[]
    for region,state in (("ni","Niedersachsen"),("by","Bayern")):
        for i in range(5):
            pid=f"{region}-{i}"
            tasks.append({"version":worker.VERSION,"region":region,"state":state,"propertyId":pid,"canonicalId":pid,"cohort":"bridge" if i<3 else "none","fingerprint":"0"*64,"propertyUrl":"https://zvg-de.com/properties/"+pid,"title":"<script>alert(1)</script>","city":"Test","propertyType":"House","existing":{"analysisVersion":"zvg-luna.v84.typed-field-bridge.no-valuation" if i<3 else None},"documents":[{"id":"d","url":"https://zvg-de.com/test.pdf","sha256":"a"*64,"filename":"Gutachten.pdf","documentType":"GUTACHTEN"}],"photos":[]})
    return {"schema":pilot.SCHEMA,"tasks":tasks}

class TestPilot(unittest.TestCase):
    def test_strict_scope(self):
        manifest=fixture()
        self.assertEqual(len(pilot.validate_manifest(manifest)),10)
        for key,val in (("region","sn"),("state","Sachsen"),("cohort","protected")):
            broken=copy.deepcopy(manifest)
            broken["tasks"][0][key]=val
            with self.assertRaises((ValueError,worker.WorkerError)):pilot.validate_manifest(broken)
        broken=copy.deepcopy(manifest);broken["tasks"][0]["documents"][0]["url"]="https://example.com/doc.pdf"
        with self.assertRaises(worker.WorkerError):pilot.validate_manifest(broken)
    def test_report_and_resume_files(self):
        m=fixture();t=m["tasks"][0]
        rep={"documents":[{"id":"d","sha256":"a"*64,"pages":3}],"photos":[],"findings":[{"category":"heating","sourceId":"d","page":2,"kind":"text","quote":"Gasheizung vorhanden","de":"Gasheizung","ru":"Газовое отопление","en":"Gas heating"}],"truncated":False}
        with patch("worker.process",return_value=rep) as process,patch("worker.api",side_effect=AssertionError("API must never be called")):
            r=pilot.run_case(t)
            process.assert_called_once()
        self.assertEqual(r["status"],"READY")
        with tempfile.TemporaryDirectory() as d:
            out=Path(d);pilot.refresh(m,{t["propertyId"]:r},out)
            html=(out/"pilot-review.html").read_text()
            self.assertIn("test.pdf#page=2",html)
            self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;",html)
            self.assertNotIn("<script>alert(1)</script>",html)
            self.assertIn("Газовое отопление",html)
            self.assertIn("Скачать результаты ручной проверки",html)
            self.assertEqual(len(json.loads((out/"summary.json").read_text())["cases"]),10)
        with patch("worker.process",return_value={**rep,"findings":[]}):
            self.assertEqual(pilot.run_case(t)["status"],"REVIEW_REQUIRED")
        with patch("worker.process",side_effect=worker.WorkerError("artifact_hash_mismatch")):
            self.assertEqual(pilot.run_case(t)["error"],"artifact_hash_mismatch")

if __name__=="__main__":unittest.main()
