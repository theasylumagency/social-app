import {
  BUYER_PROMPT, BUYER_SCHEMA, buyerPriceOwners, validateBuyerResearch,
  type BuyerDecision, type BuyerResearch, type makeBuyerInput,
} from "../../blueprints/social/brand-discovery/commercial"
import { validateSchema } from "../../blueprints/social/brand-discovery/validation"
import type { BrandReasoner } from "../../infrastructure/models/brand-reasoning"

type Input = ReturnType<typeof makeBuyerInput>
type Assignment = {
  decisions: (Omit<BuyerDecision,"offerKeys"> & {decisionKey:string})[]
  coverage: Record<string,string[]>
}

// Every offer requires a model-authored assignment. Different lines may share a
// decision and the same line can serve several buyers. No guesses by position,
// price, name, or by attaching unmentioned lines to the last decision.
function coverageSchema(input: Input) {
  const keys = input.offers.map(o=>o.offerKey)
  const rows = BUYER_SCHEMA.properties.decisions
  const ids = { type: "string", enum: Array.from({length:rows.maxItems}, (_,i)=>"d"+(i+1)) }
  const {offerKeys, priceIds, ...analysis} = rows.items.properties
  void offerKeys // Replaced by the model-authored coverage map.
  const observed = input.prices?.items.map(item=>item.id) ?? []
  // Avoid expanding an already large coverage schema with a second catalogue.
  // The independent validator checks every ID and its owner in both paths.
  const enumerate = observed.length <= 32 && observed.length + (keys.length+1)*ids.enum.length <= 500
  const allowedPrices = !observed.length ? {...priceIds,maxItems:0}
    : enumerate ? {...priceIds,items:{...priceIds.items,enum:observed}} : priceIds
  const properties = {decisionKey:ids,priceIds:allowedPrices,...analysis}
  return {
    type:"object", additionalProperties:false, required:["decisions","coverage"],
    properties:{
      decisions:{ ...rows, items:{ ...rows.items, required:Object.keys(properties), properties } },
      coverage:{
        type:"object", additionalProperties:false, required:keys,
        properties:Object.fromEntries(keys.map(k=>[k,{type:"array",minItems:1,maxItems:rows.maxItems,items:ids}])),
      },
    },
  }
}

function resolve(value:Assignment, input:Input): {errors:string[],result:BuyerResearch} {
  const byId = new Map<string,string[]>()
  const errors: string[] = []
  for (const {decisionKey} of value.decisions) {
    if (byId.has(decisionKey)) errors.push("Each decisionKey must be unique: "+decisionKey)
    byId.set(decisionKey,[])
  }
  for (const {offerKey} of input.offers) {
    for (const id of value.coverage[offerKey]!) {
      const offers = byId.get(id)
      if (!offers) errors.push("For "+offerKey+" reference a decision you actually wrote, not "+id)
      else if (offers.includes(offerKey)) errors.push("Duplicate decision reference for "+offerKey)
      else offers.push(offerKey)
    }
  }
  const decisions = value.decisions.map(({decisionKey,...row})=>{
    const offerKeys = byId.get(decisionKey)!
    if (!offerKeys.length) errors.push("No offer assigned to "+decisionKey+". Revise the analysis or its coverage.")
    return {...row,offerKeys}
  })
  const result = {decisions}
  // Preserve the original dossier contract, including price ownership and clipping checks.
  errors.push(...validateSchema(result,BUYER_SCHEMA),...validateBuyerResearch(result,input))
  return {errors,result}
}

export async function analyzeBuyerDecisions(reason:BrandReasoner,input:Input & {channelAssessments?:unknown}): Promise<BuyerResearch> {
  // The same evidence and ownership checks apply to both response formats.
  const idsByOffer = new Map<string,string[]>()
  for (const [id,key] of buyerPriceOwners(input)) {
    if (!idsByOffer.has(key)) idsByOffer.set(key,[])
    idsByOffer.get(key)!.push(id)
  }
  const source = {...input}
  delete source.categoryOwners
  const context = idsByOffer.size ? {...source, priceIdsByOffer:Object.fromEntries(idsByOffer)} : source
  if (!input.channelAssessments || input.offers.length < 2) return reason<BuyerResearch>({
    step:"buyer_decision", version:"buyer-decision-v3", prompt:BUYER_PROMPT, input:context, schema:BUYER_SCHEMA,
    validate:value=>validateBuyerResearch(value as BuyerResearch,input),
  })
  const schema = coverageSchema(input)
  const assigned = await reason<Assignment>({
    step:"buyer_decision", version:"buyer-coverage-v5", schema, input:context,
    prompt: BUYER_PROMPT + `
Give each decision a unique decisionKey. In coverage map every offer to the decisionKey(s) that actually discuss it.
Use only keys in your decisions. Make the connection to each covered line clear. Add a decision if necessary.`,
    validate:value=>resolve(value as Assignment,input).errors,
  })
  if (validateSchema(assigned,schema).length) throw Error("MODEL_CONTRACT: invalid buyer assignments")
  const {result,errors} = resolve(assigned,input)
  if (errors.length) throw Error("MODEL_CONTRACT: "+errors.slice(0,4).join("; "))
  return result
}
