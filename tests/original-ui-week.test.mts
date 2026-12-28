import test from "node:test"
import assert from "node:assert/strict"
import {parseWeek} from "../src/lib/brand/week"

test("weekly video links round trip on original video placements only",()=>{
  const form=new FormData()
  const id="c9696be4-18b7-4747-9206-38d2f1588215"
  const item={date:"2026-12-29",title:"სახელოსნო",why:"დემონსტრაცია",channel:"instagram",format:"reel",videoSource:"original"}
  form.set("action","weekly.edit")
  form.set("reason","ვიდეო დავამატე")
  form.set("version","a".repeat(64))
  function edit(extra:Record<string,unknown>){
    form.set("edit",JSON.stringify({focus:"გაცნობა",stage:0,items:[{...item,...extra}]}))
    return parseWeek(form,"2026-12-28",new Date("2026-12-28T08:00:00Z"))
  }
  for(const format of ["reel","video_story","video"]){
    const result=edit({videoId:id,format})
    assert.ok(result?.action==="edit")
    assert.deepEqual(result.edit.items,[{...item,format,videoId:id}])
  }
  assert.equal(edit({videoId:id,videoSource:"illustrative"}),null)
  assert.equal(edit({videoId:id,format:"image"}),null)
  assert.equal(edit({videoId:id,videoSource:undefined}),null)
  for(const videoId of [null,[],id.toUpperCase(),1,"x",""])assert.equal(edit({videoId}),null)
  assert.ok(edit({}),"a missing upload is allowed while the rest of the plan advances")
})
