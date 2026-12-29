/** Owner-visible conversation. The revision patch and working documents never leave the server. */
export type EditorStage="plan"|"outline"|"copy"
export type EditorTurn={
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
export type EditorDesk={
  stage:EditorStage
  writable:boolean
  requests:{text:string;postKeys:string[]}[]
  internalCount:number
  blocked?:boolean
  turns:EditorTurn[]
}
