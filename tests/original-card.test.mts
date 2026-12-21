import assert from "node:assert/strict"
import test from "node:test"
import sharp from "sharp"
import { assembleOriginalCard, sha256, verifyOriginalCard, type OriginalPlan } from "../src/infrastructure/visuals/original-card"

const size = { width: 61, height: 69, channels: 3 as const }
const pixel = (x: number, y: number) => 3 * (y * size.width + x)
const png = (rgb: Buffer) => sharp(rgb, { raw: size }).png().toBuffer()
const plate = await png(Buffer.alloc(61*69*3, 196))
const rgb = Buffer.alloc(61*69*3)
for (let y=0;y<69;y++) for(let x=0;x<61;x++) {
  rgb.writeUIntBE(0x102040 + x*1011 + y*319, pixel(x,y), 3)
}
const source = await png(rgb)
const plan: OriginalPlan = {
  sourceSHA256: sha256(source),
  frame: { left: 4, top: 5, width: 52, height: 59 },
  crop: { left: 2, top: 2, width: 34, height: 27 },
  matte: "#f6f3eb",
}
const card = await assembleOriginalCard(source, plate, plan)
const {left,top,width,height} = card.audit.region
const raw = (img: Buffer) => sharp(img).raw().toBuffer()
test("native detail, exact crop, untouched plate and all four matte gutters",async()=>{
  assert.deepEqual(card.audit.region,{ left:13, top:21,width:34,height:27 })
  const result = await raw(card.png)
  for(let y=0;y<69;y++) for(let x=0;x<61;x++){
    const art = x>=13 && x<47 && y>=21 && y<48
    assert.equal(result.readUIntBE(pixel(x,y),3),art ? rgb.readUIntBE(pixel(x-11,y-19),3)
      : x>=4 && x<56 && y>=5 && y<64 ? 0xf6f3eb : 0xc4c4c4)
  }
  assert.equal(card.audit.referenceRGB,card.audit.exportedRGB)
})
test("wide and tall fills keep aspect ratio at one common scale",async()=>{
  for (const [w,h,aw,ah] of [[30,59,30,34],[52,25,22,25]] as const) {
    const {audit} = await assembleOriginalCard(source,plate,{
      sourceSHA256:sha256(source),frame:{left:4,top:5,width:w,height:h},matte:"#ffffff"
    })
    assert.equal(audit.region.width,aw)
    assert.equal(audit.region.height,ah)
    assert.deepEqual(audit.repeats,{top:0,bottom:0,left:0,right:0})
  }
})
test("wrong pinned master, out-of-bounds crop/frame and non-PNG final are rejected",async()=>{
  await assert.rejects(assembleOriginalCard(plate,plate,plan), /SHA-256/)
  await assert.rejects(assembleOriginalCard(source,plate,{...plan,crop:{...plan.crop!,left:-1}}), /crop/)
  await assert.rejects(assembleOriginalCard(source,plate,{...plan,frame:{...plan.frame,top:20}}), /frame/)
  const lossy = await sharp(card.png).jpeg().toBuffer()
  await assert.rejects(verifyOriginalCard(source,plate,plan,lossy), /PNG/)
})
for (const axis of ["top","bottom","left","right"]) {
  test("reject copies at "+axis+" inside art and outside it in the matte", async()=>{
    for(const sign of [-1,1]){
      const b=await raw(card.png)
      const vertical=axis==="left"||axis==="right"
      const delta=(axis==="left"||axis==="top")?sign:-sign
      for(let i=0;i<(vertical?height:width);i++){
        const x=vertical?(axis==="left"?left:left+width-1):left+i
        const y=!vertical?(axis==="top"?top:top+height-1):top+i
        const p=pixel(x,y)
        b.copy(b,pixel(x+(vertical?delta:0),y+(vertical?0:delta)),p,p+3)
      }
      await assert.rejects(verifyOriginalCard(source,plate,plan,await png(b)), sign===1?new RegExp("edge mismatch: "+axis):/matte/)
    }
  })
}
test("changed pixel inside art or beyond the whole frame is caught after encoding",async()=>{
  for (const [i,re] of [[pixel(20,25),/Artwork pixels/],[pixel(0,1),/outside frame/]] as const){
    const b=await raw(card.png)
    b[i]=b[i]! ^ 1
    await assert.rejects(verifyOriginalCard(source,plate,plan,await png(b)),re)
  }
})
test("legitimate repeats in the actual painting remain, with nonzero diagnostic",async()=>{
  const flat=await assembleOriginalCard(plate,plate,{...plan,sourceSHA256:sha256(plate)})
  assert.equal(flat.audit.repeats.top,height-1)
  assert.equal(flat.audit.repeats.left,width-1)
})
