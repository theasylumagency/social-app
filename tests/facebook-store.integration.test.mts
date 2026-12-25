import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test, { type TestContext } from "node:test"
import { Pool } from "pg"
import type { FBScope } from "../src/infrastructure/meta/facebook-types"
import { FacebookStore } from "../src/infrastructure/postgres/facebook-store"

const database = { skip: !process.env.DATABASE_URL }
const owner = {ownerId:"owner",brandId:"brand-a",sessionId:"session-a",review:false}
const next = {...owner,sessionId:"session-a2"}
const another = {...owner,brandId:"brand-c"}
const foreign = {ownerId:"foreign",brandId:"brand-b",sessionId:"session-b",review:false}
const review = {ownerId:"review",brandId:"review",sessionId:"c".repeat(64),review:true}
const page = {id:"151",name:"Sample",businessId:"25",businessName:"Sample business"}
const connection = {page,token:"mock-page-token-test-only"}
const userToken = "mock-user-token-test-only"
const result = {permalink:"https://www.facebook.com/151/posts/175",reactions:0,comments:3,shares:1,views:null,reach:null}
const asset = {bytes:Buffer.from([255,216,255,224,20,255,217]),mime:"image/jpeg"}
const png = {bytes:Buffer.from([137,80,78,71,13,10,26,10,0]),mime:"image/png"}
const cards = [
  {title:"გეგმა",link:"https://unda.pro",photo:asset},
  {title:"პოსტი",link:"https://unda.pro",photo:png}
]
const inMinutes = (minutes:number) => new Date(Date.now()+minutes*60000).toISOString()

async function setup(t:TestContext){
  const schema="direct_"+randomUUID().replaceAll("-","")
  const db=new Pool({connectionString:process.env.DATABASE_URL})
  await db.query("CREATE SCHEMA "+schema)
  const pool=new Pool({connectionString:process.env.DATABASE_URL, options:"-c search_path="+schema})
  t.after(async()=>{await pool.end();await db.query("DROP SCHEMA "+schema+" CASCADE");await db.end()})
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name,schema)
  const dir=new URL("../db/migrations/",import.meta.url)
  for(const name of (await readdir(dir)).filter(n=>n.endsWith(".sql")).sort()){
    await pool.query(await readFile(new URL(name,dir),"utf8"))
  }
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES
    ('owner','Owner','a@example.test',true),('foreign','Foreign','b@example.test',true);
    INSERT INTO auth_session(id,"userId",token,"updatedAt","expiresAt") VALUES
    ('session-a','owner','sa',now(),now()+interval '1 day'),
    ('session-a2','owner','sa2',now(),now()+interval '1 day'),
    ('session-b','foreign','sb',now(),now()+interval '1 day');
    INSERT INTO workspaces(id,owner_user_id) VALUES ('a','owner'),('b','foreign');
    INSERT INTO brands(id,workspace_id,created_at) VALUES ('brand-a','a',now()),('brand-b','b',now()),('brand-c','a',now());
    INSERT INTO brand_profiles(brand_id,name) VALUES ('brand-a','First');`)
  const key=randomBytes(32).toString("base64")
  const store=new FacebookStore(pool,key)
  const choose=async(s:FBScope=owner)=>{
    const state=await store.start(s)
    assert.match(state,/^fb_[\w-]{40}$/)
    assert.equal(await store.consume(s,state),true)
    return store.select(s,userToken)
  }
  const connect=async(s:FBScope=owner,p=connection)=>{
    const choice=await choose(s)
    assert.equal(await store.take(s,choice),userToken)
    await store.bind(s,p)
    assert.deepEqual(await store.connection(s),p)
  }
  return {pool,key,store,choose,connect}
}

test("direct OAuth state and encrypted selection are single-use, scoped and durable across replicas",database,async t=>{
  const {pool,key,store}=await setup(t)
  const second=new FacebookStore(pool,key)
  const state=await store.start(owner)
  for(const scope of [foreign,next,another,review])assert.equal(await store.consume(scope,state),false)
  const attempts=await Promise.all([store.consume(owner,state),second.consume(owner,state)])
  assert.equal(attempts.filter(Boolean).length,1)
  const accepted=attempts[0]?store:second
  await assert.rejects(accepted.select({...owner},userToken))
  const choice=await accepted.select(owner,userToken)
  assert.match(choice,/^[\w-]{43}$/)
  await assert.rejects(accepted.select(owner,userToken))
  for(const scope of [foreign,next,another,review])assert.equal(await second.take(scope,choice),null)
  const row=(await pool.query("SELECT * FROM facebook_authorizations")).rows[0]
  assert.equal(row.ciphertext.includes(Buffer.from(userToken)),false)
  assert.equal(await second.peek(owner,choice),userToken)
  assert.equal(await new FacebookStore(pool,randomBytes(32).toString("base64")).peek(owner,choice),null)
  await assert.rejects(second.bind(owner,connection))
  const redeemed=await Promise.all([store.take(owner,choice),second.take(owner,choice)])
  assert.deepEqual(redeemed.filter(Boolean),[userToken])
  const receipt=redeemed[0]?store:second
  await receipt.bind(owner,connection)
  await assert.rejects(receipt.bind(owner,connection))
  assert.equal((await pool.query("SELECT ciphertext FROM facebook_authorizations")).rows[0].ciphertext,null)
  const bound=(await pool.query("SELECT ciphertext FROM facebook_spaces")).rows[0]
  assert.equal(bound.ciphertext.includes(Buffer.from(connection.token)),false)
  assert.deepEqual(await second.connection(next),connection)
  await pool.query("UPDATE facebook_spaces SET page=jsonb_set(page,'{id}','\"991\"'::jsonb)")
  assert.equal(await store.connection(owner),null)
})

test("one publication claim, no resends, page-bound measurements retained without a credential",database,async t=>{
  const {pool,key,store,connect}=await setup(t)
  const second=new FacebookStore(pool,key)
  await connect()
  const draft=await store.draft(owner,page.id,"გავტესტოთ",asset)
  assert.equal(draft.status,"draft")
  assert.equal("scheduledAt" in draft,false)
  assert.equal("cards" in draft,false)
  assert.equal(draft.photo,true)
  assert.deepEqual(await second.photo(next,draft.id),asset)
  assert.deepEqual(await store.list(owner),[draft])
  assert.equal(await store.claim(owner,draft.id,"100"),false)
  await assert.rejects(store.measured(owner,draft.id,result))
  await assert.rejects(store.finish(owner,draft.id,"published","151_175"))
  const claims=await Promise.all(Array.from({length:8},(_,i)=>(i%2?store:second).claim(owner,draft.id,page.id)))
  assert.equal(claims.filter(Boolean).length,1)
  await assert.rejects(store.finish(owner,draft.id,"published","900_175"))
  await assert.rejects(store.finish(owner,draft.id,"scheduled","151_175"))
  await store.finish(owner,draft.id,"published","151_175")
  await assert.rejects(store.finish(owner,draft.id,"rejected",null))
  assert.equal(await store.claim(owner,draft.id,page.id),false)
  await store.measured(owner,draft.id,result)
  await assert.rejects(store.measured(owner,draft.id,{...result,permalink:"https://example.test/"}))
  assert.equal(await second.disconnect(next,"100"),false)
  assert.equal(await second.disconnect(next,page.id),true)
  assert.equal(await store.connection(owner),null)
  const post=await store.post(owner,draft.id)
  assert.deepEqual(post?.result,result)
  assert.equal(post?.status,"published")
  assert.ok(post?.measuredAt)
  await assert.rejects(second.measured(next,draft.id,result))
  assert.equal((await pool.query("SELECT ciphertext FROM facebook_spaces")).rows[0].ciphertext,null)
  assert.equal((await pool.query("SELECT 1 FROM social_provider_account_bindings")).rowCount,0)
})

test("foreign owners, old sessions, archived or transferred brands cannot read or publish",database,async t=>{
  const {pool,store,connect}=await setup(t)
  await connect()
  await connect(foreign)
  await connect(another)
  const draft=await store.draft(owner,page.id,"Draft",asset)
  const hidden=async(s:FBScope)=>{
    assert.deepEqual(await store.list(s),[])
    assert.equal(await store.photo(s,draft.id),null)
    assert.equal(await store.post(s,draft.id),null)
    assert.equal(await store.claim(s,draft.id,page.id),false)
  }
  await hidden(foreign)
  await hidden(another)
  await hidden({...owner,sessionId:foreign.sessionId})
  await assert.rejects(store.start({...owner,brandId:foreign.brandId}))
  await pool.query("UPDATE brand_profiles SET archived=true")
  await hidden(owner)
  await pool.query("UPDATE brand_profiles SET archived=false; UPDATE brands SET workspace_id='b' WHERE id='brand-a'")
  await hidden(owner)
  await hidden({...foreign,brandId:"brand-a"})
  await pool.query("UPDATE brands SET workspace_id='a' WHERE id='brand-a'; UPDATE auth_session SET \"expiresAt\"=now() WHERE id='session-a'")
  await hidden(owner)
  assert.equal(await store.connection(owner),null)
  assert.deepEqual(await store.connection(next),connection)
  await pool.query("UPDATE auth_user SET \"emailVerified\"=false WHERE id='owner'")
  await hidden(next)
})

test("reviewer grant and media expire together, and logout purges only that isolated scope",database,async t=>{
  const {pool,store,connect}=await setup(t)
  const other={...review,sessionId:"a".repeat(64)}
  await connect(owner)
  await connect(review)
  const draft=await store.draft(review,page.id,"Review",asset)
  await assert.rejects(store.start({...review,brandId:owner.brandId}))
  assert.equal(await store.photo(owner,draft.id),null)
  assert.equal(await store.connection(other),null)
  await connect(other)
  await store.clearReview(review.sessionId)
  assert.equal(await store.connection(review),null)
  assert.equal(await store.photo(review,draft.id),null)
  assert.deepEqual(await store.connection(other),connection)
  await pool.query("UPDATE facebook_spaces SET expires_at=now() WHERE owner_id IS NULL")
  assert.equal(await store.connection(other),null)
  await store.purge()
  assert.equal((await pool.query("SELECT 1 FROM facebook_spaces")).rowCount,1)
  assert.equal((await pool.query("SELECT 1 FROM facebook_posts")).rowCount,0)
  assert.deepEqual(await store.connection(owner),connection)
})

test("superseded, expired and revoked choices cannot rebind an account",database,async t=>{
  const {pool,store,choose,connect}=await setup(t)
  await connect()
  const choice=await choose()
  const latest=await choose()
  assert.equal(await store.peek(owner,choice),null)
  await pool.query("UPDATE facebook_authorizations SET expires_at=now() WHERE phase='selecting'")
  assert.equal(await store.take(owner,latest),null)
  await store.purge()
  assert.equal((await pool.query("SELECT 1 FROM facebook_authorizations WHERE ciphertext IS NOT NULL")).rowCount,0)
  const attempt=await store.start(owner)
  await pool.query("UPDATE facebook_authorizations SET expires_at=now() WHERE phase='pending'")
  assert.equal(await store.consume(owner,attempt),false)
  assert.equal(await store.take(owner,await choose()),userToken)
  assert.equal(await store.disconnect(next,page.id),true)
  await assert.rejects(store.bind(owner,connection))
  assert.equal(await store.connection(owner),null)
})

test("unknown and rejected sends are final, and a changed page cannot take another page's draft",database,async t=>{
  const {pool,store,connect}=await setup(t)
  await connect()
  const draft=await store.draft(owner,page.id,"Draft",null)
  await connect(owner,{...connection,page:{...page,id:"400"}})
  assert.equal(await store.claim(owner,draft.id,page.id),false)
  assert.equal(await store.claim(owner,draft.id,"400"),false)
  for(const state of ["unknown","rejected"] as const){
    const post=await store.draft(owner,"400",state,null)
    assert.equal(await store.claim(owner,post.id,"400"),true)
    if(state==="unknown"){
      await pool.query("UPDATE facebook_posts SET claimed_at=now()-interval '4 minutes' WHERE id=$1",[post.id])
      assert.equal((await store.post(owner,post.id))?.status,"unknown")
    }
    await store.finish(owner,post.id,state,null)
    assert.equal((await store.post(owner,post.id))?.status,state)
    assert.equal(await store.claim(owner,post.id,"400"),false)
  }
  for(let i=0;i<22;i++)await store.draft(owner,"400","Draft "+i,null)
  assert.equal((await store.list(owner)).length,20)
  assert.equal((await store.list(owner))[0]?.message,"Draft 21")
  await assert.rejects(store.draft(owner,"400","A".repeat(5001),null))
  await assert.rejects(store.draft(owner,"400","Large",{bytes:new Uint8Array(4000001),mime:"image/jpeg"}))
})

test("the same content cannot race across two previews or be resent after an unknown result",database,async t=>{
  const {pool,store,connect,key}=await setup(t)
  await connect()
  const peer=new FacebookStore(pool,key)
  const first=await store.draft(owner,page.id,"Duplicate",asset)
  const twin=await peer.draft(next,page.id,"Duplicate",asset)
  const claims=await Promise.all([store.claim(owner,first.id,page.id),peer.claim(next,twin.id,page.id)])
  assert.equal(claims.filter(Boolean).length,1)
  const [sent,blocked]=claims[0]?[first,twin] as const:[twin,first] as const
  await store.finish(owner,sent.id,"published","151_190")
  assert.equal(await store.claim(owner,blocked.id,page.id),false)
  const different=await peer.draft(next,page.id,"Duplicate",null)
  assert.equal(await peer.claim(next,different.id,page.id),true)
  await peer.finish(next,different.id,"rejected",null)
  await pool.query("UPDATE facebook_posts SET published_at=now()-interval '11 minutes' WHERE id=$1",[sent.id])
  assert.equal(await store.claim(owner,blocked.id,page.id),true)
  await store.finish(owner,blocked.id,"unknown",null)
  await pool.query("UPDATE facebook_posts SET claimed_at=now()-interval '15 minutes' WHERE id=$1",[blocked.id])
  const third=await peer.draft(next,page.id,"Duplicate",asset)
  assert.equal(await peer.claim(next,third.id,page.id),false)
  const noPhoto=await peer.draft(next,page.id,"Duplicate",null)
  assert.equal(await peer.claim(next,noPhoto.id,page.id),true)
})

test("the 25-draft rolling limit is shared by sessions but isolated by brand",database,async t=>{
  const {pool,store,connect}=await setup(t)
  await connect()
  await connect(another)
  const attempts=await Promise.allSettled(Array.from({length:28},(_,i)=>store.draft(i%2?owner:next,page.id,"test "+i,null)))
  assert.equal(attempts.filter(r=>r.status==="fulfilled").length,25)
  await assert.rejects(store.draft(owner,page.id,"blocked",null),/rate limited/)
  await assert.rejects(store.draft(next,page.id,"blocked",null,{cards}),/rate limited/)
  await assert.rejects(store.draft(next,page.id,"",asset,{story:true}),/rate limited/)
  assert.equal((await pool.query("SELECT 1 FROM facebook_card_media")).rowCount,0)
  assert.ok(await store.draft(another,page.id,"allowed",null))
  await pool.query("UPDATE facebook_posts SET created_at=now()-interval '61 minutes'")
  assert.ok(await store.draft(next,page.id,"after",null))
})

test("a photo Story stores an isolated JPEG, deduplicates approvals and records the Page receipt",database,async t=>{
  const {pool,store,key,connect}=await setup(t)
  for(const s of [owner,review,foreign,another])await connect(s)
  const peer=new FacebookStore(pool,key)
  const copy={...asset,bytes:Buffer.from(asset.bytes)}
  const pending=store.draft(owner,page.id,"",copy,{story:true})
  copy.bytes.fill(0)
  const first=await pending
  assert.equal(first.story,true)
  assert.equal(first.message,"")
  assert.equal(first.photo,true)
  assert.equal("publishedAt" in first,false)
  assert.equal("scheduledAt" in first,false)
  assert.equal("cards" in first,false)
  assert.deepEqual(await peer.list(next),[first])
  assert.deepEqual(await peer.photo(next,first.id),asset)
  for(const s of [review,foreign,another]){
    assert.equal(await peer.photo(s,first.id),null)
    assert.equal(await peer.post(s,first.id),null)
    assert.equal(await peer.claim(s,first.id,page.id),false)
  }
  assert.equal((await pool.query("SELECT 1 FROM facebook_card_media")).rowCount,0)
  const feed=await store.draft(owner,page.id,"Feed",asset)
  assert.equal("story" in feed,false)
  assert.equal(await store.claim(owner,feed.id,page.id),true)
  await store.finish(owner,feed.id,"published","151_181")
  const second=await peer.draft(next,page.id,"",asset,{story:true})
  const claims=await Promise.all([store.claim(owner,first.id,page.id),peer.claim(next,second.id,page.id)])
  assert.equal(claims.filter(Boolean).length,1)
  const sent=claims[0]?first:second
  await assert.rejects(store.finish(owner,sent.id,"published","900_182"))
  await assert.rejects(store.finish(owner,sent.id,"scheduled","151_182"))
  await store.finish(owner,sent.id,"published","151_182")
  const published=await peer.post(next,sent.id)
  assert.ok(published?.publishedAt)
  assert.equal(new Date(published.publishedAt).toISOString(),published.publishedAt)
  assert.deepEqual(published,{...sent,status:"published",postId:"151_182",publishedAt:published.publishedAt})
  assert.equal(await peer.claim(next,first.id,page.id),false)
  assert.equal(await peer.claim(next,second.id,page.id),false)
  const counts={...result,permalink:null,views:0,shares:null}
  await peer.measured(next,sent.id,counts)
  assert.deepEqual((await store.post(owner,sent.id))?.result,counts)
})

test("only a member's immediate, captionless JPEG may be a Story, and regular posts still need text",database,async t=>{
  const {pool,store,connect}=await setup(t)
  await connect()
  await connect(review)
  await assert.rejects(store.draft(owner,page.id,"",asset))
  await assert.rejects(store.draft(owner,page.id," ",null,{story:false}))
  await assert.rejects(store.draft(review,page.id,"",asset,{story:true}))
  await assert.rejects(store.draft(owner,page.id,"caption",asset,{story:true}))
  await assert.rejects(store.draft(owner,page.id,"",null,{story:true}))
  await assert.rejects(store.draft(owner,page.id,"",png,{story:true}))
  await assert.rejects(store.draft(owner,page.id,"",asset,{story:true,scheduledAt:inMinutes(90)}))
  await assert.rejects(store.draft(owner,page.id,"",asset,{story:true,cards}))
  assert.deepEqual(await store.list(owner),[])
  const draft=await store.draft(owner,page.id,"",asset,{story:true})
  for(const change of ["message='caption'","photo_story=false","photo=NULL,mime=NULL",
    "mime='image/png'","photo=decode('ffff','hex')","scheduled_at=now()+interval '1 hour'"]){
    await assert.rejects(pool.query("UPDATE facebook_posts SET "+change+" WHERE id=$1",[draft.id]),
      {code:"23514",constraint:"facebook_posts_photo_story_check"})
  }
  assert.deepEqual(await store.post(owner,draft.id),draft)
})

test("an immutable carousel exposes only approved card media for a bounded lifetime",database,async t=>{
  const {pool,store,connect,key}=await setup(t)
  const replica=new FacebookStore(pool,key)
  for(const s of [owner,foreign,another,review])await connect(s)
  const copy=cards.map(c=>({...c,photo:{...c.photo,bytes:Buffer.from(c.photo.bytes)}}))
  const pending=store.draft(owner,page.id,"ჩვენი კვირა",null,{cards:copy})
  copy[0]!.title="Changed"
  copy[0]!.photo.bytes.fill(0)
  const draft=await pending
  assert.equal(draft.photo,false)
  assert.deepEqual(await replica.list(next),[draft])
  assert.equal(await replica.photo(next,draft.id),null)
  assert.equal(draft.cards?.length,2)
  const image=draft.cards![0]!.image
  const other=draft.cards![1]!.image
  assert.match(image,/^[A-Za-z0-9_-]{43}$/)
  assert.notEqual(image,other)
  assert.deepEqual(draft.cards!.map(({title,link})=>({title,link})),cards.map(({title,link})=>({title,link})))
  assert.ok(!JSON.stringify(draft).includes("bytes"))
  for(const s of [review,foreign,another,{...owner,sessionId:foreign.sessionId}])assert.equal(await store.cardPhoto(s,image),null)
  assert.deepEqual(await replica.cardPhoto(next,image),asset)
  assert.deepEqual(await replica.cardPhoto(next,other),png)
  assert.equal(await store.publicPhoto(image),null)
  assert.equal(await store.claim(foreign,draft.id,page.id),false)
  assert.equal(await store.claim(owner,draft.id,page.id),true)
  assert.equal(await store.publicPhoto(draft.id),null)
  assert.equal(await store.publicPhoto(image+"X"),null)
  assert.equal(await store.publicPhoto("a".repeat(43)),null)
  assert.deepEqual(await replica.publicPhoto(image),asset)
  assert.deepEqual(await replica.publicPhoto(other),png)
  await store.finish(owner,draft.id,"published","151_176")
  assert.deepEqual(await replica.publicPhoto(image),asset)
  await pool.query("UPDATE brand_profiles SET archived=true")
  assert.equal(await store.publicPhoto(image),null)
  await pool.query("UPDATE brand_profiles SET archived=false")
  await store.disconnect(owner,page.id)
  assert.equal(await store.publicPhoto(image),null)
  await connect()
  await pool.query("UPDATE facebook_posts SET claimed_at=now()-interval '49 hours'")
  assert.equal(await store.publicPhoto(image),null)
  assert.deepEqual(await store.cardPhoto(next,image),asset)
  await pool.query("DELETE FROM facebook_posts WHERE id=$1",[draft.id])
  assert.equal((await pool.query("SELECT 1 FROM facebook_card_media")).rowCount,0)
})

test("gallery first use is atomic, brand-scoped and never charges or recounts a visual",database,async t=>{
  const {pool,store,connect}=await setup(t)
  await connect()
  await connect(review)
  async function visual(workspace="a",brand="brand-a",status="succeeded",withAsset=true){
    const id=randomUUID()
    await pool.query(`INSERT INTO visual_generations(id,workspace_id,brand_id,request_id,request_fingerprint,
        prompt,model,quality,aspect_ratio,request_kind,status,completed_at,metadata)
      VALUES ($1,$2,$3,$4,'test','test','test','low','1:1','generate',$5,now(),'{"project":"Keep"}')`,
      [id,workspace,brand,randomUUID(),status])
    if(withAsset)await pool.query("INSERT INTO visual_assets(generation_id,content,width,height) VALUES ($1,$2,10,10)",[id,asset.bytes])
    return id
  }
  const metadata=async(id:string)=>(await pool.query("SELECT metadata FROM visual_generations WHERE id=$1",[id])).rows[0].metadata
  const first=await visual(),second=await visual()
  const invalid=[randomUUID(),await visual("b","brand-b"),await visual("a","brand-c"),await visual("b","brand-a"),
    await visual("a","brand-a","failed"),await visual("a","brand-a","succeeded",false)]
  for(const id of invalid){
    await assert.rejects(store.draft(owner,page.id,"Invalid carousel",null,{cards,visualIds:[first,id]}))
    await assert.rejects(store.draft(owner,page.id,"",asset,{story:true,visualIds:[id]}))
  }
  await assert.rejects(store.draft(review,page.id,"Review",asset,{visualIds:[first]}))
  await assert.rejects(store.draft(owner,page.id,"No photo",null,{visualIds:[first]}))
  await assert.rejects(store.draft(owner,page.id,"Too many",asset,{visualIds:[first,second]}))
  await assert.rejects(store.draft(owner,page.id,"Invalid",asset,{visualIds:["bad-id"]}))
  await assert.rejects(store.draft(owner,page.id,"Repeated",null,{cards,visualIds:[first,first.toUpperCase()]}))
  await pool.query("UPDATE brand_profiles SET archived=true")
  await assert.rejects(store.draft(owner,page.id,"Archived",asset,{visualIds:[first]}))
  await pool.query("UPDATE brand_profiles SET archived=false")
  for(const table of ["facebook_posts","facebook_card_media"]){
    assert.equal((await pool.query("SELECT 1 FROM "+table)).rowCount,0)
  }
  assert.equal((await pool.query("SELECT 1 FROM visual_generations WHERE metadata ? 'firstAttachedAt'")).rowCount,0)
  const single=await store.draft(owner,page.id,"Single",asset,{visualIds:[first.toUpperCase()]})
  assert.equal("visualIds" in single,false)
  const used=await metadata(first)
  assert.ok(Number.isFinite(Date.parse(used.firstAttachedAt)))
  assert.equal(used.firstAttachedBrandId,owner.brandId)
  assert.equal(used.project,"Keep")
  assert.deepEqual(await metadata(second),{project:"Keep"})
  await store.draft(next,page.id,"Carousel",null,{cards,visualIds:[first,second]})
  assert.deepEqual(await metadata(first),used)
  assert.equal((await metadata(second)).firstAttachedBrandId,owner.brandId)
  await store.draft(owner,page.id,"Retain photo",await store.photo(owner,single.id))
  await store.draft(owner,page.id,"",asset,{story:true,visualIds:[first]})
  assert.deepEqual(await metadata(first),used)
  assert.equal((await pool.query("SELECT 1 FROM visual_generations WHERE metadata ? 'firstAttachedAt'")).rowCount,2)
  assert.equal((await pool.query("SELECT 1 FROM visual_credit_ledger")).rowCount,0)
})

test("an accepted schedule needs a matching page and Graph receipt before measurements",database,async t=>{
  const {store,pool,connect,key}=await setup(t)
  const replica=new FacebookStore(pool,key)
  await connect()
  await connect(foreign)
  const scheduledAt=inMinutes(90)
  const first=await store.draft(owner,page.id,"გეგმა",null,{cards,scheduledAt})
  const twin=await replica.draft(next,page.id,"გეგმა",null,{cards})
  assert.notEqual(first.cards![0]!.image,twin.cards![0]!.image)
  assert.equal(first.scheduledAt,scheduledAt)
  assert.equal(await store.claim(owner,first.id,page.id),true)
  await assert.rejects(store.finish(owner,first.id,"published","151_175"))
  await assert.rejects(store.finish(owner,first.id,"scheduled",null))
  await assert.rejects(store.finish(owner,first.id,"scheduled","900_175"))
  await store.finish(owner,first.id,"scheduled","151_175")
  assert.deepEqual(await replica.post(next,first.id),{...first,status:"scheduled",postId:"151_175"})
  await assert.rejects(replica.measured(next,first.id,result))
  await pool.query("UPDATE facebook_posts SET claimed_at=now()-interval '50 hours' WHERE id=$1",[first.id])
  assert.deepEqual(await replica.publicPhoto(first.cards![0]!.image),asset)
  assert.equal(await replica.publicPhoto(twin.cards![0]!.image),null)
  assert.equal(await replica.claim(next,twin.id,page.id),false)
  assert.equal(await replica.confirmPublished(foreign,first.id,"151_175"),false)
  assert.equal(await replica.confirmPublished(next,first.id,"151_176"),false)
  await connect(owner,{...connection,page:{...page,businessId:"402"}})
  assert.equal(await replica.confirmPublished(next,first.id,"151_175"),false)
  assert.equal(await replica.publicPhoto(first.cards![0]!.image),null)
  await connect()
  const confirmations=await Promise.all([
    store.confirmPublished(owner,first.id,"151_175"),replica.confirmPublished(next,first.id,"151_175")
  ])
  assert.equal(confirmations.filter(Boolean).length,1)
  await store.measured(owner,first.id,result)
  assert.equal((await replica.post(next,first.id))?.status,"published")
  assert.equal(await replica.claim(next,twin.id,page.id),false)
  const reordered=await store.draft(owner,page.id,"გეგმა",null,{cards:[...cards].reverse()})
  assert.equal(await store.claim(owner,reordered.id,page.id),true)
  await store.finish(owner,reordered.id,"rejected",null)
  assert.equal(await replica.publicPhoto(reordered.cards![0]!.image),null)
  const changed=await store.draft(owner,page.id,"გეგმა",null,{cards:cards.map(c=>({...c,photo:png}))})
  assert.equal(await store.claim(owner,changed.id,page.id),true)
  await store.finish(owner,changed.id,"unknown",null)
  assert.deepEqual(await replica.publicPhoto(changed.cards![0]!.image),png)
})

test("schedule and card input fails closed, including a stale preview at approval time",database,async t=>{
  const {store,pool,connect}=await setup(t)
  await connect()
  await connect(review)
  const scheduledAt=inMinutes(40)
  await assert.rejects(store.draft(review,page.id,"Review",null,{cards}))
  await assert.rejects(store.draft(review,page.id,"Review",null,{scheduledAt}))
  await assert.rejects(store.draft(owner,page.id,"Combined",asset,{cards}))
  for(const invalid of [[],cards.slice(1),[...cards,...cards,...cards]]){
    await assert.rejects(store.draft(owner,page.id,"Count",null,{cards:invalid}))
  }
  for(const invalid of [
    {title:" "},{title:"🌝".repeat(71)},{link:"https://unda.pro.example.net/"},
    {link:"https://example.net@unda.pro/"},{link:"http://unda.pro/"},{link:"https://unda.pro:443/"},
    {photo:{...asset,mime:"image/png"}},{photo:{...asset,bytes:Buffer.alloc(4000001)}}
  ]){
    await assert.rejects(store.draft(owner,page.id,"Invalid card",null,{cards:[...cards,{...cards[0]!,...invalid}]}))
  }
  for(const invalid of ["",inMinutes(-60),inMinutes(8),inMinutes(31*1440),scheduledAt.slice(0,19)]){
    await assert.rejects(store.draft(owner,page.id,"Invalid schedule",null,{scheduledAt:invalid}))
  }
  assert.deepEqual(await store.list(owner),[])
  const stale=await store.draft(owner,page.id,"Later",asset,{scheduledAt})
  await pool.query("UPDATE facebook_posts SET scheduled_at=now()+interval '9 minutes'")
  assert.equal(await store.claim(owner,stale.id,page.id),false)
  assert.equal((await store.post(owner,stale.id))?.status,"draft")
  const broken=await store.draft(owner,page.id,"Missing attachment",null,{cards})
  await pool.query("DELETE FROM facebook_card_media WHERE image=$1",[broken.cards![1]!.image])
  assert.equal(await store.claim(owner,broken.id,page.id),false)
  assert.equal(await store.publicPhoto(broken.cards![0]!.image),null)
  const valid=await store.draft(owner,page.id,"Later",asset,{scheduledAt})
  assert.deepEqual(await store.photo(owner,valid.id),asset)
  assert.equal(await store.claim(owner,valid.id,page.id),true)
  await store.finish(owner,valid.id,"scheduled","151_189")
  assert.equal((await store.post(owner,valid.id))?.status,"scheduled")
})
