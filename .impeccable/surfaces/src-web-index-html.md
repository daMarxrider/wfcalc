---
version: 1
slug: "src-web-index-html"
primary_target: "src/web/index.html"
related_targets: []
---

# Drops tab

Scope: the `#tab-drops` panel of `src/web/index.html` (script `src/web/drops.js`). Visitor mode: Operate.

Audience and job: a veteran looking something up between missions: where an item drops and at what
rate, or when Baro Ki'Teer is likely to bring an item back. Two lookups, one tab, switched by a
segmented control. Content: DE's drop tables (`/api/drops*`) and Baro's history and forecast
(`/api/baro*`). Constraints: phone, every theme, existing components only.

Unresolved: whether Baro deserves his own tab once the Primes tab (#131) exists.

## Direction contract

THESIS: a reference table you can trust at a glance. It refuses the dashboard arrangement (stat
tiles, rings, a hero number): the answer is a dense, sorted table, and the forecast shows its own
track record beside it.

OWN-WORLD: the incumbent wfcalc world unchanged: translucent panels on the dark ground, amber
accent for the current selection and the chance bars only, `table.breakdown` rows with tabular
numerals, `.segmented`, `.chip`, `.field`, `.hint`. No new colours, faces or component shapes.

STORY: the visitor types a name, sees every source best-first with the real per-kill chance; or
opens Baro, sees what is most likely next and how long an item usually stays away, and reads how
often such forecasts were right.

FIRST VIEWPORT: heading, the two-way switch, then immediately the working control: the search
field with example lookups under it (drop tables), or the forecast table with its filter row and
the track-record line above it (Baro). No intro block ahead of the tool.

FORM: extension of an established surface; position 1 of 1, no roll. seed: none (pinned)

SIGNATURE INTERACTION: a Baro row opens in place to show the item's whole record: every gap
between offerings, in visits, as a row of small bars against its typical gap.
