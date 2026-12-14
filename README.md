# CollabHome

A shared board for apartment hunting with roommates or a partner.

- **Share a link.** Anyone with it can view and contribute. They pick a name, no sign-up needed.
- **Add places** by address (manual form) or by listing link (autofill).
- **Autofill, then a person approves.** Imported places land in *Needs review*, with autofilled fields highlighted, until someone checks them and approves.
- **Best-match ranking.** A place everyone 👍 becomes a **Match** and jumps to the top. Set shared **criteria** (price, size, dogs allowed, laundry…) with weights and must-haves; places failing a must-have sink to the bottom. The rest sort by half criteria fit, half group opinion (thumbs plus everyone's drag order).
- **One ranked list.** Flip through each place's photos right on its card.
- **Your own fields** (text, number, yes/no, link, date) shared across every place, e.g. Commute, Laundry, Broker contact. Add them from any place's ✎ Edit details.
- **👍 / 😐 / 👎** per person, **notes**, **star reviews**, and **extra info** fields.
- **Photos:** paste (⌘V), drag in, or pick from your camera roll. Resized in the browser and stored in Postgres. The 1-click import also grabs the listing's own photos.
- **Status & tours:** Interested → Tour requested → Tour scheduled (date/time + note) → Toured → Applied → Lease signed / Passed. Upcoming tours are pinned at the top.
- Open tabs pick up each other's changes within a few seconds.

## Deploy on Vercel

1. In the Vercel project, open **Storage → Create Database → Neon (Postgres)** and connect it to this project. That adds `DATABASE_URL`.
2. Optional, for reading screenshots: add `ANTHROPIC_API_KEY` under **Settings → Environment Variables**. Without it, a screenshot is still saved as the place's photo and you type the details.
3. Redeploy. Tables are created automatically on first request.

Every board lives at `/b/<id>`; that link is the only key to it, so anyone with the link can view and edit.

## Run locally

```bash
npm install
npm start          # http://localhost:3000, embedded Postgres in ./data/pglite
npm test
```

Set `DATABASE_URL` to use a real Postgres instead.

## Importing listings

| Method | When to use |
|---|---|
| Paste a link | Sites that serve their page to servers. Reads schema.org JSON-LD, OpenGraph tags and page text. |
| 🔖 1-click bookmarklet | **Best for StreetEasy, Zillow, Apartments.com**, which block servers with bot checks. It runs in your own browser on the listing page and sends the details to the board. |
| Paste page text | When a site blocks the link (Apartments.com, StreetEasy, Zillow usually do). On the listing press ⌘A, ⌘C and paste into the same Add box. |
| Drop a screenshot | Works on a phone and for any site, text thread or PDF. Claude reads the details and the screenshot becomes the place's photo. Needs `ANTHROPIC_API_KEY`. |

Fields filled: title, address, unit, neighborhood, price, beds, baths, sq ft, broker fee / no fee, available date, photo, description, amenities.
