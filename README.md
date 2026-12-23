# BeWhere Shipping Center

Private web app for quoting, packing and buying UPS/FedEx labels through Shippo, built for Safari on Mac and iPhone.

**Do I need the Wix site?** No. This app runs on its own server. Until you connect a domain, use the free address the host gives you (e.g. `bewhere-shipping.onrender.com`). Connecting `ship.mooreinstalls.com` later takes one DNS record at Hostway. The Wix site and `www` are not touched.

---

## What it does

| Area | Features |
|---|---|
| **Order intake** | Paste orders, attach several screenshots/photos/PDFs (iPhone HEIC photos are converted on the phone). A local parser reads labeled BeWhere fields; Claude reads everything else. Subscription fees, shipping charges and taxes are ignored. Missing address fields stay **empty and highlighted**: nothing is guessed. AI values that don't appear word-for-word in pasted text are flagged. |
| **Address check** | Shippo address validation. A suggestion is only applied if you tap “Use suggestion”. |
| **Packing calculator** (Pack tab + inside each shipment) | Manual quantities, mixed devices, Automatic / Factory-cartons / Regular-boxes modes, up to 3 box options per package with the best preselected, estimated packed weight, multiple packages, manual overrides, “Save as confirmed packing” (stores box and optional real weight). Uses only your box inventory and factory cartons. |
| **3D packing view** (each package, Packing and New shipment) | **Show how to pack it (3D)**: the box with every device in place, coloured by type, a bar marking the logo; drag to turn it, slide to build it up one layer at a time, with steps in plain words. Packed the way it is done here: device boxes lie flat with the logo up, each type in its own neat rows side by side, bottom layer first; when the box needs it, a few go in rows on their side (it says how many). Devices without a size in Settings → Devices are listed, not drawn; any that don't fit are counted. |
| **Rates** | UPS and FedEx rates from your own accounts and/or Shippo's own carrier accounts (chosen in Settings). InXpress accounts and any IDs in `SHIPPO_EXCLUDED_ACCOUNTS` are blocked. Cheapest/fastest tags, carrier preference. |
| **Quotes** | Every rate check is saved as a quote. Open it later and buy; stale rates are refreshed and you are asked before paying a higher price. |
| **Customs (Canada and other countries)** | When ship-from and ship-to countries differ, New shipment shows a Customs card: contents type (returned goods is the default for return labels and RMA shipments), certifying name, duties (recipient pays or DDP), and one line per device filled from Settings → Devices (description, HS code, made-in country, unit value; weight from the device). The app creates the Shippo customs declaration before rating, uses the US export exemption for Canada (NOEEI 30.36; elsewhere 30.37(a) under $2,500 per line, else an AES ITN), and shows **Open customs invoice** after purchase. **Not yet tried against Shippo's live API: buy one test label to Canada first.** |
| **Labels** | 4×6 PDF (or ZPL/PNG), multi-package, return labels, void/refund. Before buying you must confirm: weighed, measured, battery rules checked. |
| **RMAs** | Devices customers send back. Four steps: Received → Inspected → Sent to BeWhere → Closed, each with its date, and one button for the next step. Tap the **Received** step (or the "Received on" date beside it) to change the arrival date; the change is logged in the RMA's history. Two tags beside them: **Not arrived yet** (Mark arrived when it comes in) and **Ivan helping**. The RMA / case # is always the one you type (or the case # read from BeWhere's email); nothing is numbered automatically. Scan serials one after another (one device or many; duplicates caught), result and finding per device, **Copy report for support**, **Print issue label** (4×6 for the thermal printer: one list for the box, or one label per device), search by scanned serial, CSV (one line per device). Return labels made from an RMA use the RMA # as Order #, so their tracking shows on the RMA. **Start from BeWhere's email**: paste it into New RMA to fill in serials, tracking and the arrival day; the request is kept on the RMA (“Asked: …”), and a serial already on another RMA is flagged. Results include *Repairable - can go back to client* and *Damaged - not repairable*. **Several RMAs in one box**: tick them → **Ship together…** (one batch number, BATCH-2026-0001, used as the Order # so the label shows on each RMA) and **Print issue labels** (cover list + each RMA's sheet). Priority: Urgent / Normal / Can wait, with a filter. Only admins delete. |
| **Device lists (no label), in History** | For devices shipped without a label from this app (mostly Ford, or freight). History shows labels and these lists together; **+ Device list (no label)** starts one, **No label** filters to them (then All / Ford / Not Ford), and the History search also finds any serial / ID / SIM in labels' and lists' devices. Add and remove tools show after **Edit devices**. A label's own device list can be changed from History too (**Change device list** / **Add device list**: same editor, Save puts it back on the label). Voided labels can be deleted from History. **Device log** (History): every device added, removed, shipped with a label, voided or deleted, with who and when; deleted lists keep all their devices in the log. Search it by Order #, customer, user or a serial / ID / SIM. Each open list shows its own Change log. The log is locked: no one, admins included, can change or delete an entry (the database refuses it). Portal device export → “Order# - Devices.xlsx” (ID, Serial Number, SIM). Customer name and a **Ford customer** box are saved with each list (never put in the file; the box remembers its last setting). Every list downloaded or saved is kept: search by Order #, customer, or scan a device's serial / ID / SIM; filter All / Ford customers / Not Ford; Download again, or Open to change it: add more from another export, add devices one at a time (type or scan ID, serial, SIM), remove any with ×, then Save. Duplicates (same ID) are skipped. A list can also be started by typing devices in. Only admins delete. |
| **Serial prefixes** (Settings, admins) | What the start of a BeWhere serial means: BSPAC = BeSol+, BSPAC422 = BeSol+ Cat Biz 1 (Costco new orders only), BSPFC = BeSol+ FirstNet, BTPAC = BeTen+, BTPFC = BeTen+ FirstNet, BTPAG = BeTen+ Cat 1 Biz, BTWAC = BeWired+, BTWAG = BeWired+ High Powered, BTWFC = BeWired+ FirstNet; the longest matching prefix wins; add more as you learn them. Scanning a serial on an RMA fills in its device; the Device list shows each device's type on screen (not in the file), counts by type on saved lists, and flags serials with an unknown prefix. |
| **History** | Tracking numbers, carrier status refresh, search, CSV export. |
| **Admin settings** | Devices (dimensions, weight, aliases, battery notes), boxes, factory cartons, packing rules, addresses, sender mode, carrier accounts and preference, label format, users (admin/shipper). No code edits needed. |
| **Safety** | Starts in test mode. Live keys are refused while `SHIPPO_REQUIRE_TEST=true`. Even with a live key, live postage stays locked until an admin switches it on, and that switch only works after at least one successful test label. |

## Security

- API keys (Shippo, Anthropic) are server-side environment variables only. The browser never sees them.
- Login: scrypt-hashed passwords, HttpOnly/Secure session cookie (30 days), lockout after 5 failed attempts, same-origin check on every change, HTTPS forced, strict Content-Security-Policy, `noindex`.
- The built-in admin (`ADMIN_USERNAME` / `ADMIN_PASSWORD_HASH`) always works, so you can't lock yourself out. Add other people in Settings → Users.

---

## Hosting: low cost, updates without uploading files

Recommended: **Render** + **GitHub** (≈ $7.25/month: Starter web service + 1 GB disk for the database).

The code lives in a private GitHub repository. Render redeploys automatically on every change pushed there, so updates never mean downloading files or pasting HTML. Business data (devices, boxes, rules, addresses, users) is edited in the app and kept on the persistent disk.

### One-time setup

1. **GitHub**: create a private repository and push this folder to it.
2. **Render**: New → Blueprint → pick the repository. `render.yaml` creates the service and disk.
3. **Password**: on any computer with Node 22, run `npm run hash-password` in this folder and copy the `ADMIN_PASSWORD_HASH=…` line.
4. **Render → Environment**: set
   - `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`
   - `SHIPPO_API_KEY`: your **test** key (`shippo_test_…`)
   - `ANTHROPIC_API_KEY`: from console.anthropic.com (needed to read screenshots/PDFs; pasted labeled text works without it)
   - optional `SHIPPO_EXCLUDED_ACCOUNTS`: InXpress account numbers / Shippo IDs to always block
5. **Shippo dashboard → Carriers**: connect your own UPS and FedEx accounts (leave InXpress out).
6. Open the app → **Settings → Carrier accounts → Load accounts**, tick your UPS and FedEx accounts, save.

### Custom domain (when ready)

1. Render → your service → Settings → Custom Domains → add `ship.mooreinstalls.com`.
2. Hostway DNS → add record: **CNAME** `ship` → `bewhere-shipping.onrender.com` (use the exact target Render shows).
3. Render issues the HTTPS certificate automatically. Wix keeps serving `mooreinstalls.com` / `www`.

Add to iPhone home screen: open the site in Safari → Share → Add to Home Screen.

### Going live checklist

1. In test mode, buy test labels for: an outbound UPS, an outbound FedEx, a multi-package shipment and a return label. Print each one on the thermal printer.
2. Check on the test labels which address prints as sender and which is used for returns (see the carrier notes below).
3. Replace `SHIPPO_API_KEY` with the live key and set `SHIPPO_REQUIRE_TEST` to `false` in render.yaml (Render redeploys; deleting it only in the dashboard gets undone when the blueprint syncs).
4. Settings → Mode → tick **Allow live postage purchases**.

---

## Carrier notes: separate printed sender and return address

- Shippo shipments have an `address_return` field, separate from `address_from`. Shippo documents it for **USPS, FedEx and UPS** as the address for failed deliveries and returns ([Shippo returns docs](https://docs.goshippo.com/docs/shipments/returns.md)). UPS prints `address_return` in the label's top-left corner in place of the sender, so the app sends the ship-from address as both (Dec 2026: a label showed Douglassville when Conshohocken was expected).
- **Verify in test mode**: what each carrier actually prints. One Shippo help article calls the return address “the one printed on your label” ([Shippo support](https://support.goshippo.com/hc/en-us/articles/360029276571)), so on some carrier/label combinations the Douglassville address may show as well.
- **Rating origin**: rates are calculated from the printed sender ZIP (19428). Packages physically leave from 19518. Both are in the same region, but confirm with UPS/FedEx that a ship-from different from the pickup location is fine on your accounts. If not, switch Settings → “Printed sender” to *Douglassville*.
- **Return labels** are created the way Shippo documents: keep our address as `address_from` and the customer as `address_to`, set `is_return`, and Shippo/the carrier swaps them. Don't swap them yourself.
- **Batteries**: if devices ship with lithium batteries, add each device's battery note in Settings → Devices (shown at purchase time). The app does **not** set any dangerous-goods flags on labels. Confirm UPS/FedEx rules for batteries in equipment versus batteries shipped alone (e.g. BeBat), especially for air services.

## Data to double-check

- **BeSol+ dimensions** (6 × 4.5 × 2.5 in): 20 units by that size don't fit by volume in the 16 × 4 × 18 factory carton (117%), and 15 don't fit in 16 × 10 × 6 (105%). The size is probably the retail box rather than the device. Your confirmed rules still win, but correct the size in Settings so computed suggestions get better.
- **Phone on the BeWhere addresses**: UPS/FedEx refuse labels without a shipper phone. Enter it in Settings → Addresses for both addresses; the app stops before rating until it is there.
- **BeMini factory carton weight** is TBD: weight is estimated and flagged until you enter it in Settings → Factory cartons.

## Local development

```bash
npm install
```
```bash
cp .env.example .env   # then fill in the values
```
```bash
npm run dev
```
```bash
npm test
```

Database: SQLite file in `DATA_DIR` (default `./data`). Back it up from the Render disk or by exporting CSV from History.

## Live tracking updates (optional, free)

Without this, tracking is checked every 4 hours until the first carrier scan, then about once a day (2¢ per check). With Shippo's webhook, each scan arrives within minutes at no charge:

1. Render → your service → Environment → add `SHIPPO_WEBHOOK_TOKEN` = a random string of 20+ letters and numbers. Save (the site restarts).
2. Shippo dashboard → Settings → Webhooks → Add webhook. Event: **Track Updated**. Mode: **Live**. URL: `https://<your site>/api/shippo/track-webhook/<the same token>`.
3. Keep the token private: anyone with the full URL could post status updates.

## Shippo API costs (API Starter plan, from Shippo's pricing page, Dec 2026)

| What | Cost | When this app uses it |
|---|---|---|
| Label | 30 free/month, then 7¢ | Each box of a bought label |
| Rate request | 1¢ | Each **Compare rates**; re-pricing a quote older than 1 h when opened, or 6 h at purchase |
| Tracking | 2¢ per check | Automatic once a day per package in transit (up to 45 days); each **Track** click |
| US address check | 2¢ (non-US 8¢) | Only when **Check address** is clicked |
| Delivery date estimate | 3¢ | Not used — arrival dates are calculated in the app |
| Insurance | 1.25% of value + shipping (US) | Not used |

Postage itself is billed by the carrier account used (your UPS/FedEx account, or Shippo's).

**Poly bags:** on New shipment and in the Packing calculator, **+ Poly bag** adds a 13 × 11 × 2 in poly bag, and every package has a **Poly bag 13×11×2** button that moves its devices into a bag (weight estimated from the devices plus 0.05 lb until it is weighed). Changing the bag's size turns it back into a box. The calculator suggests the poly bag first whenever the devices fit flat in it (BeMini, BeTen, BeBat; not BeSol+ or BeWired+, which are thicker than 2 in), after full factory cartons; boxes stay as the other options. **Regular boxes** mode never suggests a bag, **Factory cartons** neither.

**RMA: customer from the email.** *Fill in from email* now also fills the customer (only empty boxes): first what the email says (Customer / Contact / Phone / Email lines and an address ending in City, ST ZIP; BeWhere's and our own email addresses are skipped), then the label the serial shipped on (company, contact, address, phone, email and the original order #), or the no-label device list it is on (company and order #), then the saved customer with that company or email. A message says where each part came from.

**RMAs, simpler:** + New RMA starts with only the email box (*Fill in from email*, or *fill it in by hand*); the form then shows in three parts: **Case & devices**, **Customer** (address folded), and **More** (priority, original order #, customer reported, return tracking, outcome, notes; batch only when set). Opened and Received are one date. Buttons: **Save · next step** (on Inspected it copies the report for BeWhere and marks it sent), **Save**, and **More ▾** (copy report, print labels, return label, ship, delete). The list has one filter bar (Open · Received · Inspected · Sent · Closed · All; Not arrived / Ivan chips when used), short rows with the next step, Open and More.

**RMA photos, log, serials.** Serials found in BeWhere's email are offered as buttons (+ serial / Add all), not added on their own: scan the device you have. Each device has **+ Photo** (camera or library; photos are shrunk to 1600 px and kept in the database with the RMA; tap a photo to see it full size, × removes it). On a new RMA the photos upload when it is saved. The **Log** section lists what happened, newest first, and takes your own lines with the day they happened (quick picks: Emailed BeWhere support, BeWhere support replied, Emailed / Called the customer, Shipped the device to BeWhere, Waiting on BeWhere). Steps, tags, photos added/removed are logged automatically.

**RMA devices in Excel:** More ▾ → *Devices in Excel* (list row) or *Save & export devices to Excel* (editor) downloads "CASE# - Devices.xlsx" (e.g. 12703 - Devices.xlsx) with ID, Serial Number, SIM, Device, Result, What we found. ID and SIM come from the device list the serial shipped with, when the app has it.
