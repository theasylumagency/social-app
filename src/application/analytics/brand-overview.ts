/** UTC calendar dates are the provider's reporting buckets, not local timestamps. */
const day = 86_400_000
export const utcDate = (ms: number) => new Date(ms).toISOString().slice(0, 10)
export const shift = (date: string, by: number) => utcDate(Date.parse(date) + by * day)
export const days = (start: string, end: string) => 1 + (Date.parse(end) - Date.parse(start)) / day
export function validPeriod(from: string, to: string, last: string) {
  const valid = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && utcDate(Date.parse(s)) === s
  return valid(from) && valid(to) && from >= shift(last,-365) && from <= to && to <= last && days(from,to) <= 90
}
export const keys = ["posts","views","engagement","followers"] as const
export type Metric = typeof keys[number]
export type Amount = number | null
export type Point = Record<Metric, Amount> & { date: string }
export type Channel = keyof typeof import("../../blueprints/social/tokens").SOCIAL_CHANNELS
export type Series = {channel: Channel; points: Point[]; currentFollowers?: Amount}
export type Report = {status: "ready"; series: Series[]} | {status: "pending" | "access" | "unavailable" | "limit"}
export const emptyPoint = (date: string): Point => ({date,posts:null,views:null,engagement:null,followers:null})
export function sum(values: Amount[]): Amount {
  if (!values.length) return null
  let result=0
  for(const value of values){
    if(value === null || !Number.isSafeInteger(value)) return null
    result+=value
  }
  return Number.isSafeInteger(result) ? result : null
}
export function combine(points: Point[], date: string): Point {
  const combined=emptyPoint(date)
  for(const key of keys) combined[key]=sum(points.map(p=>p[key]))
  return combined
}
export function windowData(series: Series[], from: string, to: string) {
  const size=days(from,to)
  const maps=series.map(s=>new Map(s.points.map(p=>[p.date,p])))
  const read=(start: string) => Array.from({length:size},(_,i)=>{
    const date=shift(start,i)
    return combine(maps.map(m=>m.get(date)??emptyPoint(date)),date)
  })
  const previous=read(shift(from,-size)),current=read(from)
  return {current,previous,total:combine(current,from),before:combine(previous,previous[0]!.date)}
}
