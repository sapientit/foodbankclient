# Client open questions

Unresolved questions about this application's screens, interactions, or browser-side privacy
boundaries. The server's [`OPEN-QUESTIONS.md`](../foodbankserver/OPEN-QUESTIONS.md) holds domain,
data-retention, and API questions instead.

**Only Pete answers these.** An answer belongs in [`screenDetails.md`](./screenDetails.md) when it
settles a screen requirement, and the entry is then deleted in the same change. Never renumber or
reuse a question number: existing call sites and documents name these questions by number.

---

## Q40 — The accepted category hues cannot carry text; darker shades are standing in

`Status: open` · `Raised by: client` · `Blocks: nothing — a working palette is in place, this asks whether the substitution is right`

The redesign brief names three category colours: referrals `#D84C51`, stock `#0BA1DD`, and a
lighter sessions green `#2FAE7A`. White text on any of them is below 4.5:1, and each reads below
4.5:1 as text on white, so none can be a button fill, a control label, a meaningful icon or a
border — `test/tooling/button-styles.test.ts` enforces that bar, and a volunteer reads these
controls on a phone in a hall.

The build therefore uses a darker shade drawn from each hue for everything readable — referrals
`#c62828`, stock `#0f6f99`, sessions `#0f7a44` — and keeps the bright hues only for the faint page
washes and the dashboard's decorative background glyphs. One consequence: the "lighter" sessions
green is only visible in those decorative uses; the working session green (`#0f7a44`) is about as
dark as the old one, because a lighter green cannot hold white button text.

**Question for the design owner (via Pete):** is that split acceptable — bright hue for decoration
and washes, a darker drawn-from-it shade for anything a reader acts on — or should the palette be
reworked so the brand hues themselves meet contrast (which would mean darker brand hues than the
brief gives)? And is there anywhere the bright hue should appear that it currently does not?

**A:**

---

## Q52 — Master Data has no neutral colour of its own

`Status: open` · `Raised by: client` · `Blocks: nothing — Master Data reads in Sessions' green and
Stock's blue meanwhile, which is the bug this asks how to fix`

`screenDetails.md` (`#Menus`) settles that "Master Data equivalents are neutral," alongside sessions
green, referrals red and stock blue — but `app-shell.module.css` only ever defined the three brand
categories. There is no `master-data` block: nothing sets an active-tab colour for it, and nothing
sets its `--category-action` variable. Because of the cascade, the Master Data tab currently lights
up in Sessions' own green when it is the current page, and every button and link on a Master Data
screen — Approved referrers, Users, Christmas vouchers, Reasons for Crisis, Rule check, Stock
validation, Cloudflare statistics — falls through to the page's plain default blue, which sits close
enough to Stock's blue (`#0f6f99`) to be hard to tell apart there.

That Master Data should be neutral is already settled; which neutral is not. The other three
categories each carry a bright brand hue for decoration and washes and a darker, contrast-safe shade
drawn from it for anything read or acted on (`screenDetails.md`, `#Buttons and other controls`; Q40
covers how those shades were chosen). Master Data has no hue of its own to draw from — nothing in the
brief names one — so this needs a colour picked from scratch rather than darkened from something
already agreed.

**Question for the design owner (via Pete):** what should Master Data's neutral colour be — a
specific grey or charcoal, drawn from the same darker-shade convention as the other three categories
— for its active nav tab and its buttons, links and borders?

**A:**

---

## Q55 — Should the fuel list's "Include column headings" box start ticked?

`Status: open` · `Raised by: client` · `Blocks: nothing — it starts unticked meanwhile`

Pete asked for a tick box offering column headings on the fuel help list's copy
(`screenDetails.md`, `#Fuel help list`) without saying how it should start. It starts unticked and
resets on leaving the screen, on the guess that rows are normally added to the bottom of a running
spreadsheet, where a repeated heading row would be in the way. The guess is marked in
`fuel-help-list-screen.tsx`.

**Question for Pete:** should the box start unticked, as built, or ticked?

**A:**

---

## Q56 — Should Run a Session warn when a referral's preferences couldn't be resolved?

`Status: open` · `Raised by: client` · `Blocks: nothing — the parcel is created from the model parcel alone, silently, meanwhile`

**Not Sylvia Webb's actual cause — see below.** Raised while investigating her parcel on picklist 8
for the 2026-12-09 session, which came back with full model parcel contents but none of her stated
preferences. The production data later showed her referral shared the same, published `formId` as
every other referral on that session, which ruled this out: the real cause was a client-side
referral-staleness race, fixed directly (see `useReferrals`'s `staleTime` parameter and
`run-sessions-preference-config.test.tsx`, "reconciling a session revisited after a new referral
arrived").

This question survives that finding because it names a real, separate, still-open gap noticed along
the way: `resolvePickListBody` (`release-pick-list.logic.ts`) is built and tested
(`release-pick-list.logic.test.ts`, "resolves nothing for a referral with no known release") to fall
back to **no preference lines and no note** for a referral whose `formId` is `null`, or whose release
the bulk read did not return. That fallback is deliberate — the same "genuinely unknown legacy data"
case `referral-detail-screen` already shows — but nothing on `run-sessions-screen.tsx` tells the team
lead it happened for a given household. The parcel looks like an ordinary one; there is no count, no
banner, no asterisk on the pick number.

**Question for Pete:** when generating or reconciling a pick list, should the screen warn when one or
more referrals fell back to model-parcel-only because their release couldn't be resolved — and if so,
what should it say, and should it name the household or just give a count?

**A:**

---
