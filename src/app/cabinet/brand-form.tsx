"use client"

import { useState, type FormEvent, type ReactNode } from "react"
import { brandWebsite, type SiteState } from "../../lib/brand/website"

const websiteError = "შეამოწმე ვებსაიტის მისამართი. შეგიძლია მიუთითო მხოლოდ დომენი, მაგალითად example.com."

export function BrandForm({ website, initialState="unknown", children, actions }: { website: string; initialState?:SiteState; children: ReactNode; actions: ReactNode }) {
  const [state,choose]=useState<SiteState>(website?"existing":initialState)
  const omit=state==="none"||state==="building"
  const [invalid, setInvalid] = useState(false)
  function validate(event: FormEvent<HTMLFormElement>) {
    if(omit)return
    const input = event.currentTarget.elements.namedItem("website") as HTMLInputElement
    const address = brandWebsite(input.value)
    if (address === null) {
      event.preventDefault()
      setInvalid(true)
      input.focus()
    } else {
      input.value = address
    }
  }
  return <form className="cab-editor" method="post" action="/cabinet/brand" onSubmit={validate}>
    {children}
    <fieldset className="web-choices">
      <legend>ვებსაიტი <span>· სურვილისამებრ</span></legend>
      <div>{([["existing","მაქვს ვებსაიტი"],["none","ჯერ არ მაქვს"],["building","ვებსაიტი მზადდება"]] as const).map(([key,label])=>
        <label key={key}><input type="radio" name="site_state" value={key} checked={state===key}
          onChange={()=>{choose(key);setInvalid(false)}}/>{label}</label>
      )}</div>
      {omit&&<p className="cab-help">{website?"შენახვისას არსებული მისამართი წაიშლება და ამ საიტის ანალიტიკა გაითიშება. ":""}
        {state==="building"?"როცა საიტი მზად იქნება, მისამართს აქვე დაამატებ.":"საიტის გარეშეც შეგიძლია გააგრძელო. შეთავაზებას „კავშირებში“ ნახავ."}</p>}
    </fieldset>
    <label style={omit?{display:"none"}:undefined}>ვებსაიტის მისამართი · სურვილისამებრ
      <input name="website" disabled={omit} type="text" inputMode="url" autoComplete="url" autoCapitalize="none"
        autoCorrect="off" spellCheck={false} maxLength={250} placeholder="example.com" defaultValue={website}
        aria-invalid={invalid} aria-describedby="website-hint"
        onChange={e=>{setInvalid(false);if(e.target.value.trim())choose("existing")}} onBlur={e=>setInvalid(brandWebsite(e.currentTarget.value)===null)}/>
      <span id="website-hint" role={invalid?"alert":undefined} className="cab-url-note">
        {invalid?websiteError:"შეგიძლია ჩაწერო მხოლოდ დომენი. https:// ავტომატურად დაემატება."}
      </span>
    </label>
    {website&&!omit&&<small className="cab-help">მისამართის შეცვლის შემდეგ ანალიტიკის ხელახლა დაკავშირება დაგჭირდება.</small>}
    {actions}
  </form>
}
