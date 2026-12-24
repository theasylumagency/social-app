import { handleFacebook } from "../../../_server/facebook"
export const runtime="nodejs"
export const dynamic="force-dynamic"
export async function GET(request:Request){return handleFacebook(request,false)}
export { GET as POST }
