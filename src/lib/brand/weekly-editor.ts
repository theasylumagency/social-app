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
export type EditorRequest={text:string;postKeys:string[];photo?:{id:string;website:boolean;illustration:boolean;turnId?:string}}
export type EditorTurn={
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
  stage:EditorStage
  writable:boolean
  requests:EditorRequest[]
  texts?:{total:number;approved:number;available:number;waiting:number;availableKeys?:string[];approvedKeys?:string[];holds?:Record<string,TextHold>}
  internalCount:number
  blocked?:boolean
  turns:EditorTurn[]
}
