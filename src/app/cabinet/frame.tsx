import Link from "next/link"
import { SignOutButton,SessionRefresh } from "../account/account-controls"
import { Policies } from "../policy-links"


export function Frame({name,tab,children,choice=""}:{name?:string;tab:string;children:React.ReactNode;choice?:string}){
  const items=[["overview","მიმოხილვა"],["research","ჩემი კვლევები"],["brand","ბრენდი"],["strategy","სტრატეგია"],["week","კვირის გეგმა"],["content","პოსტები"],["results","შედეგები"],["connections","კავშირები"],["subscription","გამოწერა"] ] as const
  return <div className="cab">
    <header className="cab-top">
      <a href="https://unda.pro/" aria-label="UNDA მთავარი გვერდი" className="unda-logo">UNDA</a>
      {name?<><Link href="/account" className="cab-profile">{name}</Link><SignOutButton/></>:<><Link href="/login?next=%2Fresearch">შესვლა</Link><Link href="/register?next=%2Fresearch">რეგისტრაცია</Link></>}
    </header>
    <div className={name?"cab-body":"cab-public"}>
      {name&&<nav className="cab-menu" aria-label="პირადი კაბინეტი">
        {items.map(([key,text])=><Link key={key} aria-current={key===tab?"page":undefined}
          href={key==="research"?(choice?"/research?"+choice.slice(1):"/research"):"/cabinet?tab="+key+choice}>{text}</Link>)}
        <Link href="/account">პარამეტრები</Link>
      </nav>}
      <main className="cab-main">{name&&<SessionRefresh/>}{children}</main>
    </div>
    <Policies/>
  </div>
}
