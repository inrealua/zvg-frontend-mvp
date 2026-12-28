import unittest
from unittest.mock import patch
import worker
import pymupdf as fitz

class TestWorker(unittest.TestCase):
    def test_domain_allowlist(self):
        for bad in ["http://zvg-de.com/a","https://127.0.0.1/a","https://zvg-de.com.evil.example/a","https://user@zvg-de.com/a","https://zvg-de.com:444/a"]:
            with self.assertRaises(worker.WorkerError):worker.check_url(bad,{"zvg-de.com"})
        self.assertEqual(worker.check_url("/zvg-docs/test.pdf",{"zvg-de.com"}),"https://zvg-de.com/zvg-docs/test.pdf")
    def test_evidence(self):
        f={"category":"heating","quote":"Gasheizung vorhanden","de":"Gasheizung","ru":"Газовое отопление","en":"Gas heating"}
        self.assertEqual(len(worker.validated([f],"d1",1,"text","Gasheizung vorhanden.")),1)
        self.assertEqual(worker.validated([f],"d1",1,"text","Keine Angaben"),[])
    def test_scope_and_chunk(self):
        with self.assertRaises(worker.WorkerError):worker.verify_task({"version":worker.VERSION,"region":"sn"})
        s="abc def "*1500
        self.assertGreater(len(list(worker.chunks(s))),2)
    def test_pdf_and_photo(self):
        import hashlib,threading
        with fitz.open() as doc:
            p=doc.new_page();p.insert_text((20,40),"Gasheizung vorhanden. Das Gebaeude hat zwei Etagen und einen Keller.")
            pdf=doc.tobytes()
        pix=fitz.Pixmap(fitz.csRGB,fitz.IRect(0,0,1800,1200),False);pix.clear_with(255);png=pix.tobytes("png")
        task={"documents":[{"id":"d1"}],"photos":[{"id":"i1"}]}
        f={"category":"heating","quote":"Gasheizung vorhanden","de":"Gasheizung","ru":"Газовое отопление","en":"Gas heating"}
        v={"category":"visual","quote":None,"de":"Weiss","ru":"Белый цвет","en":"White"}
        with patch("worker.download",side_effect=[(pdf,hashlib.sha256(pdf).hexdigest()),(png,hashlib.sha256(png).hexdigest())]),patch("worker.ollama",side_effect=[[f],[v]]):
            r=worker.process(task,set(),threading.Event())
        self.assertEqual(len(r["findings"]),2)
        self.assertEqual(r["documents"][0]["pages"],1)
        self.assertFalse(r["truncated"])

if __name__=="__main__":unittest.main()
