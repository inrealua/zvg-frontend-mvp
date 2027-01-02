# ZVG-DE — 10-object offline pilot

Five active published properties per region (Niedersachsen and Bayern); three with the known no-valuation field bridge and two with no previous analysis per region. Prefer actual Gutachten and vary PDF counts. Manifest is a read-only snapshot of live data, not a queue lease. The Windows pilot runs the exact same worker.process() as the new production worker. It uses only existing qwen3:8b and qwen2.5vl:7b in Ollama on localhost. No token, cloud AI, queue write, site deployment, or database write.

On the Ollama PC, leave Ollama running, do not launch another AI worker, then run:

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Run-Pilot.ps1

Requires Python 3 and internet access to existing site artifacts and, on first launch, the Python package index (PyMuPDF). Models are never fetched. PDFs and images are downloaded directly from the trusted site, and source hashes are verified where supplied. Scans are transcribed by the vision model; all PDF pages are processed, and up to six already-extracted gallery images are analysed. No independent market/bid/rental valuation; no raw PDF photo extraction feature. Reports may take considerable time depending on page counts and hardware. Per-page progress and elapsed time are printed.

The HTML path is printed as [PILOT_REVIEW] immediately; open it at any time and refresh after each completed case. It opens automatically at the end. Each case is checkpointed; a repeat run resumes unfinished cases. To retry only errors, pass -RetryFailed. Interrupted in-progress cases restart from the beginning. An empty/truncated report is flagged REVIEW_REQUIRED, errors FAILED. READY means processing completed, not independently verified.

Review the original PDFs at the linked page, photo sources, meaning of every observation, translations and any missing facts. Mark correct/error/unsure and add notes, then use the export button to generate pilot-manual-review.json. Save reviews before reload (file:// local storage is browser-dependent). summary.json contains counts, timings, errors and model calls; the individual case files contain full outputs. The pilot measures model quality, not API/queue integration. Reports and extracted quotes may contain confidential data; keep local and share only redacted material when needed.
