# CollabHome

A shared board for apartment hunting with roommates or a partner.

- **Share a link.** Anyone with it can view and contribute. They pick a name, no sign-up needed.
- **Add places** by address (manual form) or by listing link (autofill).
- **Autofill, then a person approves.** Imported places land in *Needs review*, with autofilled fields highlighted, until someone checks them and approves.
- **Stack-rank.** Everyone drags their own order in *My ranking*. *Group ranking* shows the average.
- **Thumbs up/down** per person, **star reviews** after viewings, **notes and comments**, and **extra info** fields (commute, laundry, landlord…).
- Updates show live across everyone's open tabs.

## Run it

```bash
npm install
npm start          # http://localhost:3000
npm test
```

Requires Node 22.13+ (uses the built-in `node:sqlite`). Data is stored in `data/collabhome.db`. Set `PORT` / `DB_FILE` to override.

To share with other people, deploy it somewhere with a persistent disk (Render, Railway or Fly.io all work) and send the board link.

## Importing listings

| Method | When to use |
|---|---|
| Paste a link | Sites that serve their page to servers. Reads schema.org JSON-LD, OpenGraph tags and page text. |
| 🔖 1-click bookmarklet | **Best for StreetEasy, Zillow, Apartments.com**, which block servers with bot checks. It runs in your own browser on the listing page and sends the details to the board. |
| Paste page text | Phones, or anywhere the bookmarklet isn't available. Select all on the listing, copy, paste. |

Fields filled: title, address, unit, neighborhood, price, beds, baths, sq ft, broker fee / no fee, available date, photo, description, amenities.
