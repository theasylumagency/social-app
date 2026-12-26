import type { Pool } from "pg"
import { readEditorialHistory, type EditorialRevision, type EditorialSnapshot } from "../../infrastructure/postgres/editorial-history"

const labels = {
  content:"პოსტის მონახაზი", week:"კვირის ჩანაწერი", strategy:"სტრატეგიის ჩანაწერი",
  reel_feedback:"რილსის ჩანაწერი", reel_inspection:"რილსის ავტომატური შეფასება",
}
const fields = [
  ["body","ტექსტი"],["observation","რა გამოვიდა ვიდეოში?"],["feedback","რა შევინარჩუნოთ ან შევცვალოთ?"],
  ["audience","აუდიტორიის რეაქცია"],["inspection","AI-ის შეფასება"],
] as const
const stamp = new Intl.DateTimeFormat("en-GB",{
  day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit",timeZone:"Asia/Tbilisi",
})

function Snapshot({value,caption,change,visuals}:{value:EditorialSnapshot;caption:string;change:EditorialRevision;visuals:string[]}) {
  const {before,after} = change
  const selected = value.visuals ?? []
  const changedImages = JSON.stringify(before?.visuals ?? []) !== JSON.stringify(after.visuals ?? [])
  return <div>
    <strong>{caption}</strong>
    {fields.map(([key,label]) => before?.[key]===after[key] || (!before?.[key]&&!after[key]) ? null :
      <div key={key}><small>{label}</small><p className="reel-speech">{value[key] || (value===after?"ჩანაწერი წაიშალა":"ცარიელი იყო")}</p></div>)}
    {changedImages&&<div>
      <small>ვიზუალები · {selected.length}</small>
      <div className="reel-row">{selected.map((id,i) =>
        <a key={id+"-"+i} target="_blank" rel="noopener noreferrer" href={"/cabinet/brand?visual=asset&id="+encodeURIComponent(id)}>
          ვიზუალი {visuals.indexOf(id)+1} ↗
        </a>)}</div>
    </div>}
  </div>
}

function Change({entry,brand}:{entry:EditorialRevision;brand:string}) {
  const {before,after} = entry
  const visuals = [...new Set([...(before?.visuals??[]),...(after.visuals??[])])]
  const previousContent = before && fields.some(([key])=>before[key] && before[key]!==after[key])
  const previousImages = before?.visuals?.length && JSON.stringify(before.visuals)!==JSON.stringify(after.visuals)
  return <details className="reel-fold">
    <summary><time dateTime={entry.savedAt.toISOString()}>{stamp.format(entry.savedAt)}</time> · {labels[entry.kind]}
      {entry.period && entry.period!=="all" ? " · კვირა "+entry.period : ""}</summary>
    <div className="reel-stack">
      {entry.reelId&&<div>
        <a target="_blank" rel="noopener noreferrer" href={"/cabinet/brand?reel=video&brand="+encodeURIComponent(brand)+"&id="+entry.reelId}>რილსის ნახვა ↗</a>
        {entry.concept&&<small>{entry.concept}</small>}
      </div>}
      {entry.reason&&<div><small>ცვლილების მიზეზი</small><p className="reel-speech">{entry.reason}</p></div>}
      <div className="reel-preview">
        {before&&!!(previousContent||previousImages)&&<Snapshot caption="ცვლილებამდე" value={before} change={entry} visuals={visuals}/>}
        <Snapshot caption={previousContent||previousImages?"ცვლილების შემდეგ":"შენახული ჩანაწერი"} value={after} change={entry} visuals={visuals}/>
      </div>
    </div>
  </details>
}

/** Rendered on the authenticated content tab. A missing rollout table must not break the editor. */
export async function EditorialHistory({pool,owner,brand}:{pool:Pool;owner:string;brand:string}) {
  let history
  try {
    history = await readEditorialHistory(pool,owner,brand)
  } catch (error) {
    if ((error as {code?:string}).code==="42P01") return null
    throw error
  }
  return <details className="reel-panel reel-fold" id="editorial-history">
    <summary>შენახული ცვლილებები{history.entries.length ? " · "+history.entries.length+(history.hasOlder?"+":"") : ""}</summary>
    {history.entries.length ? <div className="reel-stack">
      <small>თბილისის დრო · {history.hasOlder?"ნაჩვენებია ბოლო "+history.entries.length+" ცვლილება. ":""}რილსის ახალი შენიშვნის სანახავად განაახლე გვერდი.</small>
      {history.entries.map(entry=><Change key={entry.id} entry={entry} brand={brand}/>)}
    </div> : <small>აქ გამოჩნდება პოსტებისა და რილსების შემდგომი შენახული ცვლილებები.</small>}
  </details>
}
