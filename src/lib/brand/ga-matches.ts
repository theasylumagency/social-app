import type {Stream} from "./ga-client"

export type TagMatch="exact"|"multiple"|"different"|"unknown"
export type Candidate=Stream&{tagMatch?:TagMatch}

// Google supplies the choices. Public HTML is only an optional comparison signal.
// Never use a tag alone to qualify another host or to pick a stream automatically.
export function matchGAStreams(host:string,prior:Stream[],items:Stream[],tags:string[]):Candidate[]{
  const byId=new Map<string,Stream>()
  for(const item of [...prior,...items]){
    if(item.host===host)byId.set(item.property+"/"+item.stream,item)
  }
  const list=Array.from(byId.values())
  const codes=new Set(tags.filter(code=>/^G-[A-Z0-9]{10}$/.test(code)))
  const found=list.filter(s=>s.measurementId&&codes.has(s.measurementId))
  return list.map(s=>{
    const tagMatch:TagMatch=!codes.size||!s.measurementId?"unknown":
      !codes.has(s.measurementId)?"different":
      codes.size===1&&found.length===1?"exact":"multiple"
    return {...s,tagMatch}
  })
}
