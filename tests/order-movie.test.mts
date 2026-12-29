import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import type { Pool, PoolClient } from "pg"
import { runOrderMovie, startOrderMovie } from "../src/infrastructure/postgres/order-movie"

test("the order director rejects malformed references and impossible captions before reservation",async()=>{
  const db={query(){throw Error("no DB call")}} as unknown as PoolClient
  const ref=randomUUID(), ids=[ref,randomUUID(),randomUUID(),randomUUID()]
  const start=(refs:string[],concept=JSON.stringify({script:"",onScreenText:[]}))=>
    startOrderMovie(db,"owner","brand",randomUUID(),concept,"goal",refs)
  for(const refs of [[],ids,["none"],[ref,ref.toUpperCase()]])assert.equal(await start(refs),false)
  for(const text of ["", "{}", JSON.stringify({script:"ა".repeat(241),onScreenText:[]}),
    JSON.stringify({script:"",onScreenText:[" "]})])assert.equal(await start([ref],text),false)
})

test("an unavailable, already claimed or retired movie cannot invoke a model",async()=>{
  let reads=0
  const pool={async query(){reads++;return {rows:[]}}} as unknown as Pool
  const fail=async():Promise<never>=>{throw Error("unreachable")}
  await runOrderMovie(pool,"owner","brand",randomUUID(),{reason:fail,render:fail})
  assert.equal(reads,1)
})
