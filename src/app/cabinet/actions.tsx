import Link from "next/link"
import { Icon } from "../workspace/icons"
import { overviewActions } from "../../infrastructure/postgres/overview-store"
import { getDatabasePool } from "../_server/database"

export async function CurrentActions({owner,brand,week}:{owner:string;brand:string;week:string}){
  const {pending,failed,connection}=await overviewActions(getDatabasePool(),owner,brand,week)
  if(!pending.length&&!failed&&!connection) return null
  return <div className="ov-attention">
    {pending.length>0&&<details>
      <summary><span className="ov-now"><Icon name="clock"/>ახლა</span>
        <strong>{pending.length} პოსტი შენს დამტკიცებას ელოდება</strong>
        <span>პოსტების ნახვა <Icon name="down"/></span></summary>
      <ul>{pending.map((name,i)=><li key={i}>{name}</li>)}</ul>
    </details>}
    {failed>0&&<p>{failed} პოსტის გამოქვეყნება ვერ დადასტურდა. <Link href="/cabinet?tab=connections">შეამოწმე კავშირები →</Link></p>}
    {connection&&<p>სოციალურ ანგარიშთან კავშირი შეფერხდა. <Link href="/cabinet?tab=connections">კავშირის მართვა →</Link></p>}
  </div>
}
