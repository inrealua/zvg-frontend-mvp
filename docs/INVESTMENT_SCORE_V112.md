# ZVG-DE V112.1 — deterministic scoring (DE/EN/RU public UI)
The site computes ratings from the existing V101 verified market ranges and fact/risk JSON, without mutating production data, changing Prisma schema, or submitting additional Luna jobs. Old scores remain historical database fields; the detail page no longer displays them as its main rating. Admin monitor shows V112 counts for the default scenario independently of historical V111 counts.

## Inputs and provenance
- Only LUNA_WEB_SEARCH / V101 market ranges with exactly matching valuationBasis.calculatedRange are used. Court valuation is never a substitute. Retained prior basis is accepted only when the numeric range matches.
- Default bid: supported stored reasonable bid not exceeding the stored maximum; otherwise saved hypothetical purchase cost, clearly labeled; otherwise blank. No implied minimum bid.
- Acquisition: stored acquisition / stored hypothetical purchase (rounded to six decimal places in percentage points), scaled with entered bid; approximation, not a jurisdiction-specific tax calculation.
- Renovation, clearance, reserve, annual owner expenses, vacancy, selling expenses: explicitly sourced prior model assumptions or user inputs. Blank is unknown; explicit zero is allowed. Selecting standard renovation uses the stored standard cost and afterStandard range. As-is uses the quick-sale range; no uplift is invented. Rent remains the stored market rent in either exit scenario.
- A user changes scenario locally in the browser; it is not stored, sent to Luna, or confused with the default site rating. Confidence is low for manual scenarios.
- Missing market/risk components block a numerical total; missing costs do not become zero. An empty risk list is not proof of no risks. All risk records must have recognizable severity and status; potential severity of VERIFY/UNKNOWN items is used conservatively, with low confidence.

## Exact scoring
All five factors are clamped to 0..1. Each weighted contribution is rounded to a tenth of a point. The final score is rounded to the nearest integer.
- 35 points: conservative downside return = (lower exit proceeds − total investment − selling costs) / total investment. Linear from 0% to 35%.
- 25 points: rental strategy uses net property yield (0% to 12%, pre-financing and pre-tax); resale strategy uses base resale return (0% to 40%, not annualized).
- 15 points legal, 15 points technical: worst assessed severity multiplier: low=1, medium=.6, high=.2, critical=0.
- 10 points liquidity proxy: quick-sale base / as-is base, linear from 60% to 95%. This is a market-discount proxy, not verified days on market.
- Property Score = sum of legal, technical, liquidity /40 ×100. Independent of bid.
- Investment Score is capped at 39 if critical risk, negative low-scenario resale profit or exceeding the stored supported maximum bid; it is a heuristic model, not an authorization to bid.
- Confidence is separate: input coverage counts the applicable model input gates; medium requires complete inputs, MEDIUM V101 market confidence, no UNKNOWN/VERIFY risk status, no manual change. Otherwise low. It is not a probability.
- Total investment = bid + scaled acquisition + renovation + clearance + reserve. Net rent = 12 × cold rent × (1 − vacancy/100) − annual owner costs. Profit = exit − total investment − selling costs. Finance, holding period and income taxes excluded; figures are conditional.

Scoring weights and thresholds are product-policy choices, not empirically calibrated investment probabilities. Version changes require explicit review and tests. Both the score and all contributing points are shown, including safety caps. Legacy bid recommendations and saved research remain labeled historical.

## Verification
Run on Node 22.18+ / Node 24:
```
node --test tests/investment-score-v112.test.mjs
npm run build
```
No database migration or Windows installer is needed for this website-only release. The source branch must be built and deployed via the existing VPS procedure. Validate the public card, three locales, manual input calculation, administrator-only monitor, and preservation of existing media/auth/local deployment patches.
