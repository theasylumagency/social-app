import type { FacebookPage, FacebookResult } from "./facebook"

export type FBScope = { ownerId:string; brandId:string; sessionId:string; review:boolean }
export type FBPhoto = { bytes:Uint8Array; mime:string }
export type FBConnection = {page:FacebookPage;token:string}
export type FBCard = {title:string;link:string;image:string}
export type FBDraftOptions = {
  story?:boolean
  cards?:{title:string;link:string;photo:FBPhoto}[]; scheduledAt?:string
  /** Newly selected gallery generations. Never part of a post or public media URL. */
  visualIds?:string[]
}
export type FBVisual = {id:string;label:string;ratio:string}
export type FBPost = {
  story?:boolean; publishedAt?:string
  cards?:FBCard[]; scheduledAt?:string
  id:string; message:string; page:FacebookPage; photo:boolean
  status:"scheduled"|"draft"|"sending"|"unknown"|"rejected"|"published"
  postId:string|null; result:FacebookResult|null; measuredAt:string|null; createdAt:string
}
export interface FBStorage {
  start(scope:FBScope):Promise<string>
  consume(scope:FBScope,state:string):Promise<boolean>
  select(scope:FBScope,userToken:string):Promise<string>
  peek(scope:FBScope,key:string):Promise<string|null>
  take(scope:FBScope,key:string):Promise<string|null>
  bind(scope:FBScope,connection:FBConnection):Promise<void>
  connection(scope:FBScope):Promise<FBConnection|null>
  disconnect(scope:FBScope,pageId:string):Promise<boolean>
  draft(scope:FBScope,pageId:string,message:string,photo:FBPhoto|null,options?:FBDraftOptions):Promise<FBPost>
  list(scope:FBScope):Promise<FBPost[]>
  post(scope:FBScope,id:string):Promise<FBPost|null>
  photo(scope:FBScope,id:string):Promise<FBPhoto|null>
  cardPhoto(scope:FBScope,image:string):Promise<FBPhoto|null>
  publicPhoto(image:string):Promise<FBPhoto|null>
  confirmPublished(scope:FBScope,id:string,postId:string):Promise<boolean>
  claim(scope:FBScope,id:string,pageId:string):Promise<boolean>
  finish(scope:FBScope,id:string,status:"scheduled"|"unknown"|"rejected"|"published",postId:string|null):Promise<void>
  measured(scope:FBScope,id:string,result:FacebookResult):Promise<void>
  clearReview(sessionId:string):Promise<void>
}
export type FBScreen = {
  review:boolean; path:string; tab:"connections"|"posts"|"results"|"select"|"login"|"preview"|"disconnect"|"edit"; csrf:string;
  brandName?:string; brandRoute?:string; pageProof?:(page:FacebookPage)=>string
  page:FacebookPage|null; posts:FBPost[]; post?:FBPost; loginUrl?:string; pages?:FacebookPage[]; key?:string;
  carousel?:boolean; story?:boolean; visuals?:FBVisual[]; when?:string
  notice?:string; error?:string; seed?:string; canPublish:boolean
}
