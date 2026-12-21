export type StudioSnapshot = {
  week: string
  token: string
  study: null | { id: string; revision: number; status: string; summary: string; questions: string[]; prices: number; goals: {id: string; title: string}[]; error: string | null }
  strategy: null | { id: string; revision: number; status: string; objective: string; rationale: string; error: string | null }
  plan: null | { id: string; version: number; status: string; objective: string; directions: string[]; error: string | null }
  posts: null | { status: string; error: string | null; items: {title:string; channel:string; date:string; copy:string; visual:string}[]; tasks:string[]; notes:string[] }
}
