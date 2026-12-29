import { existsSync } from "node:fs"
import sharp from "sharp"
import type { GeneratedVisual } from "../visuals/types"

type Copy = {heading:string;body:string}
const fonts=[
  {family:"Noto Sans Georgian",regular:"/usr/share/fonts/truetype/noto/NotoSansGeorgian-Regular.ttf",bold:"/usr/share/fonts/truetype/noto/NotoSansGeorgian-Bold.ttf"},
  {family:"DejaVu Sans",regular:"/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",bold:"/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"},
]

// Pango accepts markup, so every customer character must remain literal.
const escapeText=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")

async function typeset(copy:Copy,width:number,height:number) {
  const family=fonts.find(f=>existsSync(f.regular)&&existsSync(f.bold))
  if(!family || family.family==="DejaVu Sans" && /[Ა-Ჿ]/u.test(copy.heading+copy.body))
    throw Error("CARD_FONT_UNAVAILABLE")
  const inset=Math.round(width*.065)
  // Stories have a reply field along the bottom edge.
  const bottom=Math.round(height*(height/width>1.55 ? .16 : .065))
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
    const bodyY=height-bottom-body.info.height
    const top=title ? bodyY-Math.round(size*.64)-title.info.height : bodyY
    if(top<height*.4 || body.info.width>usable || (title?.info.width??0)>usable)continue
    const layers:{input:Buffer;left:number;top:number}[]=[]
    if(title) layers.push({input:title.data,left:inset,top})
    layers.push({input:body.data,left:inset,top:bodyY})
    return {layers,top}
  }
  throw Error("CARD_TEXT_OVERFLOW")
}

// An opaque-enough backing begins before the first line. The feathered
// transition above it keeps the main image visible across light/dark scenes.
async function backing(width:number,height:number,top:number) {
  const fade=Math.round(height*.16)
  const rows=Buffer.alloc(height*4)
  for(let y=top-fade;y<height;y++){
    const t=Math.min(1,(y-top+fade)/fade)
    rows.set([10,17,24,Math.round(224*t*t*(3-2*t))],4*y)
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
  const {layers,top}=await typeset(overlay,width,height)
  const input=await backing(width,height,top)
  const content=await source.composite([{input,left:0,top:0},...layers]).webp({quality:94,smartSubsample:true}).toBuffer()
  if(content.length>8*1024*1024)throw Error("CARD_ASSET_SIZE")
  return {...image,content,metadata:{...image.metadata,approvedCardCopy:true}}
}
