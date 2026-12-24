import type { Metadata } from "next"
import { redirect, notFound } from "next/navigation"
import { currentSession } from "../../_server/auth"
import { betaClosed } from "../../../lib/auth/beta"
import { BetaLanding } from "../../beta-landing"
import styles from "../../beta-landing.module.css"

export const dynamic="force-dynamic"
export const metadata: Metadata = {
  title:"UNDA Social — შევხვდეთ 2027 წლის 15 იანვარს",
  robots:{index:false,follow:false},referrer:"same-origin",
}

export default async function BetaHome(){
  if(process.env.UNDA_ACCESS_MODE!=="closed-beta"||!betaClosed())notFound()
  if((await currentSession())?.user.emailVerified)redirect("/cabinet")
  return <div className={styles.gate}><BetaLanding /></div>
}
