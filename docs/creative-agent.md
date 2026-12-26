# Creative exploration and critique

> ახალი ფასიანი კვირის დაგეგმვისას გამოიყენება [კრეატიული გუნდის განახლებული პრინციპები](creative-team-v3.md). ქვემოთ აღწერილია წინა მიდგომა.

The creative director receives descriptive material and returns free-form ideas.
An independent review after exploration separates strategic fit, editorial readiness and unresolved production conditions. See [the idea bank](idea-bank.md). The planner can select approved or conditional ideas recommended for use,
adapt them for a channel or set them aside. Selected conditions become private
preparation tasks. The weekly approval waits for outstanding tasks.
The Writer receives the selected idea, if any, alongside the normal brand, task,
voice and factual boundaries. A separate Creative Critic checks how each chosen
idea survives in copy and planned visuals.

[Channel planning](channel-planning.md) first saves each channel's role and count.
New briefs are independent per channel; they can share a creative concept while
choosing different formats. Fully paused weeks skip creative generation.

## Audience research before exploration

For a new paid weekly exploration, the worker first calls `audience_research`.
It receives the business summary, offers, observations and the observed
assortment from the saved discovery snapshot. It has no access to the existing
audience list, prior ideas, raw notes, weekly priorities, channel plan or
calendar. It does not contact customers or collect new evidence.

Each proposed situation describes who is involved, the concrete moment a
decision arises and what the buyer wants to achieve. The user, chooser and
payer can be different people. The researcher also considers indirect roles and
latent needs. Each situation must reference an observed offer, signal, listing
or category. The reference is checked against the supplied material. It cannot
verify a motive or establish demand.

The batch stores the research separately from brand knowledge. The batch keeps the descriptive fields as `audienceHypotheses` alongside
the original discovery `audiences`. References stay in research. Every distinct
situation from either source gets its own exploration. Only identical normalized
entries are collapsed. The same role with different circumstances keeps both.
No situation is ranked or discarded for its commercial value at this stage.
If both collections are empty there is one unrestricted brand exploration.

## Per-situation generation and selection

Each request shares the same business, offers, observations, cultural calendar
and catalog. Only the last message describes the single buyer. The request
asks for 2–3 distinct fragments. Its 900-token ceiling bounds generation costs.
There are no suggested products, motifs or examples. The original unrestricted
entry point remains available for empty inputs and broad offline evaluation.

The Responses adapter uses a stable developer instruction and a separate user
message for untrusted background. For recognized GPT-5.6 and later models a
30-minute default explicit cache breakpoint ends the catalog before the buyer.
Older or unrecognized models receive ordered JSON. A hit depends on provider
eligibility and prefix identity. Validation repair has separate input. Record
actual usage, including cache writes and reads, rather than assuming hits.
See [prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching/).

After a snapshot checkpoint, the first call runs on its own. Later waves process
up to three missing slots at once. Conditional writes under the active lease
save successful siblings immediately. A retry uses the frozen snapshot and
fills only missing slots. Direction keys follow source order, never arrival
order. Turning generation off mid-wave retains saved work and pauses the
unfinished batch until it can be retried after re-enabling. A worker crash
before a provider result reaches the database can still require another call.

A separate strategist on the configured planning model sees all raw ideas,
buyer situations and eligible recalls. It returns ordered keys with reasons.
Review capacity is up to twice the total number of planned channel placements,
shared across the week. A zero selection is valid. Only shortlisted candidates
reach the editor, along with the corresponding buyer where available.
A new rendition must still go through independent review. Existing review
queues resume unchanged. Selection reasons and resolved buyer context are
available to the planner. The writer and critic receive the selected buyer.
The raw pool is not a source of verified facts or publication authority.

## Boundaries and choices

- `src/blueprints/social/creative` owns the social contracts, minimal input
  projection, prompts, selection validation and semantic assessment vocabulary.
- `src/application/weekly-planning/creative.ts` calls the existing reasoner.
  `src/worker/weekly-posts.ts` owns execution and model configuration. No generic
  core contracts, Brand Brain mutations, new framework or database migration.
- The exploration request contains a business summary, offers, observations,
  audience situations and the [calendar](cultural-calendar.md) for the planning
  period. The request omits editorial tone tags, instructions from earlier
  discussions, examples, founder notes, strategy, channel targets and Writer rules.
  The same projector works immediately after discovery without a weekly plan.
- For each situation the array size is bounded. The idea itself remains free
  text with no required rationale, theme, style, language, format or channel.
  Unrelated stages retain their existing validators.
- Channel eligibility lives on the stored snapshot for the planner. An open
  exploration allows a null selection and can return an empty list. Existing
  structured explorations keep their original selection rules.
- In this first version orchestration runs just before post planning, after the
  existing weekly strategy is ready. Moving it into discovery would require a
  second job lifecycle and invalidation policy; the independent input/contract
  leaves that future move possible without coupling ideas to strategy.
- Existing strategy direction keys and new creative direction keys are separate.
  A concept's business implications never authorize facts or publication. The
  planner may adapt the manifestation; the Writer must preserve the recognizable
  idea while respecting its normal boundaries.
- The critic sees the selected idea, actual audience, platform, copy,
  planned visual and any private preparation tasks. It returns `strong`, `acceptable`, `diluted` or `lost`, a reason
  and an actionable repair direction when needed. It does not rewrite or score.

## Persistence, repairs and compatibility

An exploration has an application-generated UUID and stable local concept keys.
Its input and ideas live in the existing batch JSON, outside factual knowledge.
Selection is stored on each post. These references support future preference
learning without treating a selected idea as evidence or brand knowledge.

Research and exploration are checkpointed separately under the existing
`outline` step. If exploration fails, the next attempt reuses saved research.
A planner outage retries planning without regenerating saved concepts.
Each sequential call gets a fresh lease/reserve. Critic, safety
and editorial review run concurrently within the existing review stage.

`diluted`/`lost` requests join the same **one automatic Writer repair** used by
the other reviews. Only affected posts are rewritten; initial drafts and repair
directions are retained. The next review evaluates the resulting copy. Unresolved
creative criticism stays advisory: subjective originality creates no new
approval blocker and no second rewrite loop. Existing factual/editorial blockers
retain their authority. A failed critic call is a retryable failed batch, never a
fabricated successful assessment.

Old batches with no selected concept keep the existing Writer/review path. Cadence
changes preserve concepts and selections on retained posts; channel eligibility
is retained even if one channel is currently paused. Adding posts reuses the
saved pool. Strategy or foundation regeneration starts a new batch as before.

## Configuration and rollout

New explorations are on by default. `SOCIAL_CREATIVE_ENABLED=false` skips both
research and exploration for batches without an exploration. An already saved selection continues to be
honored, including review/repair, so a toggle cannot erase a draft's intent.

`OPENAI_CREATIVE_MODEL` covers both the additional research call and exploration.
It defaults to the configured post Writer model.
`OPENAI_CREATIVE_CRITIC_MODEL` defaults to the configured post review model.
Both use the existing structured-output adapter, low reasoning effort, bounded
timeouts/retries and model audit records. Existing model environment values are
unchanged. Budget for audience research, per-situation explorations, strategic selection, batched idea reviews, any adaptation and independent re-review, and one critic call per copy review pass. Latency and cost depend on the configured models and repair needs.

Deploy the normal build and restart the persistent operator worker. No migration
or re-discovery is needed. Existing ready/approved content is not regenerated.

## Evaluation

`npm run test:creative` covers input isolation, selection/channel consistency,
review coverage, shared repair limits, legacy compatibility and blinding.
`npm run test:planning` includes the real worker with mocked provider responses
and an isolated PostgreSQL schema: a planner failure after exploration must
retain the same exploration UUID and must not repeat the exploration call.

`npm run eval:creative -- --preview` writes a local payload preview with no model
calls. `npm run eval:creative -- --judge` generates one paired comparison for each
of two small existing real-brand regression cases: Almost Another (Facebook) and
Total Charm Dent (Instagram). `--case <id>` runs just one; `--out <directory>`
controls the output folder. The default folder is git-ignored `.local/creative-eval`.

This is a controlled Writer-level ablation, not an end-to-end production trial:
both versions use the same Writer prompt/model/parameters, fixed brief, format
and factual authority. The treatment adds one selected concept. A separate
selection call chooses a concept that fits that fixed task. Production instead
lets the existing planner make that selection while creating the brief.

`--repair-from <previous-output-directory>` loads saved comparisons, reassesses
the candidate and exercises the shared `applyPostReview` budget with at most
one Writer repair. It preserves the original baseline and A/B labels, records
the original draft and both critiques, and writes to a new output directory.
Use this separately from the first-draft ablation: it involves extra candidate
compute. It does not regenerate exploration or the baseline to select a winner.

The case mappings reuse existing source/voice and golden test material. They are
not fresh discovery, verified audience research or current medical guidance.
Outputs are unapproved drafts; the evaluation does not publish or write to the
production database and does not run the production repair loop.

Each `.md`/`.blind.json` file randomly labels the two versions A/B. Human readers
choose which has a clearer idea, feels less generic, earns attention and would
be preferred for publication (A/B/tie/neither, with reasons). `.reveal.json`
separately records the treatment mapping, concepts and preservation assessment.
Read that file only after choosing. `--judge` adds the same blind comparison by
a model; `CREATIVE_EVAL_JUDGE_MODEL` can override the review-model default. A
model preference is diagnostic, not proof of audience performance or publishability.
No numeric creativity score or automatic quality-success threshold is used.

The initial live comparison ran on 2026-10-30 after the founder approved sending
the two fixture payloads and resulting drafts to OpenAI. Findings and limitations
are recorded in [the evaluation report](creative-evaluation.md).
