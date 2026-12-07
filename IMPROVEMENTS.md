# CastSD improvement plan

CastSD is a static South Dakota fishing companion. It maps a curated set of public waters, keeps a species field notebook with GFP limits, and matches a fish from marks you tap. Photos, notes, saved waters, and the catch log stay on the device. There is no account.

This list is ordered by value for someone actually using the app on the water. Effort is scope, not a schedule: **S** is a contained change, **M** crosses a few screens or needs care with the field data, **L** is a new dataset or a new system. Items marked **Done** shipped in this pass. **Proposed** items are left on purpose.

Waters and limits are still a field set, not the full GFP inventory. Seasons in “Prime now” restate the notebook’s season lines. They are not the legal season.

## Done

### Bugs and broken behavior

1. **The phone map scrolled under the tab bar.** On a phone the map’s minimum height plus the lake list plus the header and tabs was taller than the screen, so the first lake was clipped and the page scrolled while the list also scrolled inside itself. The app now fills the screen: the map and the list split it, and only the list scrolls. On a short, narrow phone the map gets shorter so a lake card still shows. **S. Done.**
2. **A field card did not trap the keyboard.** Focus stayed on the lake behind the card, so Tab walked through the map and the list you could not see. The card is now a dialog, the rest of the app is inert while it is open, and focus moves to Back and returns when you close it. Escape still closes it. **S. Done.**
3. **“Show on map” could leave the site.** Opening a shared `#water-…` link and then tapping Show on map called the browser Back button, which can exit CastSD. Panel history is tracked, and a link you landed on closes in place. **S. Done.**
4. **The photo tools disagreed with the copy.** “For your reference” showed before any photo. Choosing a new photo leaked the previous image URL. The `capture` hint sent some phones straight to the camera even though the text says camera or library. The note waits for a photo, old preview URLs are released, drag-and-drop works, and the system picker offers camera or library. **S. Done.**
5. **Location often failed indoors.** The first try demanded high accuracy and gave up on timeout. It now retries once with a coarser fix. **S. Done.**
6. **Map credit collided with the zoom buttons** and the OpenStreetMap credit was not a link. Credit sits on the lower left, zoom on the lower right, and the credit links to the OpenStreetMap copyright page. If tiles fail, the list still works and the map says so. **S. Done.**
7. **The identifier treated disagreeing marks as a normal match.** Forked tail plus rounded tail, or both dorsal-fin patterns, still produced “Most likely.” Contradictions are named, confidence drops, and an empty match no longer pretends there is a winner. **S. Done.**
8. **Search updated the list and left the map where it was.** A search or filter now frames the matching waters. Clearing everything returns to the Mitchell view, or to you if location is on. **S. Done.**
9. **Small gold labels failed contrast** on the cream page (about 3.2:1). The label color is darker bronze, about 5.9:1. Inactive tabs and the tagline are lighter so they clear the same bar. **S. Done.**

### Using it on the water

10. **Species and waters point at each other.** A lake’s fish are buttons, and a species lists the waters in this guide. “Waters with this fish” filters the map. **M. Done.**
11. **Save a water.** A star on the card and on the field card, stored on the device, with a Saved filter. **S. Done.**
12. **A private note on each water.** Ramp, wind, what worked. It stays in local storage. **S. Done.**
13. **Share a lake or a species, and copy coordinates.** Share uses the system sheet when the phone has one, and copies the link otherwise. **S. Done.**
14. **Weather without an API key.** Each water links to the National Weather Service point forecast for that lat/long. **S. Done.**
15. **Sunrise and sunset for that water, today.** Calculated in the browser from the NOAA solar equations, shown in Central or Mountain time based on longitude. Checked against published times (Lake Mitchell on the June solstice, and Lake Oahe on 7 Dec 2026, within about a minute). Labeled as a calculation, not a forecast. **M. Done.**
16. **Catch log.** Date, water, species, kept or released, and a note. Newest first, two taps to delete, copy as plain text. Nothing is uploaded. **M. Done.**
17. **Backup file.** Download saved waters, notes, the log, and the low-light setting as JSON, or restore them. Unknown ids in a file are dropped. **S. Done.**
18. **Prime now.** Filters waters and species using the months already implied by each season line. The control says it is notebook timing, not the regulation. Species whose notes only say “open year-round,” and paddlefish’s short season, are not given guessed months. **M. Done.**
19. **Sort** by guide order, name, size, or nearest after you share location. **S. Done.**
20. **Clear search, clear filters, clear marks.** Slash focuses search. Enter opens the only match. **S. Done.**
21. **Daily limit on each species card.** White bass shows “No daily limit.” Paddlefish stays a permit note inside the card. **S. Done.**
22. **Low light.** An About switch for dawn and night. The cream page and the dark header stay recognizable. The choice is remembered. **M. Done.**
23. **Offline pill, and the header “Field guide” opens the guide.** Map tiles still need a connection. The guide, identifier, saved waters, notes, and log do not. **S. Done.**
24. **This visit is remembered** in session storage: tab, filters, marks, and the last location fix. Favorites, notes, the log, and low light use local storage. **S. Done.**
25. **Handbook links open in a new tab** so the field card is still there when you come back. The log reminds you to check the limit before you keep a fish. **S. Done.**

### Phone, accessibility, speed, and the installable app

26. **Safe areas.** The header, tab bar, and field card pad for a notch and the home indicator when CastSD is opened from the home screen. **S. Done.**
27. **Larger map controls.** Zoom buttons and the popup close control are easier to hit. Lake cards, chips, and the main buttons stay at least 44px. **S. Done.**
28. **Five tabs fit at 320px wide**, including Log. The search placeholder no longer runs off the edge of a narrow phone. **S. Done.**
29. **Keyboard and screen-reader basics.** Visible focus, a skip link, one heading per screen, the map labeled as a region, result counts announced, and map animation turned off when the system asks for reduced motion. **M. Done.**
30. **Markers are not rebuilt** when a star or a note changes but the lakes on the map have not. Map tiles are preconnected. Scripts use `defer`. **S. Done.**
31. **The page can be described and shared.** Description, canonical URL, Open Graph tags, Apple web-app tags, and a small WebApplication description. The manifest has an id, scope, language, and categories. Icons are marked `any` only, so Android does not crop the mark as a maskable icon. **S. Done.**
32. **Service worker cache is `castsd-v5`** and includes `logic.js`. App code is still network-first, so a refresh picks up fixes. **S. Done.**
33. **Pure logic lives in `logic.js` and is tested** with `node --test test/logic.test.js`: distance, filters, contradictory marks, sunrise and sunset, prime months, and backup cleanup. No build step and no new services. **M. Done.**

## Proposed

These need a data project, a design choice, or a service. They are not in this pass.

1. **The rest of the public waters.** Seventeen waters is a field set. A useful next step is more GFP public-fishing waters, each with a source, coordinates checked the way the Mitchell-area lakes were, and a named species only when the guide names it. **L. Proposed.**
2. **Drawings for the field marks.** The identifier is stronger if each mark sits next to a simple original drawing. Stock fish photos bring licensing problems. **M. Proposed.**
3. **A real reading of the photo.** The honest next step is an on-device model, not a paid identification API. Until that exists, the matcher should keep saying it does not read the photo. **L. Proposed.**
4. **Lake levels, drawdowns, and stocking.** Anglers ask this first. It needs a source that is allowed to be republished and that someone updates. Linking out is safer than copying a number that goes stale. **L. Proposed.**
5. **Offline map tiles for a trip with no service.** Bulk-saving OpenStreetMap tiles is heavy and easy to do in a way their tile policy does not allow. A bounded, attributed pack for the waters in the guide would be its own project. **L. Proposed.**
6. **Moon phase on the field card.** It can be calculated locally, next to sunrise. It was left off so the card would not get longer. **S. Proposed.**
7. **Edit a log entry, and a kept-fish tally against the daily limit.** Add, delete, and copy are in. Editing, and a gentle “that is more than the daily limit” check, should stay labeled as a notebook check against the handbook. **M. Proposed.**
8. **A maskable home-screen icon** with padding inside the safe circle, separate from the current rounded icon. **S. Proposed.**
9. **A real URL per water** (`/waters/oahe`) so a shared lake is a page search engines can read. Today the share link is a hash on one page. **M. Proposed.**
10. **White crappie on waters.** The guide has the species, and no water lists it, because the public-waters notes often say only “crappie.” Do not guess black versus white without a source. **S, once a source is chosen. Proposed.**
