import { applyCard } from "../weekly-planning/order-card"
import type { Pool } from "pg"
import { VisualError } from "./policy"
import { generateImageFromPrompt, type ImageMetering } from "../../infrastructure/openai/image-generation"
import { usdToGel } from "../../infrastructure/exchange-rate"
import { claimVisualGeneration, markVisualGenerationFailed, markVisualGenerationSucceeded } from "../../infrastructure/postgres/visual-generation-store"

export async function runVisualGeneration(pool: Pool, id: string, generate = generateImageFromPrompt) {
  const claim = await claimVisualGeneration(pool, id)
  if (!claim) return
  // A Flitt sandbox order still uses the real provider. Capture the conversion on
  // this request so a future change in USD/GEL cannot alter a past month's costs.
  const quote = generate === generateImageFromPrompt ? usdToGel() : Promise.resolve(null)
  let meter: ImageMetering = { requestId: null, usage: null, model: claim.model }
  try {
    const generated = await generate(claim, { onMetering: observed => { meter = observed } })
    const image = claim.overlay ? await applyCard(generated,claim.overlay) : generated
    const exchange = await quote
    await markVisualGenerationSucceeded(pool, claim.access, id, claim.token, {
      ...image, metadata: { ...image.metadata, exchange, attachmentTracking: true },
    })
  } catch (error) {
    console.error("Visual generation failed", { generationId: id, code: error instanceof VisualError ? error.code : "generation_failed" })
    // Failed delivery releases the credit but cannot undo a billable API call.
    // Persist known consumption before the existing status trigger copies it.
    if (meter.requestId || meter.usage) {
      try {
        const metadata = { usage: meter.usage, requestedModel: claim.model, returnedModel: meter.model, exchange: await quote, attachmentTracking: true }
        await pool.query(`UPDATE visual_generations SET provider_request_id=$3, metadata=metadata || $4::jsonb,
          model=coalesce(nullif(btrim($4::jsonb->>'returnedModel'),''),model)
          WHERE id=$1 AND lease_token=$2 AND status='pending'`, [id, claim.token, meter.requestId, JSON.stringify(metadata)])
      } catch {
        console.warn("Visual usage unavailable", { generationId: id })
      }
    }
    await markVisualGenerationFailed(pool, id, claim.token, error instanceof VisualError ? error.message : "გამოსახულება ვერ შეიქმნა ან ვერ შეინახა. კრედიტი არ ჩამოიჭრილა; ხელახლა სცადეთ.")
  }
}
