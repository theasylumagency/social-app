export type ConversationEntry={
  id:string;target:string;version:string;subject:string;text:string;reply:string;date:string
  outcome:"answered"|"proposed"|"clarify"|"declined"|"revised"|"moved"|"accepted"|"updated"
  options:string[]
}
export type Discussion={entries:ConversationEntry[];targets:string[]}
export type Discuss={
  action:"discuss";key:string;version:string;target:string
  input:{kind:"message";text:string}|{kind:"select";parent:string;index:number}|{kind:"acceptWeek"}
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export function parseDiscussion(form:FormData,week:boolean):Discuss|null{
  const get=(k:string)=>typeof form.get(k)==="string"?String(form.get(k)).trim():""
  const key=get("key"),version=get("version"),target=get("target"),kind=get("kind")
  if(!uuid.test(key)||!/^[0-9a-f]{64}$/.test(version))return null
  if(target!=="main"&&(!week||!/^post-[a-f0-9]{24}$/.test(target)))return null
  const base={action:"discuss" as const,key,version,target}
  if(kind==="acceptWeek"&&week&&target==="main")return {...base,input:{kind}}
  if(kind==="select"){
    const parent=get("parent"),index=get("index")
    if(uuid.test(parent)&&/^([0-9]|1[0-9])$/.test(index))return {...base,input:{kind,parent,index:Number(index)}}
  }
  const text=get("text").normalize("NFC")
  if(kind==="message"&&text&&text.length<=1200&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text))
    return {...base,input:{kind,text}}
  return null
}
