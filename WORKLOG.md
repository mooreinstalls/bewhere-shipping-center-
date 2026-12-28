# Work log

For reference only. One line per change, from the saved changes on GitHub.
Times are Eastern (UTC−5). Time spent outside these saves (planning, testing,
your setup in Render / Shippo / Anthropic) is not shown.

| Date | Time (ET) | Change |
|---|---|---|
| 2026-12-09 | 9:17 PM | First full version: login, order reading, packing, Shippo rates/labels, quotes, history, settings |
| 2026-12-09 | 9:48 PM | One-time admin password setup page |
| 2026-12-09 | 10:14 PM | Redesign for office staff (Windows, Mac, iPhone) |
| 2026-12-09 | 10:17 PM | Read BeWhere order PDFs without AI; clearer AI key errors |
| 2026-12-09 | 10:34 PM | Allow Shippo's own UPS/FedEx accounts for rates |
| 2026-12-09 | 10:38 PM | Drafts folder (auto-save); retry when UPS/FedEx are busy |
| 2026-12-09 | 10:40 PM | Added this work log |
| 2026-12-09 | 10:47 PM | Delete buttons: shipment in progress, each draft (Home and Drafts), all drafts, failed label attempts |
| 2026-12-09 | 10:49 PM | Minimum password length lowered from 12 to 5 characters |
| 2026-12-09 | 10:58 PM | Download label button; file named "<order #> - label" (else company, else contact name) |
| 2026-12-09 | 11:00 PM | Reship button (History, Home, after buying): copies address, devices and boxes into a new shipment |
| 2026-12-09 | 11:05 PM | "Delayed in transit" status (hourly tracking check, Home + History); arrival day on every rate and quote |
| 2026-12-09 | 11:05 PM | Customers address book (auto-saved on purchase, add/edit/delete, pick on Ship screen) |
| 2026-12-09 | 11:05 PM | Ship-from choice per shipment: BeWhere default, Douglassville, or any other address |
| 2026-12-09 | 11:08 PM | Changing device quantities re-picks box sizes and weights automatically |
| 2026-12-09 | 11:11 PM | Home dashboard boxes for In transit and Delayed (click to open History filtered) |
| 2026-12-09 | 11:16 PM | One "Open label to print" and one "Download label" button per shipment; multi-box labels merged into one PDF |
| 2026-12-10 | 12:06 AM | Packages are suggested automatically as soon as devices are entered or an order is read |
| 2026-12-10 | 12:09 AM | Label file name no longer adds "(2 boxes)" |
| 2026-12-10 | 10:39 PM | Staff sign in with name + 4-digit PIN (last 4 of cell); admins keep username + password; PIN lockouts |
| 2026-12-10 | 10:41 PM | New look matching BeWhere SOMS: light blue sidebar, purple accent, soft tiles, name badge (logo unchanged) |
| 2026-12-10 | 10:44 PM | Automatic tracking checks reduced from hourly to once a day (Shippo charges 2¢ per check); Shippo costs added to README |
| 2026-12-10 | 11:28 PM | Each rate shows which carrier account it comes from (yours vs Shippo's); also in Summary and History |
| 2026-12-11 | 12:32 AM | Carrier accounts use their Shippo titles as names, and an admin can type a name per account in Settings. Drafts now keep the ship-from choice. |
| 2026-12-11 | 2:10 PM | Rates list has All / UPS / FedEx buttons to show one carrier; remembers the last choice |
| 2026-12-11 | 6:07 PM | Fix: UPS label showed Douglassville in the top-left. The return address now matches the ship-from (Conshohocken by default) |
| 2026-12-15 | 9:15 AM | History, Quotes and Home lists show the company name first (contact in grey); contact name only when there is no company |
| 2026-12-15 | 9:18 AM | Tracking shows plain words ("In transit", "Label created, not scanned yet") and when it was last checked; Track updates the line; unscanned labels re-checked every 4 h; optional free Shippo webhook for live updates |
| 2026-12-15 | 10:31 AM | Order intake reads Excel (.xlsx) and CSV files by drag-and-drop or Add files; old .xls asks to re-save as .xlsx |
| 2026-12-15 | 10:48 AM | Reads the AT&T Fleet Management (AFM) Order Sheet: ship-to block + Asset Order devices; hidden tabs skipped; "Company - Attn: Name" split; BeSol+ First Net = BeSol+ |
| 2026-12-15 | 10:56 AM | Fix: render.yaml forced SHIPPO_REQUIRE_TEST=true, which blocked the live key after the last deploy; now "false" |
| 2026-12-15 | 10:56 AM | New Device list tab (own module): portal device export → "WO# - Devices.xlsx" with ID, Serial Number, SIM (+ External Serial Number only when filled) |
| 2026-12-15 | 10:57 AM | Quotes: tick several (or Select all) and Delete selected |
| 2026-12-15 | 11:02 AM | Device list button on New shipment: attach the portal export to the order (saved with drafts, quotes and the label); History: Devices (n) download or Add device list after buying |
| 2026-12-15 | 11:05 AM | Device list file name uses the Order # (no separate work order box on the shipment) |
| 2026-12-15 | 11:11 AM | Order # box in the shipment's Device list panel (same value as Ship to's Order #) |
| 2026-12-15 | 1:01 PM | Fix: label purchase failed (ship-from phone empty). App now checks the shipper phone before rates/purchase with a clear message; phone marked required in Settings and Other address; re-rating picks up a phone added in Settings |
| 2026-12-15 | 1:23 PM | History: Show device list (table under the buttons) and Download device list, replacing Devices (n) |
| 2026-12-15 | 2:33 PM | Device list Order # box wider; Device list tab uses the open shipment's Order #; Read order keeps a typed Order #; email no longer auto-filled (orders, saved customers) |
| 2026-12-15 | 10:09 PM | Device list tab: shipment Order # filled in as real text (not a grey hint); Start over clears it; Enter in the box does nothing |
| 2026-12-15 | 10:24 PM | Device list: removed the grey "e.g. 131" hint from the Order # box |
| 2026-12-15 | 11:17 PM | Fix: old order stayed on New shipment after buying. Menu New shipment now clears it; typing or Read order on a finished page drops the old rates/label card and saves a new draft |
| 2026-12-16 | 10:33 AM | Home totals fixed: labels today / last 7 days / postage this month now count by when the label was bought (not when the quote was made), over all records instead of only the newest 100. Existing labels back-filled from their purchase time. |
| 2026-12-17 | 12:06 AM | Rates: ship date picker (today up to 14 days ahead; rates, arrival dates and the label use that day; changing it re-quotes) and Sort: Cheapest / Quickest delivery (remembered). |
| 2026-12-17 | 12:25 AM | Compare rates now checks the Ship to address with the carrier first; if it fails or a different address is suggested, shows Use suggestion / Keep my address before any prices. Case/ZIP+4-only differences no longer count as a suggestion. |
| 2026-12-17 | 12:43 AM | Customers: Shipping history (n) button shows that customer's labels with the same buttons as History (print, download, device list, track, reship, return, void). Companies match by company name; people by name + address. |
| 2026-12-17 | — | New RMAs tab (own module): steps Received → Inspecting → Sent to BeWhere support → With Ivan (optional) → Closed with dates; scan serials (one or many); result per device; Copy report for support; return label / ship to customer from an RMA; Start RMA from History; CSV export |
| 2026-12-17 | — | RMAs: Print issue label (4×6 PDF listing each device's serial, result and finding, to put in the box), or one label per device |
| 2026-12-17 | — | Customs for shipments to Canada / other countries: Customs card on New shipment filled from new device customs fields in Settings → Devices; Shippo customs declaration; Open customs invoice; RMA “Ship these devices…”. RMA side step renamed from Titan to Ivan |
| 2026-12-17 | — | RMAs: ship several in one box (batch number, combined issue labels), priority Urgent / Normal / Can wait |
| 2026-12-17 | — | RMAs: paste BeWhere's email to fill serials, tracking and arrival day; request kept on the RMA; results Repairable / Damaged |
| 2026-12-17 | 12:50 AM | Settings (admin): Clear test labels & quotes button deletes everything made with the Shippo TEST key; live labels, customers and drafts untouched. Live-postage switch remembers that a test label passed. |
| 2026-12-17 | 12:52 AM | Delays now count from the carrier's first scan (pickup), not from when the label was made; labels not scanned yet show "Label made · not picked up yet" and are never delayed. Clear delay button on delayed labels (Home, History, customer history). |
| 2026-12-17 | — | RMAs made more direct: 4 steps (Received → Inspected → Sent to BeWhere → Closed) with one next-step button; Not arrived yet and Ivan helping are tags; RMA / case # required and never auto-numbered (case # read from BeWhere's email); older RMAs converted; error messages from the server now show instead of “Server error” |
| 2026-12-17 | — | RMAs: Received date editable (Details → Received); New RMA's Received follows Opened; future dates refused; change logged |
| 2026-12-17 | — | RMAs: tap the Received step to change its date; "Received on" date sits beside the steps |
| 2026-12-17 | 1:11 PM | Ship date moved to the top-right corner of the Rates card, smaller. |
| 2026-12-18 | 11:57 AM | Service fee: $3 per package added on top of postage (rates, quotes, buy confirm, label card, History, summary); fixed at purchase; Home shows Service fees this month; amount set in Settings. Shippo is still charged postage only. |
| 2026-12-20 | — | Device list tab: Customer name (remembered, starts as Ford) in the file name; lists saved with Order # and customer, searchable by serial / ID / SIM |
| 2026-12-20 | — | Device list: customer name no longer in the file name; Ford customer box on each list, with a Ford / Not Ford filter |
| 2026-12-20 | — | Serial prefixes in Settings (BSPAC = BeSol+, BSPFC = BeSol+ FirstNet): RMA scans fill in the device; Device list shows and counts types, flags unknown prefixes |
| 2026-12-20 | — | Serial prefixes: BTPAC, BTPFC, BTWAC, BTWAG, BTWFC, BSPAC422 (Costco Cat Biz 1) added |
| 2026-12-20 | — | Serial prefix BTPAG = BeTen+ Cat 1 Biz |
| 2026-12-20 | — | 3D packing view on every package: turnable box with devices in place, layer-by-layer steps |
| 2026-12-20 | — | 3D packing: logo up where possible, each type in its own rows, a few on their side when needed; logo bar drawn; drawing order fixed |
| 2026-12-20 | — | BeWired+ device added (6 × 4.5 × 2.25 in, 0.75 lb), also to the existing database once |
| 2026-12-21 | — | Device list: change a saved list (add from another export, add one device by typing/scanning, remove devices), then Save; start a list by typing |
| 2026-12-21 | — | Device list tab merged into History: no-label lists (Ford, freight) listed with labels, + Device list (no label), No label / Ford filters, serial search across both |
| 2026-12-21 | — | History: change or add the device list saved with a label (same editor); Delete on voided labels |
| 2026-12-21 | — | Device log: locked, permanent record of every device change (added/removed/new list/deleted/label bought/voided/deleted); History “Device log” view with search; Change log per list |
| 2026-12-21 | — | New shipment device list: add-from-export / add-one-device tools removed (kept in History) |
| 2026-12-21 | — | History device list editor: add/remove tools hidden behind an Edit devices button |
| 2026-12-21 | — | History cleanup: one search + filter bar (All / In transit / Delayed / No label / Device log), grouped by day, each row 2–3 main buttons and a More menu for the rest |
| 2026-12-21 | — | New shipment cleanup: sticky step bar (tap to jump, ticks when done), shorter help text, smaller file drop, Ship from + Ship date on one row, quieter delete buttons |
| 2026-12-22 | — | Poly bag 13×11×2 package option (+ Poly bag, and a Poly bag button on each package) on New shipment and Packing |
| 2026-12-22 | — | Calculator suggests the poly bag first when devices fit (not in Regular boxes / Factory cartons modes) |
| 2026-12-23 | — | RMA: Fill in from email fills the customer (email lines/address, the label or device list the serial shipped on, saved customer) |
| 2026-12-23 | — | RMA email reader handles forwarded threads: case # from subject, arrival dated from the message that said it, end customer from the signature block + its sender, links/URLs ignored, What BeWhere asked = just that message |
| 2026-12-23 | — | RMAs simplified: email-first New RMA, 3 blocks + More, one date, Save · next step / Save / More menu; filter bar and short rows in the list |
| 2026-12-23 | — | Issue label: CASE / RMA # before the number (long numbers shrink to fit), also in the footer |
| 2026-12-23 | — | RMA: email serials offered not added; photos per device (+ Photo, stored with the RMA); Log section with your own dated lines and quick picks |
| 2026-12-23 | — | RMA: devices export to Excel, file named CASE# - Devices.xlsx (ID/SIM from the device list it shipped with) |
| 2026-12-28 | 3:53 PM | New shipment: Order file preview under Summary (photos and PDFs as soon as they're added, spreadsheets as a table after Read order); click to enlarge. |
