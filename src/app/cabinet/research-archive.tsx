import Link from "next/link"
import type { DocumentRow } from "../../lib/preview/store"

function SavedEntry({row,children}:{row:DocumentRow;children:React.ReactNode}){
  const site=row.snapshot
  return <details className="cab-row">
    <summary>{row.domain} · {row.created_at.toLocaleDateString("ka-GE",{timeZone:"Asia/Tbilisi"})}</summary>
    <h3>{site.name}</h3>{site.description&&<p>{site.description}</p>}
    {!!site.topics.length&&<ul>{site.topics.map(t=><li key={t}>{t}</li>)}</ul>}
    <div className="cab-actions"><a href={site.url} rel="noopener noreferrer" target="_blank">წყარო ↗</a>{children}</div>
  </details>
}

export function ResearchArchive({list,guest,open,add,error}:{list:DocumentRow[];guest:DocumentRow|undefined;open:boolean;add:boolean;error:boolean}){
  return <details id="research" className="portrait-fold" open={open||!!guest||error}>
    <summary>შენახული კვლევები · {list.length}</summary>
    {error&&<p role="alert">კვლევა ვერ შეინახა. გადაამოწმე შენახული კვლევები.</p>}
    {guest&&<SavedEntry row={guest}>
      <form action="/research/action" method="post"><input type="hidden" name="save" value={guest.id}/>
        <button className="cab-tool">კვლევის შენახვა</button></form>
    </SavedEntry>}
    {!list.length&&!guest?<p>გამოწერამდე შენახული კვლევები არ გაქვს.</p>:<p className="cab-help">აქ თავმოყრილია ანგარიშზე შენახული კვლევები. ბრენდთან დასაკავშირებლად გადაამოწმე ვებსაიტი და შეინახე პროფილი.</p>}
    {list.map(row=><SavedEntry row={row} key={row.id}>
      <Link href={"/cabinet?tab=brand&use="+row.id+(add?"&add=1":"")+"#profile"}>პროფილის შევსება →</Link>
    </SavedEntry>)}
  </details>
}
