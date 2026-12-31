import assert from "node:assert/strict"
import test from "node:test"
import type { Pool } from "pg"
import { validatePostCopy, emptyPosts, type PostAsset } from "../src/blueprints/social/weekly-planning/posts"
import { needsClientOriginal, validateVisualSource, type VisualBrand } from "../src/blueprints/social/weekly-planning/visual-source"
import { preparationView, recordPreparation, requirePostPreparation } from "../src/application/weekly-planning/preparation"
import { createPendingVisualGeneration } from "../src/infrastructure/postgres/visual-generation-store"
import { mutatePostAsset } from "../src/infrastructure/postgres/weekly-posts-store"
import { readVisualPolicy, VisualError } from "../src/application/visuals/policy"
import { compilePostGenerationContext, compilePostEditorialContext } from "../src/blueprints/social/weekly-planning/post-context"
import { copyFixture, scheduleFixture } from "./weekly-posts-fixture"
import { planningFixture, completePlanningFixture } from "./weekly-planning-fixture"

const art = { summary: "მხატვრის ორიგინალი ნამუშევრები და დანომრილი აბრეშუმი", offers: [] }
const run = { id: "run", brandId: "brand", ownerId: "owner", version: 1, week: "2026-12-21", visualBrand: art }
const note = "ავტორის არქივიდან, წერილობითი თანხმობით. სამოსის დეტალი პირველივე კადრში ჩანს."
const asset: PostAsset = { id: "asset", postKey: "p1", slot: 0, width: 900, height: 1125, name: "studio-cut.webp" }
function week() {
  const payload = emptyPosts()
  const outline = scheduleFixture()
  outline.posts.splice(1)
  outline.posts[0]!.visual.source="client_original"
  payload.outline = outline
  payload.copies.p1 = copyFixture()
  return payload
}

test("sector alone permits diagrams but illustrations cannot stand in for authentic work", () => {
  const post = scheduleFixture().posts[0]!
  for (const summary of ["ფერწერის გალერეა", "ხელოვნების ნიმუშები", "დიზაინის სტუდია", "საბავშვო ტანსაცმელი", "საკვების მიტანა", "Artist studio", "Original paintings", "Fashion design", "Clothing", "Food", "Bakery"]) {
    const brand = { summary, offers: [] }
    assert.equal(needsClientOriginal(post, brand), false, summary)
    post.visual.description="ჩვენი ნამუშევრის ნამდვილი ფოტო"
    assert.equal(needsClientOriginal(post, brand), true, summary)
    assert.ok(validateVisualSource(post, brand).length, summary)
    post.visual.description="ნივთის მარტივი სქემა და ორი შეფასების კითხვა"
  }
  const farm = { summary: "Farm equipment and spare parts, agricultural machinery", offers: [] }
  post.visual.description = "An illustrated farm in a cut-paper art style"
  assert.deepEqual(validateVisualSource(post, farm), [])
  assert.ok(!needsClientOriginal(post, farm))
  post.visual.source = "client_original"
  assert.deepEqual(validateVisualSource(post, art), [])
  assert.ok(needsClientOriginal(post, farm))
  post.format = "text"
  post.visual.source = "none"
  assert.deepEqual(validateVisualSource(post, art), [])
  assert.ok(!needsClientOriginal(post, art))
})

test("draft production preserves an upload requirement through writer and editorial review", async () => {
  const actual = await completePlanningFixture(await planningFixture())
  const post = scheduleFixture().posts[0]!
  actual.payload.basis.payload.understanding!.summary = art.summary
  actual.payload.basis.payload.input.language = "en"
  assert.equal(compilePostGenerationContext(actual,post).task.visualSource,"illustrative")
  post.visual.description="Our original painting"
  const writer = compilePostGenerationContext(actual, post)
  assert.equal(writer.task.visualSource, "client_original")
  assert.equal(writer.contentLanguage, "en")
  assert.deepEqual(writer.eligibleProof, [])
  assert.deepEqual(writer.publicFacts, [])
  assert.equal(compilePostEditorialContext(actual, post).task.visualSource, "client_original")
})

test("legacy standalone visual requires owner confirmation and the exact uploaded asset at release", () => {
  const payload = week()
  delete payload.outline!.posts[0]!.visual.source
  const missing = preparationView(run, payload, [])[0]!
  assert.equal(missing.needsMedia, true)
  assert.equal(recordPreparation(run, payload, [], missing.revision, note), null)
  const old = [{ ...asset, name: "AI-f00dbeef.webp" }]
  assert.equal(preparationView(run, payload, old)[0]?.needsMedia, true)
  assert.equal(recordPreparation(run, payload, old, preparationView(run, payload, old)[0]!.revision, note), null)
  const task = preparationView(run, payload, [asset])[0]!
  assert.equal(task.needsMedia, false)
  assert.throws(() => requirePostPreparation(run, payload, [asset], "p1"))
  payload.preparationEvidence = recordPreparation(run, payload, [asset], task.revision, note)!
  requirePostPreparation(run, payload, [asset], "p1")
  assert.throws(() => requirePostPreparation(run, payload, [{ ...asset, id: "new" }], "p1"))
  payload.copies.p1!.variants[0]!.caption = "შეცვლილი ტექსტი"
  assert.throws(() => requirePostPreparation(run, payload, [asset], "p1"))
})

test("a carousel cannot rely on one original or generated frames to confirm the entire composition", () => {
  const payload = week()
  const post = payload.outline!.posts[0]!
  post.format = "carousel"
  post.visual.kind = "slides"
  post.visual.frames.push("სრული ნახატი")
  post.visual.source = "client_original"
  const second = { ...asset, slot: 1, id: "other" }
  assert.ok(preparationView(run, payload, [asset])[0]?.needsMedia)
  assert.ok(preparationView(run, payload, [asset, { ...second, name: "AI-deadbeef.webp" }])[0]?.needsMedia)
  assert.equal(preparationView(run, payload, [asset, second])[0]?.needsMedia, false)
})

// Mock the lock and read boundaries only. Any attempted credit or asset write
// makes the test fail instead of quietly opening an integration dependency.
function lockedPool(brand: VisualBrand) {
  const statements: string[] = []
  const pool = { connect: async () => ({
    release() {},
    async query(sql: string) {
      statements.push(sql)
      if (/BEGIN|ROLLBACK|pg_advisory|SELECT id FROM workspaces/.test(sql)) return { rowCount: 1, rows: [{}] }
      if (sql.includes("request_id=$2")) return { rowCount: 0, rows: [] }
      if (sql.includes("AS visual_brand"))
        return { rowCount: 1, rows: [{ brand_id: "brand", payload: week(), visual_brand: brand }] }
      throw Error("Unexpected query: " + sql)
    },
  }) } as unknown as Pool
  return { pool, statements }
}

test("direct generation for an original is refused before credits are reserved or provider jobs created", async () => {
  const { pool, statements } = lockedPool(art)
  await assert.rejects(createPendingVisualGeneration(pool, { workspaceId: "w", userId: "owner" },
    { requestId: "r", prompt: "unrelated scene", brandId: null, aspectRatio: "4:5", requestKind: "generate",
      target: { runId: "run", postKey: "p1", slot: 0 } }, readVisualPolicy({ VISUAL_MODE: "test" })),
    (error: unknown) => error instanceof VisualError && error.code === "original_required")
  assert.equal(statements.at(-1), "ROLLBACK")
  assert.ok(statements.every(sql => !sql.includes("visual_credit") && !sql.includes("INSERT")))
})

test("attaching a prior AI generation under a different name is still refused under the upload lock", async () => {
  const { pool, statements } = lockedPool(art)
  await assert.rejects(mutatePostAsset(pool, "owner", "run", "p1", 0,
    { name: "studio-cut.webp", origin: "generated", content: Buffer.alloc(1), width: 1, height: 1 }),
    /ნამდვილი მასალა/)
  assert.ok(statements.some(sql => sql.includes("FOR UPDATE OF p,r")))
  assert.equal(statements.at(-1), "ROLLBACK")
  assert.ok(statements.every(sql => !sql.includes("INSERT")))
})

test("an explicit game cannot dispense with its picture during planning or writing", () => {
  const post = scheduleFixture().posts[0]!
  post.format = "text"
  post.visual = { kind: "none", description: "", frames: [], aspectRatio: "none", source: "none" }
  post.title = "ნახატზე იპოვე ზოლიანი პიჯაკი"
  assert.ok(validateVisualSource(post, art).length)
  post.title = "გამოფენის გახსნა"
  assert.deepEqual(validateVisualSource(post, art), [])
  const copy = copyFixture()
  copy.variants[0]!.caption = "Can you find the little red button in the painting?"
  assert.match(validatePostCopy(copy, post).join(), /actual image/)
  copy.variants[0]!.caption = "ნახატზე იპოვე წითელი ღილი"
  assert.match(validatePostCopy(copy, post).join(), /actual image/)
})
