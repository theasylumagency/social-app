// A free study can start with a single business description. On a failed crawl
// the brand name, preferences and answers about territory alone cannot replace it.
export function hasBusinessDescription(notes:string){
  return notes.split(/\r?\n/)
    .map(line=>line.trim().replace(/^შეთავაზება —\s*/u,""))
    .filter(line=>!/^((მომხმარებელი|პრიორიტეტი|ბაზარი) —|(თემა|მიმართვის ფორმა):)/u.test(line))
    .join(" ").trim().length>=12
}

export function canContinueWithoutSite(notes:string){
  if(!notes.startsWith("ბრენდის სახელი: "))return notes.trim().length>=40
  const [, ...body]=notes.split(/\r?\n/)
  return hasBusinessDescription(body.join("\n").replace(/^ბიზნესის აღწერა:\s*/u,""))
}
