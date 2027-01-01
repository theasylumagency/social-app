import type {Pilot} from "./pilot"
import {studioProof} from "./studio-meta"

// Public Login for Business configuration, User access, ads_read only.
// Only the two portfolios in this closed-beta exercise see this optional check.
export const adConfigId="2395645327876678"
// Separate Business Login: expiring business integration token, Ad accounts /
// ADVERTISE, ads_management. This internal check never replaces discovery.
export const adManagementConfigId="1214602187772102"
// Only these two Page/portfolio pairs may start or finish the check.
// The signed connection separately pins the current brand, ad account and revision.
export function managementPilot(p:Pilot){
  if(p.graph.appId!=="1717116366864383"||p.connectedPage?.id!==p.pageId)return false
  return (p.graph.businessId==="4568349533377368"&&p.pageId==="1549294398259662")||
    (p.graph.businessId==="2956711234714981"&&p.pageId==="1508339252367474")
}
export const isAdsCallback=(state:string)=>/^(?:ad|am|ar)_/.test(state)

export function adGrant(pilot:Pilot,sessionId:string){
  const {ownerId,brandId,pageId,graph,connectedPage,key}=pilot
  const businessId=graph.businessId
  if(!sessionId||!pageId||!connectedPage||pageId!==connectedPage.id||graph.appId!=="1717116366864383"||
    (businessId!=="4568349533377368"&&businessId!=="2956711234714981"))return null
  const scope={ownerId,brandId,sessionId,review:false}
  return {
    href:"/api/meta/trial?panel=ads&brand="+encodeURIComponent(brandId),
    settings:"https://business.facebook.com/latest/settings/ad_accounts/?business_id="+businessId,
    // Meta shows the portfolio's account rows. Never send an unmasked account
    // number, a session proof or a return URL in an outbound link.
    billing:"https://business.facebook.com/latest/billing_hub?business_id="+businessId,
    csrf:studioProof(scope,key,"facebook",pageId,"ads_read",businessId)
  }
}
