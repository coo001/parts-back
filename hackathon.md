# Hackathon log

- **Project:** Parts Back
- **Event:** Build Break
- **What it does:** Turns a tool's product page into a box contents list backed by quotes from that page, then lets two people count a returned kit on two phones in real time before a second person puts it back on the shelf.
- **Live app:** https://coo001.github.io/parts-back/
- **Repo:** https://github.com/coo001/parts-back
- **Frontend:** GitHub Pages (`docs/` on main), https://coo001.github.io/parts-back/
- **Convex deployment:** https://polite-goose-652.convex.cloud
- **Components:** none
- **Partner stack:** convex, firecrawl
- **Convex features:** schema, indexes, queries, mutations, actions, internal functions, realtime queries
- **Auth:** none
- **AI models:** none
- **Started:** 2026-12-30T05:45:59Z
- **Last updated:** 2026-12-30T08:16:38Z

## Partner evidence

- **Convex:** schema, indexed queries, compare-and-set mutations, an action that calls Firecrawl, live subscriptions in the browser (`convex/schema.ts`, `convex/kits.ts`, `convex/extract.ts`, `src/main.js`)
- **Firecrawl:** `/v2/scrape` with JSON + markdown formats reads a product page into an included-items list with quotes, called only from a Convex action (`convex/extract.ts`)

## Log

### 2026-12-30 - working tree
Started as a single-kit return checklist that stored counts in the browser: expected vs returned counts, a blocked "complete" action while anything is missing, checker initials and a change trail.

### 2026-12-30 - working tree
Moved the counting rules into Convex functions: compare-and-set counts so two people editing the same item can't overwrite each other, an opId on every change so a resend is applied once, and a confirm step that needs matching counts, the version the checker saw and a second person. Tested with convex-test (`convex/kits.ts`, `convex/schema.ts`).

### 2026-12-30 - working tree
Rebuilt around real product pages. A Convex action sends the URL to Firecrawl `/v2/scrape` (JSON + markdown), normalises the items and checks every quote against the page text; people edit and save the list. Added kit links with QR codes, a shelf with ready / counting / missing states, two example kits from saved Firecrawl responses, URL rules that refuse private addresses, and a 3-per-minute / 40-per-day Firecrawl cap kept in a Convex table with reuse of saved results. Checked on the dev deployment with two headless browsers: live sync, same-item conflict, second-person rule, reload, and an offline change that arrives once after reconnecting. Convex features: schema, indexes, queries, mutations, actions, internal functions (`convex/extract.ts`, `convex/kits.ts`, `convex/lib/kit.ts`, `src/main.js`).
