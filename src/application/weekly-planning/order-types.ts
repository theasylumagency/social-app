import type { PlanMove,PlanLine } from "../../lib/brand/production-order"
export type Slot={postKey:string;slot:number}
export type CardPlacement = "top" | "bottom" | "auto"
export type ImageWork={type:"image";id:string;prompt:string;overlay?:{heading:string;body:string;placement?:CardPlacement};aspectRatio:"1:1"|"4:5"|"9:16";targets:Slot[]}
export type MovieWork={type:"movie";id:string;concept:string;goal:string;references:string[];targets:Slot[]}
export type OrderPlan={count:number;total:number;lines:PlanLine[];moves:PlanMove[];blocked:string[];reused:number;work:(ImageWork|MovieWork)[];attached:(Slot & {id:string})[]}
