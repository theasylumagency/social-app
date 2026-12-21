"use client"
import { useRouter } from "next/navigation"
import { OwnerInsights } from "../workspace/owner-insights"

export function CabinetInsightForm({ brandId }: { brandId: string }) {
  const router = useRouter()
  return <div id="cab-insight-form">
    <OwnerInsights key={brandId} cabinet brandId={brandId} onSave={() => router.refresh()} />
  </div>
}
