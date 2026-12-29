import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import test from "node:test"
import { instagramConfig, shareInstagram } from "../src/infrastructure/meta/channel-config"
import { metaOrigin, metaPilot, metaPilotForBrand, metaPilots } from "../src/infrastructure/meta/pilot"

const env = {
  NODE_ENV: "test", META_TRIAL_ENABLED: "true", BETTER_AUTH_URL: metaOrigin, BILLING_MODE: "flitt-sandbox",
  META_TRIAL_OWNER_ID: "owner-1", META_TRIAL_BRAND_ID: "unda", META_TRIAL_PAGE_ID: "100",
  META_TRIAL_KEY: randomBytes(32).toString("base64"), META_APP_SECRET: "0".repeat(32),
} as const
const pinned = { ...env, META_TRIAL_INSTAGRAM_ID: "101", META_TRIAL_INSTAGRAM_USERNAME: "unda_pro" }
const rodo = { brandId: "rodo:1", businessId: "567", pageId: "200", instagramId: "201", username: "rodo_test" }
const valiko = { brandId: "valiko", businessId: "567", pageId: "300", instagramId: "301", username: "valiko.test", businessVerified: true }
const withBrands = (entries: unknown) => ({ ...pinned, META_TRIAL_BRANDS: JSON.stringify(entries) })

test("The primary Facebook pilot works without any optional configuration", () => {
  const pilot = metaPilot(env)!
  assert.equal(pilot.brandId, "unda")
  assert.equal(pilot.instagram, undefined)
  assert.deepEqual(metaPilots(env), [pilot])
  assert.deepEqual(metaPilotForBrand("unda", env), pilot)
  assert.equal(metaPilotForBrand("rodo:1", env), null)
  assert.equal(metaPilotForBrand("", env), null)
  assert.equal(metaPilotForBrand("UNDA", env), null)
  assert.deepEqual(metaPilots({ ...env, META_TRIAL_BRANDS: "[]" }), [pilot])
})

test("Two additional brands have independent asset pins in a shared portfolio, never a different owner", () => {
  const config = withBrands([rodo, valiko])
  const pilot = metaPilot(pinned)!
  assert.deepEqual(metaPilot(config), pilot)
  assert.deepEqual(pilot.instagram, { id: "101", username: "unda_pro", businessVerified: false })
  assert.equal(metaPilot({ ...config, META_TRIAL_INSTAGRAM_BUSINESS_VERIFIED: "true" })?.instagram?.businessVerified, true)
  assert.deepEqual(metaPilots(config).map(p => p.brandId), ["unda", "rodo:1", "valiko"])
  for (const entry of [rodo, valiko]) {
    const result = metaPilotForBrand(entry.brandId, config)!
    assert.equal(result.ownerId, env.META_TRIAL_OWNER_ID)
    assert.equal(result.pageId, entry.pageId)
    assert.deepEqual(result.graph, { ...pilot.graph, businessId: entry.businessId })
    assert.deepEqual(result.instagram, { id: entry.instagramId, username: entry.username, businessVerified: entry === valiko })
  }
  assert.equal(metaPilotForBrand(rodo.username, config), null)
  assert.equal(metaPilotForBrand(rodo.pageId, config), null)
  assert.equal(metaPilots(withBrands([{ ...rodo, businessId: pilot.graph.businessId }])).length, 2)
})

test("Invalid or ambiguous scopes reject the whole allowlist without fallback to UNDA", () => {
  const badEntries = [
    {}, null, [], "rodo", { ...rodo, ownerId: "stranger" }, { ...rodo, brandId: "bad&brand" },
    { ...rodo, brandId: "unda" }, { ...rodo, pageId: "100" }, { ...rodo, instagramId: "101" },
    { ...rodo, pageId: rodo.instagramId }, { ...rodo, instagramId: valiko.pageId },
    { ...rodo, pageId: valiko.pageId }, { ...rodo, instagramId: valiko.instagramId },
    { ...rodo, businessId: valiko.instagramId }, { ...rodo, pageId: valiko.businessId },
    { ...rodo, brandId: valiko.brandId }, { ...rodo, username: valiko.username.toUpperCase() },
    { ...rodo, username: "Unda_Pro" }, { ...rodo, username: "invalid user" }, { ...rodo, username: "@rodo" },
    { ...rodo, businessVerified: "true" }, { ...rodo, businessVerified: null }, { ...rodo, businessId: "0" },
    { ...rodo, pageId: "09" }, { ...rodo, instagramId: 123 }, { ...rodo, pageId: false },
  ]
  for (const config of [
    ...badEntries.map(entry => withBrands([valiko, entry])),
    ...["", "[", "false", "null", "{}"].map(value => ({ ...env, META_TRIAL_BRANDS: value })),
    withBrands([rodo, valiko, { ...valiko, brandId: "third", pageId: "400", instagramId: "401", username: "test" }]),
    { ...withBrands([valiko]), META_TRIAL_ENABLED: "false" },
    { ...withBrands([valiko]), SOCIAL_PUBLISHING_ENABLED: "true" },
    { ...env, META_TRIAL_INSTAGRAM_ID: "101" }, { ...env, META_TRIAL_INSTAGRAM_USERNAME: "unda_pro" },
    { ...pinned, META_TRIAL_INSTAGRAM_BUSINESS_VERIFIED: "yes" },
    { ...pinned, META_TRIAL_INSTAGRAM_ID: "100" },
    { ...env, META_TRIAL_BRANDS: JSON.stringify([{ ...rodo, username: "unda_pro" }]) },
  ]) {
    assert.deepEqual(metaPilots(config), [])
    assert.equal(metaPilot(config), null)
    assert.equal(metaPilotForBrand("valiko", config), null)
  }
})

test("UNDA-only Instagram login never grants other brands or opens file transfers",()=>{
  const exact={...env,META_TRIAL_PAGE_ID:"1549294398259662",META_TRIAL_BRANDS:JSON.stringify([rodo,valiko])}
  const [unda,second,third]=metaPilots(exact)
  assert.equal(instagramConfig(unda!,exact),"2994863217553205")
  assert.equal(instagramConfig(second!,exact),"")
  assert.equal(instagramConfig(third!,exact),"")
  assert.equal(instagramConfig(metaPilot(env)!,env),"")
  assert.equal(instagramConfig(unda!,{...exact,META_INSTAGRAM_CONFIG_ID:""}),"")
  assert.equal(shareInstagram(exact),false)
  assert.equal(shareInstagram({...exact,META_INSTAGRAM_TRANSFER:"true"}),false)
})

test("a pin for another owner requires that exact invited beta member and never changes the primary scope",()=>{
  const second=withBrands([{...rodo,ownerId:"second-owner"}])
  assert.deepEqual(metaPilots(second),[])
  assert.deepEqual(metaPilots({...second,UNDA_ACCESS_MODE:"closed-beta",UNDA_BETA_MEMBER_IDS:"owner-1"}),[])
  const both=metaPilots({...second,UNDA_ACCESS_MODE:"closed-beta",UNDA_BETA_MEMBER_IDS:"owner-1,second-owner"})
  assert.equal(both[0]?.ownerId,"owner-1")
  assert.equal(both[1]?.ownerId,"second-owner")
  assert.equal(both[1]?.pageId,rodo.pageId)
  assert.equal(both[1]?.instagram?.id,rodo.instagramId)
  assert.equal(both[1]?.selectable,undefined)
})
