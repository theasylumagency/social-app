# Cultural calendars for weekly planning

## Current edition

Georgia is the operating market. The versioned pack in
`src/blueprints/social/calendar/ge.json` is shared across brands. Each record has
an immutable ID, Georgian title, category, region codes, an optional locality,
a short cultural explanation, a descriptive tone, a timing rule and a source
label and URL. Region codes belong to this pack. A blank region list keeps an
event visible throughout Georgia. It says nothing about the audience's beliefs.
Memorial entries have a separate `remembranceScope` for the
[editorial policy](calendar-policy.md). No customer-specific selections are
embedded in the data.

The 2026-12-21.3 edition covers 251 records, 12 areas including Tbilisi, and 11
categories. Several events can share a day. A count of official holiday records
is distinct from a count of unique nonworking dates.

## Resolution

Use civil YYYY-MM-DD values. Convert an instant with `localDay(now, pack)` before
querying days. A planning run already carries a local Monday.

- `MM-DD` recurs yearly. February 29 occurs only in leap years.
- `YYYY-MM-DD` applies to the named year only.
- `easter+N` and `easter-N` resolve relative to Georgian Orthodox Easter.
  `retail+1` is the day after the fourth Thursday of November.
- `months:MM-MM` is a seasonal span. `check:MM-MM` is an indicative window
  awaiting confirmation. A smaller final month crosses the year boundary.
- `annualDates` holds specific dates by year. After the final entry a broad
  recurring window may be used if the calendar supports it. The current tables
  cover 2026 through 2030. Several dates designate the evening when observance
  begins.
- `yearWindows` holds lunar estimates specific to each year through 2029. Missing
  years are omitted. Where local confirmation is necessary, record a dated
  override once the community announces it.

`occurrences(pack, from, to, regions)` returns all intersecting records including
carry-over seasons. The query is inclusive. Its start and end days for broad
windows are internal bounds. Consumers display only months for these records.
A region selection keeps nationwide observances. Unknown region codes raise an
error. The default returns every region with locality attached.

## Application

The weekly strategist and planner receive context from seven days before the
week until 34 days after its Monday. This covers the previous week, current
week and four upcoming weeks. The creative director receives dates, places and
descriptions in the same window, with editorial scope and tone tags removed. The calendar
does not choose topics, rewrite brand strategy, approve claims, set a posting
quota, or trigger publication. No external lookup happens during inference.

A festival's traditional date and a given year's public program can differ.
Review current announcements before asserting venue, hours or attendance.
Seasonal windows depend on local conditions. No forecast is implied.

## Maintenance and expansion

Before a new year, review legislation, school dates and movable observances.
Revisit provisional windows against local sources when programs are announced.
Check the source title and URL, record the applicable year and update the pack
edition. Keep simultaneous traditions as separate IDs. Audit area coverage and
refresh the lunar tables before expiry. Updates are manual.

For another market supply a local dataset, timezone, region names and movable
date calculator as a separate `CountryCalendar`. Review observances with local
sources and test national, local and overlapping dates. Pass the selected
pack consistently to planning and exploration. Georgia is the only pack wired
into the current worker.

Run `npm run test:creative` for data integrity, temporal accuracy, independent
country resolution, request isolation, channel compatibility and deferral.
