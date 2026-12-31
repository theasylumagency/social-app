import { existsSync } from "node:fs"
import sharp from "sharp"
import type { GeneratedVisual } from "../visuals/types"
import type { CardPlacement } from "./order-types"

type Copy = {heading:string;body:string;placement?:CardPlacement}
const fonts=[
  {family:"Noto Sans Georgian",regular:"/usr/share/fonts/truetype/noto/NotoSansGeorgian-Regular.ttf",bold:"/usr/share/fonts/truetype/noto/NotoSansGeorgian-Bold.ttf"},
  {family:"DejaVu Sans",regular:"/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",bold:"/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"},
]

// Pango accepts markup, so every customer character must remain literal.
const escapeText=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")

// Compare local contrast at the two edges only when the author left the choice
// open. No crop or second generation. Old committed cards keep their placement.
async function quietEdge(source:ReturnType<typeof sharp>) {
  const size=48
  const pixels=await source.clone().resize(size,size,{fit:"fill"}).removeAlpha().greyscale().raw().toBuffer()
  function variation(start:number) {
    let sum=0
    for(let y=start+1;y<start+16;y++)for(let x=1;x<size;x++){
      const i=y*size+x
      sum+=Math.abs(pixels[i]!-pixels[i-1]!)+Math.abs(pixels[i]!-pixels[i-size]!)
    }
    return sum
  }
  return variation(0)<variation(size-16) ? "top" : "bottom"
}

async function typeset(copy:Copy,width:number,height:number,atTop:boolean) {
  const family=fonts.find(f=>existsSync(f.regular)&&existsSync(f.bold))
  if(!family || family.family==="DejaVu Sans" && /[Ა-Ჿ]/u.test(copy.heading+copy.body))
    throw Error("CARD_FONT_UNAVAILABLE")
  const inset=Math.round(width*.065)
  // Keep type clear of story controls at either edge.
  const margin=Math.round(height*(height/width>1.55 ? .16 : .065))
  const usable=width-2*inset
  const render=(line:string,heading:boolean,px:number)=>sharp({text:{
    text:'<span foreground="'+(heading?"#ffffff":"#f2f5f6")+'">'+escapeText(line)+'</span>',
    font:family.family+(heading?" Bold ":" ")+px,fontfile:heading?family.bold:family.regular,
    rgba:true,width:usable,wrap:"word-char",spacing:Math.round(px*.07),
  }}).png().toBuffer({resolveWithObject:true})
  // Fit the complete text. Never crop, truncate or silently omit a word.
  for(const factor of [.041,.038,.035,.032,.029,.026]){
    const size=Math.round(width*factor)
    const title=copy.heading.trim() ? await render(copy.heading,true,Math.round(size*1.34)) : null
    const body=await render(copy.body,false,size)
    const offset=title ? Math.round(size*.64)+title.info.height : 0
    const depth=margin+offset+body.info.height
    if(depth>height*.6 || body.info.width>usable || (title?.info.width??0)>usable)continue
    const top=atTop ? margin : height-depth
    const layers:{input:Buffer;left:number;top:number}[]=[]
    if(title) layers.push({input:title.data,left:inset,top})
    layers.push({input:body.data,left:inset,top:top+offset})
    return {layers,depth}
  }
  throw Error("CARD_TEXT_OVERFLOW")
}

// An opaque-enough backing begins before the first line. The feathered
// transition above it keeps the main image visible across light/dark scenes.
async function backing(width:number,height:number,depth:number,atTop:boolean) {
  const top=height-depth
  const fade=Math.round(height*.16)
  const rows=Buffer.alloc(height*4)
  for(let y=top-fade;y<height;y++){
    const t=Math.min(1,(y-top+fade)/fade)
    rows.set([10,17,24,Math.round(224*t*t*(3-2*t))],4*(atTop ? height-y-1 : y))
  }
  return sharp(rows,{raw:{width:1,height,channels:4}}).resize(width,height,{fit:"fill",kernel:"nearest"}).png().toBuffer()
}

export async function applyCard(image:GeneratedVisual,overlay:Copy):Promise<GeneratedVisual> {
  const {width,height}=image
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<640||width>4096||
     height<width||height>2*width||width*height>20_000_000 ||
     typeof overlay?.heading!=="string"||typeof overlay.body!=="string"||!overlay.body.trim()||
     overlay.heading.length>160||overlay.body.length>500||
     /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uD800-\uDFFF]/u.test(overlay.heading+overlay.body)||
     (overlay.heading+overlay.body).split(/\r?\n/u).length>30)throw Error("INVALID_CARD_CONTENT")
  const source=sharp(image.content,{limitInputPixels:20_000_000})
  const meta=await source.metadata()
  if(meta.width!==width||meta.height!==height||(meta.pages??1)!==1)throw Error("INVALID_CARD_DIMENSIONS")
  const edge=overlay.placement==="auto" ? await quietEdge(source) : overlay.placement ?? "bottom"
  const {layers,depth}=await typeset(overlay,width,height,edge==="top")
  const input=await backing(width,height,depth,edge==="top")
  const content=await source.composite([{input,left:0,top:0},...layers]).webp({quality:94,smartSubsample:true}).toBuffer()
  if(content.length>8*1024*1024)throw Error("CARD_ASSET_SIZE")
  return {...image,content,metadata:{...image.metadata,approvedCardCopy:true,cardPlacement:edge}}
}
