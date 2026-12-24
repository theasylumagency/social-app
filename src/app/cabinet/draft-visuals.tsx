"use client"

import Image from "next/image"
import {useCallback,useEffect,useId,useRef,useState} from "react"
import type {VisualGeneration,VisualBalance} from "../../application/visuals/types"

type List = VisualBalance & {generations:VisualGeneration[]; enabled:boolean; message:string|null}
const src=(id:string)=>"/cabinet/brand?visual=asset&id="+id
export function DraftVisuals({brand,name,attached}:{brand:string;name:string;attached:string[]}){
  const [chosen,choose]=useState(attached)
  const [data,setData]=useState<List|null>(null)
  const [busy,setBusy]=useState(false), [error,fail]=useState(""), [notice,tell]=useState("")
  const [project,group]=useState("")
  const [prompt,write]=useState(""),[aspect,resize]=useState("4:5")
  const [version,tick]=useState(0)
  const lock=useRef(false), last=useRef<{key:string;id:string}|null>(null)
  const id=useId()
  const refresh=useCallback(()=>tick(n=>n+1),[])
  const history=(data?.generations??[]).filter(g=>g.brandId===brand)
  const pending=history.some(g=>g.status==="pending")
  useEffect(()=>{
    const ctrl=new AbortController()
    let timer:ReturnType<typeof setTimeout>|undefined
    fetch("/cabinet/brand?visual=list&brandId="+encodeURIComponent(brand),{cache:"no-store",signal:ctrl.signal}).then(async r=>{
      const body=await r.json()
      if(!r.ok)throw Error(body.message??"ვიზუალები ვერ ჩაიტვირთა.")
      if(ctrl.signal.aborted)return
      const d=body as List
      setData(d)
      if(d.generations.some(g=>g.brandId===brand&&g.status==="pending"))timer=setTimeout(refresh,4500)
    }).catch(()=>{if(!ctrl.signal.aborted)fail("ბალანსი ვერ ჩაიტვირთა. სცადე სტატუსის განახლება.")})
    return ()=>{ctrl.abort();clearTimeout(timer)}
  },[version,brand,refresh])
  async function generate(){
    if(!data?.enabled||lock.current||pending||!prompt.trim()||!data.availableCredits)return
    lock.current=true;setBusy(true);fail("");tell("")
    const input={brandId:brand,...(project.trim()?{project:project.trim()}:{}),prompt:prompt.trim(),aspectRatio:aspect,requestKind:"generate"}
    const key=JSON.stringify(input)
    try{
      if(last.current?.key!==key)last.current={key,id:crypto.randomUUID()}
      const r=await fetch("/cabinet/brand?visual=generate",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...input,requestId:last.current.id})})
      const b=await r.json()
      if(!r.ok){if(r.status<500)last.current=null;throw Error(b.message??"ვიზუალი ვერ შეიქმნა.")}
      const fresh=b.generation as VisualGeneration
      last.current=null
      setData({...data,remainingCredits:b.remainingCredits,availableCredits:b.availableCredits,reservedCredits:b.reservedCredits,generations:[fresh,...history.filter(g=>g.id!==fresh.id)]})
      tell("შედეგი შეინახება ამ ბრენდის ვიზუალებში.")
    }catch(e){fail(e instanceof Error&&!(e instanceof TypeError)&&!(e instanceof SyntaxError)?e.message:"კავშირი შეფერხდა. გადაამოწმე სტატუსი, სანამ ხელახლა სცდი.")}
    finally{lock.current=false;setBusy(false);refresh()}
  }
  const images=[...new Set([...chosen,...history.filter(g=>g.status==="succeeded").map(g=>g.id)])]
  return <section className="vc-stack vc-draft" aria-labelledby={id}>
    <input type="hidden" name="includeVisuals" value="yes"/>
    {chosen.map(k=><input key={k} name="visual" value={k} type="hidden"/>)}
    <div className="vc-row"><h3 id={id}>პოსტის ვიზუალები</h3><a target="_blank" rel="noopener noreferrer" href="/cabinet?tab=usage#purchase">{data?data.availableCredits+" კრედიტი · ":""}გამოყენება და შეძენა ↗</a></div>
    {images.length>0&&<>
      <div className="vc-gallery">{images.map((k,i)=><div key={k}>
        <a href={src(k)} target="_blank" rel="noopener noreferrer"><Image unoptimized width={220} height={220} src={src(k)} alt={name+" · ვიზუალი "+(i+1)}/></a>
        <button type="button" aria-pressed={chosen.includes(k)} disabled={chosen.length>=10&&!chosen.includes(k)} onClick={()=>choose(old=>old.includes(k)?old.filter(v=>v!==k):[...old,k])}>{chosen.includes(k)?"✓ არჩეულია":"არჩევა"}</button>
        <a href={src(k)} download={"unda-"+k+".webp"}>ჩამოტვირთვა</a>
      </div>)}</div>
      <small>ტექსტთან ერთად შეინახება {chosen.length} ვიზუალი. შენახული გამოსახულების ხელახლა გამოყენება უფასოა.</small>
    </>}
    <details>
      <summary>ახალი გამოსახულების შექმნა · 1 კრედიტი</summary>
      <div className="vc-stack">
        <label>როგორი გამოსახულება გჭირდება?<textarea maxLength={4000} value={prompt} rows={4} onChange={e=>write(e.target.value)} placeholder="აღწერე სცენა, გარემო და მნიშვნელოვანი დეტალები."/></label>
        <label>სერია ან პროექტი · სურვილისამებრ<input type="text" value={project} maxLength={60} onChange={e=>group(e.target.value)} placeholder="მაგალითად, ვალიკო"/></label>
        <div className="vc-row"><select value={aspect} aria-label="გამოსახულების ფორმატი" onChange={e=>resize(e.target.value)}>
          <option value="4:5">4:5 · ვერტიკალური</option><option value="1:1">1:1 · კვადრატი</option><option value="9:16">9:16 · სთორი</option>
        </select><button type="button" className="cab-button" disabled={busy||pending||!data?.enabled||data.availableCredits<1||!prompt.trim()} onClick={()=>void generate()}>შექმნა · 1 კრედიტი</button></div>
        <small>პილოტის განმავლობაში სამუშაო სივრცეში 24 საათში 30 ცდაა შესაძლებელი. ერთი კრედიტი წარმატებული შედეგის შენახვისას ჩამოიჭრება. პროდუქტის ზუსტი სახის საჩვენებლად გამოიყენე მისი ნამდვილი ფოტო.</small>
      </div>
    </details>
    {data&&!data.enabled&&<p role="status">{data.message}</p>}
    {data?.enabled&&data.availableCredits===0&&!pending&&<p>თავისუფალი კრედიტები არ არის. ტექსტის შენახვა კვლავ შეგიძლია.</p>}
    {error&&<p role="alert" className="cab-alert">{error}</p>}
    {pending||busy?<p role="status">ვიზუალი მზადდება. შედეგის სანახავად ამ გვერდზე დაბრუნებაც შეგიძლია.</p>:
      history[0]?.status==="failed"?<p role="status">{history[0].error||"ვიზუალი ვერ შეიქმნა. კრედიტი არ ჩამოგეჭრა."}</p>:notice&&<p role="status">{notice}</p>}
    <div><button className="cab-tool" type="button" onClick={()=>{fail("");tell("");refresh()}}>სტატუსის განახლება</button></div>
  </section>
}
