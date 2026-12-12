"use client"

import { useState, type FormEvent, type ReactNode } from "react"
import { brandWebsite } from "../../lib/brand/website"

const websiteError = "შეამოწმე ვებსაიტის მისამართი. შეგიძლია მიუთითო მხოლოდ დომენი, მაგალითად example.com."

export function BrandForm({ website, children, actions }: { website: string; children: ReactNode; actions: ReactNode }) {
  const [invalid, setInvalid] = useState(false)
  function validate(event: FormEvent<HTMLFormElement>) {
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
    <label>ვებსაიტი · სურვილისამებრ
      <input name="website" type="text" inputMode="url" autoComplete="url" autoCapitalize="none"
        autoCorrect="off" spellCheck={false} maxLength={250} placeholder="example.com" defaultValue={website}
        aria-invalid={invalid} aria-describedby="website-hint"
        onChange={()=>setInvalid(false)} onBlur={e=>setInvalid(brandWebsite(e.currentTarget.value)===null)}/>
      <span id="website-hint" role={invalid?"alert":undefined} className="cab-url-note">
        {invalid?websiteError:"შეგიძლია ჩაწერო მხოლოდ დომენი. https:// ავტომატურად დაემატება."}
      </span>
    </label>
    {actions}
  </form>
}
