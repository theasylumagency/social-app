export type PlanLine={label:string;count:number;credits:number}
export type PlanMove={postKey:string;title:string;from:string;to:string;reason:string}
export type OrderView={
  state:"quote"|"working"|"done"|"partial"
  count:number; total:number; balance:number; lines:PlanLine[]; moves:PlanMove[]
  blocked:string[]; reused:number; quoted:string
  finished:number; units:number; spent:number
  activity?:"waiting"|"images"|"movie"
  media:{postKey:string;slot:number;kind:"image"|"video";reference?:boolean;url:string}[]
}
