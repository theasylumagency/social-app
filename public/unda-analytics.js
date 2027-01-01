// UNDA's shared, first-party consent controller. Never load a vendor before opt-in.
// GTM only supplies the three approved public IDs, independently per destination.
;(() => {
  "use strict"
  const app = location.hostname === "app.unda.pro"
  if (location.protocol !== "https:" || (!app && location.hostname !== "unda.pro") ||
      window.top !== window.self || document.getElementById("unda-choices")) return
  const ids = {ga: "G-W0BNR107W7", meta: "1146997304874892", clarity: "zwx5vmbr80"}
  const allowed = new Set(["registration_start","sign_up","email_verified","research_start",
    "research_complete","view_research_result","select_plan","page_view"])
  const plans = new Set(["solo","studio","agency","free"])
  const routes = new Set(["/","/privacy","/terms","/refunds",...(app ?
    ["/register","/login","/cabinet","/cabinet/brand","/cabinet/metrics","/research","/subscription",
     "/onboarding","/workspace","/workspace/overview","/workspace/week","/workspace/brand",
     "/workspace/content","/workspace/strategy","/workspace/connections","/workspace/results","/workspace/settings"] :
    ["/social"])])
  const tabs = new Set(["overview","brand","strategy","subscription","connections","week","content","results","settings"])
  const flags = {ad_storage:"denied",ad_user_data:"denied",ad_personalization:"denied",analytics_storage:"denied"}
  const scope = "; Path=/; Secure; SameSite=Lax"
  const read = key => {
    try {return document.cookie.split(/;\s*/).find(x=>x.startsWith(key+"="))?.slice(key.length+1)}
    catch {return undefined}
  }
  const choice = () => {
    const value=read("unda_choice_v1")
    return /^[01]{2}$/.test(value||"") ? value : ""
  }
  const clear = (key,domain="") => { document.cookie=key+"=; Max-Age=0"+scope+domain }
  const analytics = () => choice()[0]==="1"
  const marketing = () => choice()[1]==="1"
  const pending = {unda_pending_signup:"sign_up",unda_pending_verified:"email_verified",unda_pending_research:"research_start"}
  let active = "", previous="", started=false, ga=false, meta=false, replay=false
  const gaQueue=[], metaQueue=[]
  const safePath = () => location.pathname.replace(/\/$/,"") || "/"
  // The application may carry brand names, IDs and return URLs in its query.
  // Drop unrecognized data entirely. Never record password, OAuth or payment pages.
  function current() {
    const path=safePath()
    if (!routes.has(path) || /(?:token|password|secret|reset|invite|code|email|session|access_key|signature|state)=/i.test(location.search+location.hash)) return null
    const tab = new URLSearchParams(location.search).get("tab")
    const section = path==="/cabinet" && tabs.has(tab) ? "?tab="+tab : ""
    return {page_location:location.origin+path+section,page_title:"UNDA · "+(section ? tab : path),page_referrer:referrer()}
  }
  function referrer() {
    try {const url=new URL(document.referrer);return /^https?:$/.test(url.protocol) ? url.origin+"/" : ""}
    catch {return ""}
  }
  function campaign() {
    const fields={}
    if (!app) for(const key of ["source","medium","campaign","content","term","id"]) {
      const v=new URLSearchParams(location.search).get("utm_"+key)
      if(v && /^[\p{L}\p{N}._ ~-]{1,80}$/u.test(v) && !/\d{8,}/.test(v))
        fields["campaign_"+(key==="campaign"?"name":key)]=v
    }
    return fields
  }
  // Replay and pixel libraries use the browser URL themselves. Only permit a
  // bounded set of public routes, campaign fields and safe internal destinations.
  function safeURL(url, nested=false) {
    const path=url.pathname.replace(/\/$/,"")||"/"
    if (!routes.has(path) || (url.hash && !/^#[a-z][a-z0-9-]{0,32}$/i.test(url.hash))) return false
    for (const [k,v] of url.searchParams) {
      if (/^utm_(source|medium|campaign|content|term|id)$/.test(k) &&
          /^[\p{L}\p{N}._ ~-]{1,80}$/u.test(v) && !/\d{8,}/.test(v)) continue
      if (k==="fbclid" && /^[A-Za-z0-9_-]{1,400}$/.test(v) && marketing()) continue
      if (k==="tab" && tabs.has(v) || k==="verified" && v==="1" || k==="via" && v==="friend") continue
      if (k==="next" && !nested && /^\/[a-z]/.test(v) && safeURL(new URL(v,location.origin),true)) continue
      return false
    }
    return true
  }
  function vendorSafe() {
    try {
      if(!safeURL(new URL(location.href)))return false
      if(!document.referrer)return true
      const u=new URL(document.referrer)
      if(u.hostname==="unda.pro" || u.hostname==="app.unda.pro") return safeURL(u)
      return u.pathname==="/" && !u.search && !u.hash
    } catch {return false}
  }
  const firstPath=safePath()
  const replaySafe=()=>firstPath===safePath() && vendorSafe() && (!app || (
    ["/terms","/privacy","/refunds"].includes(safePath()) &&
    Boolean(document.querySelector(".cab-public > main.cab-main > section.cab-panel#part-1")) &&
    !document.querySelector(".cab-body,.cab-menu,.cab-profile")
  ))
  function script(src) {
    const node=document.createElement("script")
    node.async=true
    node.referrerPolicy="no-referrer"
    node.src=src
    document.head.append(node)
  }
  function gtag(){window.dataLayer.push(arguments)}
  function sendGA([name,fields]) {
    if (analytics() && current()) gtag("event",name,{...fields,send_to:ids.ga})
  }
  function sendMeta([name,fields]) {
    if (!marketing() || !vendorSafe() || !current())return
    const standard={page_view:"PageView",sign_up:"CompleteRegistration"}
    window.fbq(standard[name]?"trackSingle":"trackSingleCustom",ids.meta,standard[name]||name,fields)
  }
  function record(name,plan) {
    const page=current()
    if (!started || !page || !allowed.has(name) || (name==="select_plan" && !plans.has(plan))) return
    const extra=name==="select_plan"?{plan}:{}
    if(analytics()) {
      const item=[name,{...page,...extra}]
      if(ga)sendGA(item)
      else if(gaQueue.length<40)gaQueue.push(item)
    }
    if(marketing() && vendorSafe()) {
      const item=[name,extra]
      if(meta)sendMeta(item)
      else if(metaQueue.length<40)metaQueue.push(item)
    }
  }
  window.addEventListener("unda:tag",({detail:id})=>{
    const page=current()
    if(!started || !page || active!==choice())return
    if(id===ids.ga && analytics() && !ga) {
      ga=true
      // Only the consent-scoped GA4 tag in GTM initializes the stream.
      // A parallel direct loader would emit an extra unsanitized page_view.
      window.dataLayer.push({event:"unda_ga_init"})
      gaQueue.splice(0).forEach(sendGA)
    }
    if(id===ids.meta && marketing() && !meta && vendorSafe() && !window.fbq) {
      meta=true
      const fb=window.fbq=window._fbq=function(){
        if(fb.callMethod)fb.callMethod.apply(fb,arguments)
        else fb.queue.push(arguments)
      }
      fb.push=fb; fb.loaded=true; fb.version="2.0"; fb.queue=[]
      fb("set","autoConfig",false,ids.meta)
      fb("init",ids.meta)
      script("https://connect.facebook.net/en_US/fbevents.js")
      metaQueue.splice(0).forEach(sendMeta)
    }
    if(id===ids.clarity && analytics() && !replay && replaySafe() && !window.clarity) {
      replay=true
      document.documentElement.setAttribute("data-clarity-mask","true")
      const clarity=window.clarity=function(){(clarity.q=clarity.q||[]).push(arguments)}
      clarity("consentv2",{analytics_Storage:"granted",ad_Storage:"denied"})
      script("https://www.clarity.ms/tag/"+ids.clarity)
    }
  })
  function navigate() {
    const page=current()
    if(!page){previous="";return}
    if(started && active!==choice())return
    if(!started){
      active=choice()
      if(!active.includes("1"))return
      started=true
      window.dataLayer=window.dataLayer||[]
      gtag("consent","default",flags)
      if(analytics()){
        gtag("consent","update",{...flags,analytics_storage:"granted"})
        gtag("set",{...page,...campaign(),send_page_view:false,cookie_domain:"auto",
          cookie_flags:"SameSite=Lax;Secure",allow_google_signals:false,allow_ad_personalization_signals:false})
      }
      window.dataLayer.push({"gtm.start":Date.now(),event:"gtm.js"})
      script("https://www.googletagmanager.com/gtm.js?id=GTM-P4KH2LQM")
    }
    if(previous!==page.page_location) {
      previous=page.page_location
      record("page_view")
    }
    if(app) for(const [key,name] of Object.entries(pending)) {
      if(read(key)===name) {clear(key); if(!read(key)) record(name)}
    }
  }
  window.addEventListener("unda:navigation",navigate)
  window.addEventListener("unda:measure",({detail})=>{
    if(detail && ["registration_start","research_complete","view_research_result","select_plan"].includes(detail.name)){
      navigate()
      record(detail.name,detail.plan)
    }
  })
  // Keep public legal-page replays in a separate document from private app views.
  if(app)window.addEventListener("popstate",e=>{
    if(replay && !replaySafe()){e.stopImmediatePropagation();location.reload()}
  },true)
  if(app)document.addEventListener("click",e=>{
    if(!replay || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button!==0)return
    const link=e.target.closest?.("a[href]")
    if(!link || link.target || link.hasAttribute("download"))return
    const u=new URL(link.href,location.href)
    if(u.origin===location.origin && (u.pathname!==location.pathname || u.search!==location.search)) {
      e.preventDefault()
      location.assign(u.href)
    }
  },true)
  if(!app)document.addEventListener("click",e=>{
    const a=e.target.closest?.("a[href]")
    if(!a || !started)return
    const u=new URL(a.href,location.origin)
    if(u.origin!=="https://app.unda.pro")return
    const next=u.pathname==="/login" && u.searchParams.get("next")
    const target=next && next.startsWith("/cabinet?") ? new URL(next,u.origin) : u
    if(target.pathname==="/sandbox/start" || (target.pathname==="/cabinet" && target.searchParams.get("tab")==="subscription"))
      record("select_plan",target.searchParams.get("plan"))
    if(u.pathname==="/research" && a.id==="choose-free")record("select_plan","free")
  },true)
  function revoke(next) {
    if(!next.startsWith("1")) {
      if(ga)gtag("consent","update",flags)
      if(replay)window.clarity("consentv2",{analytics_Storage:"denied",ad_Storage:"denied"})
    }
    if(meta && next[1]!=="1")window.fbq("consent","revoke")
    for(const part of document.cookie.split(/;\s*/)){
      const k=part.split("=")[0]
      if((!next.startsWith("1") && /^(_ga(_[A-Z0-9]+)?|_gid|_clck|_clsk)$/.test(k)) ||
        (next[1]!=="1" && /^_fb[pc]$/.test(k)) || (!next.includes("1") && (Object.hasOwn(pending,k)||k==="unda_study_stage"))){
        clear(k);clear(k,"; Domain=unda.pro")
      }
    }
  }
  function ui() {
    const host=document.createElement("div")
    host.id="unda-choices"
    host.setAttribute("data-clarity-mask","true")
    const root=host.attachShadow({mode:"open"})
    root.innerHTML=`
      <style>
      :host{position:fixed;z-index:2147483600;bottom:max(14px,env(safe-area-inset-bottom));left:14px;display:block;color-scheme:dark;color:#f5f7fc;text-align:left;font:14px/1.55 system-ui,sans-serif;letter-spacing:normal}
      *{box-sizing:border-box} [hidden]{display:none!important}
      section{width:min(440px,100vw - 28px);max-height:calc(100dvh - 40px);overflow:auto;padding:20px;background:#12171c;border:1px solid #41494f;border-radius:18px;box-shadow:0 14px 64px #0006}
      h2{font-size:17px;line-height:1.4;margin:0 0 8px;font-weight:600}
      p{margin:0 0 12px;color:#d0d7dd} a{color:#b6efdc;text-underline-offset:3px}
      button{background:#262f35;border:1px solid #56626c;color:inherit;padding:10px 12px;border-radius:10px;min-height:42px;font:inherit;font-size:13px;cursor:pointer}
      button:hover{border-color:#b6efdc} :focus-visible{outline:2px solid #b6efdc;outline-offset:2px}
      #manage{min-height:32px;font-size:11px;border-radius:22px;background:#171e23ee;padding:6px 11px}
      nav{display:flex;gap:8px;margin:10px 0 0;flex-wrap:wrap}
      nav button{flex:1 1 120px;background:#e3ede9;border-color:#e3ede9;color:#101a18;font-weight:600}
      #more,#save{width:100%;margin-top:8px}label{display:flex;gap:9px;align-items:flex-start;margin:12px 0}
      input{accent-color:#b6efdc;width:18px;height:18px;flex-shrink:0}small{display:block;color:#c5cdd4;margin-top:2px;font-size:12px}
      @media(max-width:460px){section{padding:15px;font-size:13px}nav button{padding:8px 5px}}
      </style>
      <button id="manage" aria-expanded="false" aria-controls="panel">ქუქიების მართვა</button>
      <section id="panel" role="region" aria-labelledby="title" hidden>
        <h2 id="title">ქუქიების არჩევა</h2>
        <p>თქვენი თანხმობით ვაანალიზებთ საიტის გამოყენებას და ვზომავთ რეკლამის შედეგებს. არჩევანი ორივე დომენზე მოქმედებს. <a href="https://unda.pro/privacy#part-11" target="_blank" rel="noopener noreferrer">ვრცლად</a></p>
        <div id="details" hidden>
          <label><input id="stats" type="checkbox"><span>ანალიტიკა<small>Google Analytics 4 და Microsoft Clarity. საჯარო გვერდებზე სესიებს ტექსტის დაფარვით ვიწერთ.</small></span></label>
          <label><input id="ads" type="checkbox"><span>რეკლამა<small>Meta Pixel აღრიცხავს გვერდების ნახვასა და მოქმედებებს რეკლამის შედეგების შესაფასებლად.</small></span></label>
          <small id="notice" hidden>არჩევანის შეცვლისას გვერდი განახლდება.</small>
          <button id="save">არჩევანის შენახვა</button>
        </div>
        <nav><button id="deny">მხოლოდ აუცილებელი</button><button id="allow">ყველას მიღება</button></nav>
        <button id="more" aria-controls="details" aria-expanded="false">პარამეტრები</button>
      </section>`
    document.body.append(host)
    const el=id=>root.getElementById(id)
    function details(show){
      el("details").hidden=!show
      el("more").setAttribute("aria-expanded",String(show))
      el("more").textContent=show?"დახურვა":"პარამეტრები"
    }
    function open(show) {
      el("stats").checked=analytics()
      el("ads").checked=marketing()
      el("manage").hidden=show
      el("manage").setAttribute("aria-expanded",String(show))
      el("panel").hidden=!show
      el("notice").hidden=!started
      details(show && Boolean(choice()))
    }
    const hide=()=>{open(false);el("manage").focus({preventScroll:true})}
    function save(value) {
      const before=choice()
      try{document.cookie="unda_choice_v1="+value+"; Domain=unda.pro; Max-Age=15552000"+scope}catch{}
      hide()
      if(choice()!==value)return
      if(before!==value && started){revoke(value);location.reload();return}
      if(value==="00")revoke(value)
      navigate()
    }
    el("manage").onclick=()=>{open(true);details(true);el("stats").focus()}
    el("more").onclick=()=>{if(el("details").hidden){details(true);el("stats").focus()}else hide()}
    el("save").onclick=()=>save((el("stats").checked?"1":"0")+(el("ads").checked?"1":"0"))
    el("deny").onclick=()=>save("00")
    el("allow").onclick=()=>save("11")
    root.addEventListener("keydown",e=>{if(e.key==="Escape")hide()})
    open(!choice() && !!current())
    function sync(){
      if(started && choice()!==active){revoke(choice());location.reload()}
      else if(!started && choice()){open(false);navigate()}
    }
    window.addEventListener("pageshow",sync)
    document.addEventListener("visibilitychange",()=>{if(!document.hidden)sync()})
    window.cookieStore?.addEventListener("change",event=>{
      if([...event.changed,...event.deleted].some(item=>item.name==="unda_choice_v1"))sync()
    })
  }
  if(document.body)ui()
  else document.addEventListener("DOMContentLoaded",ui,{once:true})
  navigate()
})()
