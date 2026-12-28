export const textLimit=24*1024
export const imageLimit=480*1024
export const consentVersion="private-analysis-v1"
export type ReviewFinding={source:string;observation:string;hypothesis:string;question:string}
export type MaterialPreview={id:string;findings:ReviewFinding[]}

export function checkDocument(bytes:Uint8Array) {
  if(bytes.length>textLimit)throw Error("SIZE")
  const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes).replace(/\r\n?/g,"\n")
  if(!text.trim() || text.length>9000 || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(text.replace(/[\t\n]/g,"")))throw Error("DOCUMENT")
  return text
}

// A preview, a hypothesis and even a verified source excerpt are never owner
// corrections. Only a statement written by the owner may enter the edit draft.
export function draftAmendment(current:string,documentName:string,id:string,finding:ReviewFinding,ownerStatement:string) {
  const name=documentName.replace(/[\p{Cc}\p{Cf}/\\]/gu,"").slice(0,110)
  if(!ownerStatement.trim()||ownerStatement.length>1200||!/^[0-9a-f]{16}$/.test(id))return null
  const next=[current.trimEnd(),"მფლობელის დაზუსტება · "+ownerStatement.trim()+"\nწყარო · "+name+" · "+id+" · "+finding.source+
    "\nშიდა სამუშაოსთვის. წყაროს გამოქვეყნების ან ნიმუშად გამოყენების უფლება არ გაცემულა."].filter(Boolean).join("\n\n")
  return next.length<=16000?next:null
}
