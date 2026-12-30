# Parts Back

Every kit goes back complete.

Paste a tool's product page and Parts Back lists what belongs in the box, each line next to the sentence on the page that backs it. When the box comes back, two people count it on two phones at once and a second person confirms it before it goes back on the shelf.

Built for a shared workshop or makerspace that lends out tool kits: drills with two batteries, precision bit sets with 64 bits. The usual way the kit gets worse is quiet: a battery stays at home, a bit falls out, and the next person finds out.

**Live:** https://coo001.github.io/parts-back/

## How it works

1. **Build the list from the page.** A Convex action sends the URL to Firecrawl `/v2/scrape` and asks for two formats at once: JSON (`kitName`, `included[]` with `name`, `quantity` and a verbatim `quote`) and the page markdown. Every quote is then checked against the markdown:
   - `Quoted on page`: the quote is on the page word for word (after undoing markdown escapes and typographic quotes) and mentions the item.
   - `Words found on page`: the quote's words appear in order within a short stretch of the page.
   - `Name found on page`: no usable quote, but the item's name is on the page (image labels count).
   - `Quote doesn't name it` / `Not found on page`: left unticked.
   Nothing is saved until a person fixes names and numbers and presses **Save kit**. Tools themselves are usually not "included" on a product page, so they are offered as **Add the tool itself?** instead of being invented.
2. **Count a return.** Each kit has a link (`#/kit/<code>`) and a QR code. On a phone the page opens to the count: one tap on **Count a return**, then big +/- buttons per item. Every tap is a compare-and-set mutation: if someone else changed that count first, nothing is overwritten and the screen says who changed it.
3. **Second check.** The kit goes back on the shelf only when every count matches and the person confirming is not the only person who counted. Missing and extra parts are named, and every change is in the history.

## What is enforced on the server

| Rule | Where |
| --- | --- |
| Only public `http`/`https` pages; `localhost`, private IP ranges, IPv6 literals, `.local`/`.internal`, custom ports and login-in-URL are refused | `convex/lib/kit.ts` `checkUrl` |
| At most 3 Firecrawl calls per minute and 40 per UTC day, for all visitors together | `convex/extract.ts` `reserve` (a mutation, so racing requests are serialised) |
| A URL that was read before is reused, never paid for twice; a failed read isn't retried for 10 minutes | `convex/extract.ts` |
| Evidence labels are decided from the saved page result, not trusted from the browser | `convex/kits.ts` `create` |
| Same item changed on two phones at once: one wins, the other gets `conflict` | `convex/kits.ts` `setCount` |
| A change re-sent after a dropped connection is applied once (`opId`) | `convex/kits.ts` |
| Confirm needs all counts matching, the version the checker looked at, and a second person | `convex/kits.ts` `confirm` |

When a limit is hit or a page can't be read, the app switches to typing the list by hand.

## Limits (honest)

- No accounts. Initials are labels, not identity: one person can type two different sets of initials. Anyone with a kit link can count.
- The page check proves a quote is on the page, not that the page is right. Pages that only show contents as pictures give weaker evidence.
- Firecrawl fetches the page from its own servers; the URL rules above stop obvious internal targets but a public hostname that resolves to a private address is only checked by Firecrawl.
- Offline taps wait in the open page and are sent when the connection returns. Closing the page while offline loses them.
- The two example kits were built from real product pages on 2026-12-30 (saved responses in `convex/seedData.ts`); their counts are sample data.

## Run it

```bash
npm install
npx convex dev            # creates a deployment and writes VITE_CONVEX_URL to .env.local
npx convex env set FIRECRAWL_API_KEY <your key>
npx convex run seed:examples
npm run dev               # http://127.0.0.1:4321
```

Without `FIRECRAWL_API_KEY` the app still works: page reading says it isn't set up and you type the list.

- `npm test`: 9 unit tests (URL rules, limits, quote matching, normalisation, counting rules) and 17 Convex function tests with `convex-test` (conflicts, resend, second person, evidence, Firecrawl action with a stubbed `fetch`).
- `npm run typecheck`: TypeScript check of `convex/`.
- `npm run build`: static build with a relative base, so it works at `/` or under a sub-path. `docs/` holds a build for GitHub Pages (`/parts-back/`).

## Stack

Convex (schema, indexes, queries, mutations, actions, realtime subscriptions), Firecrawl `/v2/scrape`, Vite, lit-html, qrcode-generator. Fonts: Archivo and JetBrains Mono (SIL Open Font License).

## License

MIT
