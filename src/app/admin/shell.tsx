import { cookies } from "next/headers"
import type { ReactNode } from "react"
import { ADMIN_SECTIONS, adminSectionLabels, type AdminSection } from "../../application/admin-console/model"
import { SessionRefresh, SignOutButton } from "../account/account-controls"
import type { DockLink } from "../cabinet/report-dock"
import { CabinetShell } from "../cabinet/theme"
import "../cabinet/palette.css"

const icons = { today: "target", people: "brand", money: "wallet", costs: "results", log: "clock" } as const

export async function AdminShell({ section, name, waiting, children }: { section: AdminSection | "offers"; name: string; waiting: number; children: ReactNode }) {
  const mode = (await cookies()).get("unda-theme")?.value
  const links: DockLink[] = [
    ...ADMIN_SECTIONS.map(key => ({ key, text: adminSectionLabels[key], icon: icons[key], href: key === "today" ? "/admin" : "/admin/" + key,
      current: key === section, more: key === "log", ...(key === "today" ? { badge: waiting } : {}) })),
    { key: "offers", text: "შეთავაზებები", icon: "connections", href: "/admin/offers", more: true, current: section === "offers" },
    { key: "account", text: "ჩემი კაბინეტი", icon: "settings", href: "/cabinet", more: true },
  ]
  return <CabinetShell initial={mode === "light" || mode === "dark" ? mode : "auto"} header={<SignOutButton />}
    dock={{ name, links, home: "/admin", area: "ადმინი" }}>
    <main className="adm"><SessionRefresh />{children}</main>
  </CabinetShell>
}
