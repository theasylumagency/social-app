import Link from "next/link"
import { pages, identity, paymentNotice, privacyNotice } from "../../../scripts/public/policies.mjs"
import { currentSession } from "../_server/auth"
import { Frame } from "../cabinet/frame"

export async function Policy({slug}:{slug:keyof typeof pages}){
  const page=pages[slug],s=await currentSession()
  const user=s?.user.emailVerified?s.user:null
  return <Frame tab="" {...(user?{owner:user.id,name:user.name||"ანგარიში"}:{})}>
    <div><span className="cab-tag">UNDA Social</span><h1>{page.title}</h1><p>{page.intro}</p></div>
    {slug==="privacy"
      ? <p className="cab-notice" dangerouslySetInnerHTML={{__html:privacyNotice}}/>
      : <p className="cab-notice">{paymentNotice}</p>}
    {page.sections.map(([title,...body],index)=><section id={"part-"+(index+1)} key={title} className="cab-panel"><h2>{title}</h2>
      {body.map((text,i)=><p key={i} dangerouslySetInnerHTML={{__html:text.replaceAll('/social/#pricing','/cabinet?tab=subscription')}}/>)}</section>)}
    <p className="cab-help">{identity}<br/>{page.updated}</p>
    <Link href={user?"/cabinet?tab=subscription":"/login"}>{user?"გამოწერის მართვა":"ანგარიშზე შესვლა"} →</Link>
  </Frame>
}
