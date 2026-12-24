import "server-only"
import { createReviewSessions,type ReviewStore } from "../../infrastructure/web/beta-session"
import { metaOrigin } from "../../infrastructure/meta/pilot"

const shared=globalThis as typeof globalThis & { undaBetaSessions?: ReviewStore }
export const reviewSessions=createReviewSessions(shared.undaBetaSessions??=new Map(),process.env)
export async function reviewerSession(request:Request){
  return reviewSessions.authorized(request)
}

export function betaResponse(body:string|null,status:number,location?:string,cookie?:string){
  const headers=new Headers({
    "Content-Type":"text/html; charset=utf-8",
    "Cache-Control":"private, no-store",
    "Referrer-Policy":location?"no-referrer":"same-origin",
    "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    "X-Content-Type-Options":"nosniff",
  })
  if(location)headers.set("Location",metaOrigin+location)
  if(cookie)headers.set("Set-Cookie",cookie)
  return new Response(body,{status,headers})
}
