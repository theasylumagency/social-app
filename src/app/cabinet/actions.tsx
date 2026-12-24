import Link from "next/link"
import { readBriefing } from "../../infrastructure/postgres/cabinet-briefing-store"
import { overviewActions } from "../../infrastructure/postgres/overview-store"
import { localDate } from "../../lib/brand/week"
import { getDatabasePool } from "../_server/database"
import { PaidBriefing,type BrandContext } from "./briefing"

export async function CurrentActions({owner,...context}:BrandContext & {owner:string}){
  const {brand,week}=context
  const pool=getDatabasePool()
  const [data,alerts]=await Promise.all([
    readBriefing(pool,owner,brand,week).catch(()=>null),
    overviewActions(pool,owner,brand,week).catch(()=>null)
  ])
  return <>
    <PaidBriefing {...context} data={data} today={localDate(new Date())}/>
    {(!data||!alerts)&&<p role="status" className="ub-notice">სამუშაოს მიმდინარე მდგომარეობა სრულად ვერ ჩაიტვირთა. განაახლე გვერდი.</p>}
    {alerts&&(alerts.failed>0||alerts.connection&&!data?.due)&&<div className="ov-attention ub-problem">
      {alerts.failed>0&&<p>{alerts.failed} პოსტის გამოქვეყნება ვერ დადასტურდა. <Link href="/cabinet?tab=connections">შეამოწმე კავშირები →</Link></p>}
      {alerts.connection&&!data?.due&&<p>სოციალურ ანგარიშთან კავშირი შეფერხდა. <Link href="/cabinet?tab=connections">კავშირის მართვა →</Link></p>}
    </div>}
  </>
}
