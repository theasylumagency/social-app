// The same endpoint supports plain jobs and prefix-preserving format updates.
// Existing fixture callbacks expect the effective schema and final job string.
export function effectiveRequest(raw:string) {
  const request=JSON.parse(raw)
  if(!Array.isArray(request.input))return request
  const config=request.input.findLast((item:{type?:string})=>item.type==="configuration_update")
  if(!config)return request
  const role=request.input.findLast((item:{role?:string})=>item.role==="developer")
  const job=request.input.at(-1)
  if(job?.role!=="user" || typeof job.content!=="string" || !config.text?.format?.name)
    throw Error("Malformed team request")
  return {...request,text:config.text,input:job.content,instructions:role?.content}
}
