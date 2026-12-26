// The caller has already verified the current session, owner, subscription and brand.
export function movieResponse(request:Request,film:Buffer) {
  const total=film.length
  const headers=new Headers({"Content-Type":"video/mp4","Cache-Control":"private, no-store",
    "Content-Disposition":"inline","Accept-Ranges":"bytes","X-Content-Type-Options":"nosniff",
    "Cross-Origin-Resource-Policy":"same-origin"})
  const range=request.headers.get("range")
  let start=0,end=total-1
  if(range!==null){
    const m=/^bytes=(\d{0,12})-(\d{0,12})$/.exec(range)
    if(m?.[1]){start=Number(m[1]);end=m[2]?Math.min(end,Number(m[2])):end}
    else if(m?.[2])start=Math.max(0,total-Number(m[2]))
    else start=total
    if(start>end){
      headers.set("Content-Range","bytes */"+total)
      return new Response(null,{status:416,headers})
    }
    headers.set("Content-Range",`bytes ${start}-${end}/${total}`)
  }
  headers.set("Content-Length",String(end-start+1))
  return new Response(request.method==="HEAD"?null:new Uint8Array(film.subarray(start,end+1)),{status:range===null?200:206,headers})
}
