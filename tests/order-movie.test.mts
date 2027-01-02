import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import type { Pool, PoolClient } from "pg"
import sharp from "sharp"
import { movieTiming } from "../src/blueprints/social/weekly-planning/movie-timing"
import { assembleMovie } from "../src/infrastructure/omni/studio-montage"
import { runOrderMovie, startOrderMovie } from "../src/infrastructure/postgres/order-movie"
import { clip } from "./omni-fixtures.mjs"

test("the order director rejects malformed references and impossible captions before reservation",async()=>{
  const db={query(){throw Error("no DB call")}} as unknown as PoolClient
  const ref=randomUUID(), ids=[ref,randomUUID(),randomUUID(),randomUUID()]
  const start=(refs:string[],concept=JSON.stringify({script:"",onScreenText:[]}))=>
    startOrderMovie(db,"owner","brand",randomUUID(),concept,"goal",refs)
  for(const refs of [[],ids,["none"],[ref,ref.toUpperCase()]])assert.equal(await start(refs),false)
  for(const text of ["", "{}", JSON.stringify({script:"ა".repeat(241),onScreenText:[]}),
    JSON.stringify({script:"",onScreenText:[" "]})])assert.equal(await start([ref],text),false)
  const segment={seconds:15,speech:"",action:"ფოთოლი ეცემა."}
  const brief={script:"",onScreenText:["ბაღი"],segments:[segment,segment],titleTimes:[{start:22,end:30}]}
  for (const invalid of [
    {...brief,segments:[]}, {...brief,segments:[{...segment,seconds:16}]},
    {...brief,segments:Array(5).fill(segment)}, {...brief,script:"შეცვლილი სიტყვები"},
    {...brief,titleTimes:[]}, {...brief,titleTimes:[{start:22,end:31}]},
    ...[null,1," ","x".repeat(241),"@Voice: fake","<IMAGE_REF_1>"].map(soundCue=>
      ({...brief,segments:[segment,{...segment,soundCue}]})),
    {...brief,segments:[segment,{...segment,unknown:""}]},
    {...brief,onScreenText:["ა","ბ"],titleTimes:[{start:0,end:16},{start:15,end:29}]},
  ]) assert.equal(await start([ref],JSON.stringify(invalid)),false)
})

const cue="შუქი წკაპუნით ქრება. ორი წამი სიჩუმე. შემდეგ ვაშლის ჩაკბეჩის ხმა."
const wordless={seconds:6,speech:"",action:"შუქი ქრება."}

test("speech and sound cues independently require a track in their own clip",async()=>{
  const noTrack=clip(720,6000,false)
  assert.deepEqual(movieTiming([wordless],""),{seconds:6,segments:[wordless]})
  for(const segment of [{...wordless,soundCue:cue},{...wordless,speech:"გამარჯობა.",soundCue:""}]){
    let acceptedEarlierClips=false
    await assert.rejects(assembleMovie([],async cut=>{
      await cut.append(clip(720,6000),{...wordless,soundCue:cue})
      await cut.append(noTrack,wordless)
      await cut.append(noTrack,{...wordless,soundCue:""})
      acceptedEarlierClips=true
      await cut.append(noTrack,segment)
      assert.fail("the last clip needs its own track")
    }),/MOVIE_ORDER_AUDIO/)
    assert.equal(acceptedEarlierClips,true)
  }
})

test("the approved sound reaches a wordless render once and missing audio fails without retry",async t=>{
  const old=process.env.BILLING_MODE
  process.env.BILLING_MODE="flitt-sandbox"
  t.after(()=>{if(old===undefined)delete process.env.BILLING_MODE;else process.env.BILLING_MODE=old})
  const concept=JSON.stringify({script:"",onScreenText:[],titleTimes:[],segments:[{...wordless,soundCue:cue}]})
  const content=await sharp({create:{width:4,height:4,channels:3,background:"red"}}).webp().toBuffer()
  const outcomes:string[]=[],prompts:string[]=[]
  let director=""
  const db={
    async connect(){return db},release(){},
    async query(sql:string,params:string[]=[]){
      if(sql.includes("RETURNING concept"))return {rows:[{concept,refs:[randomUUID()],profile:{},goal:""}]}
      if(sql.includes("SELECT coalesce(bp.name"))return {rows:[{name:"ბაღი"}]}
      if(sql.includes("SELECT a.content"))return {rows:[{content}]}
      if(sql.includes("INSERT INTO model_usage"))outcomes.push(params[4]!)
      if(sql.includes("SET state=$5"))outcomes.push(params[4]!)
      return {rowCount:1,rows:[]}
    },
  }
  await runOrderMovie(db as unknown as Pool,"owner","brand",randomUUID(),{
    reason:async<T,>(call:{prompt:string})=>{
      director=call.prompt
      const shot={seconds:3,action:"შუქი ქრება.",visual:"ოთახი.",sound:"ქარი."}
      return {anchor:"სიბნელე",shots:[shot,shot],speech:"",delivery:"",voice:"",signature:"პაუზა",review:"მოუსმინე."} as T
    },
    render:async({prompt})=>{
      prompts.push(prompt)
      return {video:clip(720,6000,false),width:720,height:1280,seconds:6,audio:false,usage:{},costUsd:1}
    },
  })
  assert.match(director,/no dialogue/)
  assert.doesNotMatch(director,/Empty script means silence/)
  assert.equal(prompts.length,1)
  assert.equal(prompts[0]!.split(cue).length,2)
  assert.match(prompts[0]!,/არავინ ლაპარაკობს/)
  assert.doesNotMatch(prompts[0]!,/ქარი|მოუსმინე/)
  assert.deepEqual(outcomes,["rejected","failed"])
})

test("an unavailable, already claimed or retired movie cannot invoke a model",async()=>{
  let reads=0
  const pool={async query(){reads++;return {rows:[]}}} as unknown as Pool
  const fail=async():Promise<never>=>{throw Error("unreachable")}
  await runOrderMovie(pool,"owner","brand",randomUUID(),{reason:fail,render:fail})
  assert.equal(reads,1)
})
