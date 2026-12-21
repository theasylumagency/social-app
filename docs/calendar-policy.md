# Georgian calendar and editorial review

## Scope

The country dataset contains 251 recurring or seasonally resolved records in
edition 2026-12-21.3. Overlapping observances retain separate identities. Only
an exact local day changes publication eligibility. Season windows and dates
awaiting confirmation are background. Confirm an exact date before enforcing a
community event previously listed by month.

The additional memorial entries cover the [Georgian ecclesiastical
calendar](https://logos.org.ge/geo/micvalebultamosaxseniebelidgeebi.php),
[St Demetrius Saturday](https://sazu.ge/calendar/texts/69),
[Catholic remembrance](https://www.catholic.ge/post/მორწმუნე-მიცვალებულთა-სულების-მოხსენიება-2-ნოემბერი)
and [Armenian Apostolic memorial days in Georgia](https://armenianchurch.ge/ka/2024-11-29-15-53-15/2019-05-10-22-13-34/2024-01-08-14-53-12).
The Saturday before November 8 is treated conservatively. Check the published
church schedule for possible changes. The Armenian date tables run through
2030. Check them when refreshing the main annual tables. The two late-summer
calculations use the Monday following [the Sunday closest to August 15](https://armenianchurch.ge/en/component/content/article/151-assumptionofholymotherofgod)
and [the Sunday between September 11 and 17](https://armenianchurch.ge/en/kalendar-prazdnikov/description-2/september/feast-of-exaltation-of-the-holy-cross).

## Publication policy

Use Asia/Tbilisi and the intended audience's geographic scope. Each memorial
record in the Georgia pack carries a reviewed `remembranceScope`. The loader
rejects missing or conflicting memorial classifications. Cultural tone and
holiday status alone do not determine publishing eligibility.

| Scope | When it applies | Treatment |
|---|---|---|
| `public_mourning` | A protected national date or an applicable verified declaration | Ordinary content needs explicit review. Discounts stay blocked even after review. |
| `community` | The client identifies the occasion for this audience, an explicit mention identifies audience fit, or the audience targets a named region of the event | `careful` prompts a review the client may acknowledge, including for promotions. Without a match the occasion adds no restriction. |
| `international` | An international observance, including a memorial | Information only. Its date imposes no review or promotion ban. |
| `ordinary` | Other local or national occasions | Existing guidance on relevance and greetings applies. |

### Protected dates

The five recurring dates are an editorial decision for UNDA in Georgia. They
are not a claim about statutory prohibitions on advertising.

| Day | Basis for extra protection |
|---|---|
| 25 February | Occupation victims and the lowering of the national flag |
| 9 April | Victims of 9 April and national unity |
| 7 August | National remembrance of civilian and military losses in the 2008 war |
| 8 August | Lowering of the national flag for the war dead |
| 27 September | Fall of Sokhumi and remembrance of victims of the war in Abkhazia |

Other commemorations receive audience-specific treatment. Examples include
the cadets who fell defending Tbilisi in 1921 (23 February), Victory Day
(9 May), Easter Monday, Orthodox memorial Saturdays, the Armenian Apostolic
memorial days, Catholic All Souls' Day and regional customs such as Lipanali.
The date and context of each remain available to the creative team. Observing
a holiday or honoring a particular group does not itself establish a public
mourning declaration.

### Audience, geography and content

An empty list of target regions includes every region for discovery and for
applying public mourning declarations. A local declaration applies to a
region-specific campaign only if the two areas overlap. A nationwide declaration
always applies, even when the underlying incident happened in a single town.

Community occasions require a positive match. Neither an empty target nor
an occasion with no listed region establishes one. A region alone cannot
identify a religious audience for a nationwide occasion. A client may include
an occasion outside its place of origin by explicitly selecting its ID. Supply
the IDs in `communityEventIds` on `reviewCalendarPost` or the fifth argument to
`editorialWeek`. A selected occasion affects only the specific day on which it
occurs. It never makes another occasion or declaration less restrictive.

The schedule form shows optional community occasions for the chosen local day.
The owner can mark an occasion as relevant to that destination's audience.
The server validates the IDs, presents an extra review and saves the choice
with the confirmed schedule revision. Changing the time or destination starts
a fresh choice. It creates no persistent audience profile. The queue and final
dispatch apply the same choice and check current declarations again.

The new event scope changes the calendar confirmation fingerprint to v2.
Existing schedules on days that still require review may therefore need a
fresh acknowledgement. A formerly restricted day with no current review
reason is clear without one.

On 7 January, Christmas, Alilo and the Armenian Apostolic memorial coexist.
An unrelated promotion and an ordinary service update remain clear. A campaign
for the memorial's audience receives a review. A public declaration on the
same date still blocks discounts. On 19 August the international humanitarian
day alone causes no hold. On 27 September World Tourism Day does not remove
the national protection.

Omit a calendar mention by default. A specific brand and audience connection
can justify a mention. A greeting also requires an appropriate occasion.
Explicit unsupported mentions and unsuitable greetings can still trigger
content review independently of a date-wide restriction. A calendar entry
never creates a post automatically.

The lexical scanner catches common Georgian and international promotional
wording. It cannot interpret arbitrary paraphrases or read a bitmap. Inspect
the final visual and spoken content during review. Callers can supply a
positive discount flag detected in media or campaign metadata. Planning
hints such as preparation time and category affinity stay outside free
creative exploration.

## Declared mourning

The bundled `mourning.json` holds source-linked, one-off historical records.
There is no automatic announcement crawler. An operator can publish
additional verified records by setting `UNDA_MOURNING_FILE` to the absolute
path of a JSON array available to both web and worker processes. Replace the
file atomically. The reader checks the current contents on every invocation.
Alternatively provision `UNDA_MOURNING_DECLARATIONS` as an inline JSON array
and restart the processes when changing it. Both sources are additive.

Each record carries a unique `id`, civil `start` and `end` (YYYY-MM-DD,
inclusive), `title`, `source` (HTTPS declaration URL) and `regions` (array of
country-pack codes or an empty array for the whole country). Verify the
official source and the geographic scope independently. A nationwide
announcement can concern an incident in a single locality. Never repeat
a declaration annually. Duplicate identifiers, invalid dates, unknown areas
and malformed or unreadable configured files interrupt evaluation.

Reassess the actual publication date and any changed text or media at
dispatch, even if a scheduled version was previously approved.
