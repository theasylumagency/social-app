/** Owner-visible conversation. The revision patch and working documents never leave the server. */
export type EditorStage="plan"|"outline"|"copy"
export type EditorMaterial={
  requestId:string
  postKeys:string[]
  mode:"unavailable"|"website"|"illustration"|"upload"
  uploaded:number
  sources?:{label:string;page:string}[]
  thumbnails?:string[]
}
export type EditorRequest={teamMaterial?:boolean;text:string;postKeys:string[];photo?:{id:string;website:boolean;illustration:boolean;turnId?:string}}
export type TeamCheck={
  keys:string[]
  resolved:string[]
  unresolved:{key:string;reason:string;question?:string}[]
  failed:string[]
}
export type EditorTurn={
  /** An internal assignment has no owner-authored message. Only the current
   * version can supply live status or an outstanding owner question. */
  team?:boolean
  teamCheck?:TeamCheck
  /** Previously displayed words only. No review, internal notes or rejected drafts. */
  teamCarried?:string[]
  teamBefore?:Record<string,{variants:{channel:string;caption:string;frames:{heading:string;body:string}[];script:string;onScreenText:string[]}[]}>
  material?:EditorMaterial
  id:string
  stage:EditorStage
  postKey?:string
  title?:string
  question:string
  status:"pending"|"done"|"failed"
  decision?:"answer"|"clarify"|"strategy"|"change"
  reply?:string
  permanent?:boolean
  preview?:{title:string;text:string}[]
  action?:"apply"|"restore"
  applied?:boolean
  restored?:boolean
  dismissed?:boolean
}
export type TextHold="proposal"|"brand"|"evidence"|"wording"|"visual"|"review"|"basis"|"incomplete"
export type EditorDesk={
  order?:import("./production-order").OrderView
  stage:EditorStage
  weekDecision?:{message:string;keys:string[];additional?:boolean}
  recheck?:TeamCheck & {state:"available"|"pending"|"done"|"failed";canStart:boolean}
  writable:boolean
  requests:EditorRequest[]
  texts?:{total:number;approved:number;available:number;waiting:number;availableKeys?:string[];approvedKeys?:string[];holds?:Record<string,TextHold>}
  internalCount:number
  blocked?:boolean
  turns:EditorTurn[]
}
