// Progressive enhancement for the public website field. No form submission.
(() => {
  "use strict"
  const field = document.getElementById("launch-field")
  const input = document.getElementById("launch-site")
  if (!field || !input || input.parentElement !== field || document.getElementById("launch-voice")) return

  const button = document.createElement("button")
  const status = document.createElement("span")
  button.id = "launch-voice"
  button.type = "button"
  button.setAttribute("aria-controls", input.id)
  const info = "ხმას ბრაუზერის სერვისი ამუშავებს. მისამართის შესწორება შეგიძლია."
  button.setAttribute("aria-description", info)
  status.id = "launch-voice-status"
  status.setAttribute("role", "status")
  status.setAttribute("aria-atomic", "true")
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  const icon = document.createElementNS(svg.namespaceURI, "path")
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.setAttribute("width", "20")
  svg.setAttribute("height", "20")
  icon.setAttribute("stroke", "currentColor")
  icon.setAttribute("stroke-width", "1.75")
  icon.setAttribute("stroke-linecap", "round")
  svg.append(icon)
  button.append(svg)

  if (window.getComputedStyle(field).position === "static") field.style.position = "relative"
  input.style.paddingInlineEnd = "50px"
  Object.assign(button.style, {
    position: "absolute", zIndex: "1", display: "grid", placeItems: "center",
    minWidth: "0", minHeight: "0", margin: "0", padding: "0", cursor: "pointer",
    border: "0", borderRadius: "8px", background: "transparent", boxShadow: "none",
  })
  Object.assign(status.style, { display: "block", fontSize: "0.85rem", lineHeight: "1.5" })
  field.append(button, status)

  function place() {
    const size = Math.min(40, Math.max(0, input.offsetHeight - 4))
    button.style.width = button.style.height = size + "px"
    button.style.top = input.offsetTop + (input.offsetHeight - size) / 2 + "px"
    button.style.left = input.offsetLeft + input.offsetWidth - size - 4 + "px"
    button.style.color = window.getComputedStyle(input).color
  }
  place()
  if (window.ResizeObserver) {
    const observer = new window.ResizeObserver(place)
    observer.observe(field)
    observer.observe(input)
  }
  window.addEventListener("resize", place)
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", place)

  function paint(recording, message) {
    const label = recording ? "კარნახის დასრულება" : "ვებსაიტის მისამართის კარნახი ქართულად"
    button.title = label + " · " + info
    button.setAttribute("aria-label", label)
    button.setAttribute("aria-pressed", String(recording))
    icon.setAttribute("fill", recording ? "currentColor" : "none")
    icon.setAttribute("d", recording ? "M6 6h12v12H6z" :
      "M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1M12 18v4m-4 0h8")
    status.textContent = message
  }
  paint(false, "")

  const marks = new Map([
    ["წერტილი", "."], ["dot", "."], ["დეფისი", "-"], ["ტირე", "-"], ["dash", "-"],
    ["hyphen", "-"], ["ორწერტილი", ":"], ["colon", ":"], ["სლეში", "/"], ["slash", "/"],
  ])
  function address(words) {
    return words.trim().split(/\s+/u).map(word => marks.get(word.toLowerCase()) || word)
      .join(" ").replace(/\s*([.:/-])\s*/gu, "$1")
  }

  const fallback = "შეგიძლია აკრიფო მისამართი ან კლავიატურის მიკროფონი გამოიყენო."
  const unavailable = "ამ ბრაუზერში ქართული კარნახი მიუწვდომელია. " + fallback
  const failed = "ხმა ვერ ამოვიცანით. სცადე ხელახლა ან აკრიფე მისამართი."
  let session, timer, stopping
  function finish(message, abort = false) {
    const active = session
    session = null
    window.clearTimeout(timer)
    paint(false, message)
    if (abort) {
      try { active?.abort() } catch { /* The browser may already have closed it. */ }
    }
  }
  function cancel() {
    if (session) finish("კარნახი გაუქმდა.", true)
  }
  function editable() {
    return input.isConnected && !input.readOnly && !input.disabled && !input.closest("[hidden],[inert]")
  }
  input.addEventListener("input", () => session ? cancel() : (status.textContent = ""))
  input.form?.addEventListener("submit", cancel, true)
  document.addEventListener("keydown", event => { if (event.key === "Escape") cancel() })
  document.addEventListener("visibilitychange", () => { if (document.hidden) cancel() })
  window.addEventListener("pagehide", cancel)
  function outside(event) {
    if (session && event.target !== input && !button.contains(event.target)) cancel()
  }
  document.addEventListener("pointerdown", outside, true)
  document.addEventListener("focusin", outside, true)
  button.addEventListener("mousedown", event => event.preventDefault())
  button.addEventListener("click", () => {
    try {
      if (session) {
        if (stopping) return
        stopping = true
        status.textContent = "ვამუშავებთ…"
        window.clearTimeout(timer)
        timer = window.setTimeout(cancel, 8000)
        session.stop()
        return
      }
      if (!editable()) return
      const Engine = window.SpeechRecognition || window.webkitSpeechRecognition
      if (!Engine) {
        paint(false, unavailable)
        input.focus()
        return
      }
      const before = input.value
      const from = input.selectionStart ?? before.length
      const to = input.selectionEnd ?? from
      const current = new Engine()
      let words = ""
      current.lang = "ka-GE"
      current.continuous = current.interimResults = false
      current.onresult = event => {
        if (session === current) words = Array.from(event.results, result => result[0]?.transcript || "").join(" ")
      }
      current.onerror = event => {
        if (session !== current) return
        const denied = event.error === "not-allowed" || event.error === "service-not-allowed"
        finish(denied ? "მიკროფონზე წვდომა არ გვაქვს. " + fallback :
          event.error === "language-not-supported" ? unavailable : failed)
        input.focus()
      }
      current.onend = () => {
        if (session !== current) return
        if (!editable() || before !== input.value) return cancel()
        const text = address(words)
        if (!text) return finish(failed)
        if (input.maxLength >= 0 && before.length + text.length - (to - from) > input.maxLength)
          return finish("მისამართი მეტისმეტად გრძელია. ჩანაწერი უცვლელია.")
        finish("")
        input.setRangeText(text, from, to, "end")
        input.dispatchEvent(new Event("input", { bubbles: true }))
        status.textContent = "გაგრძელებამდე გადაამოწმე მისამართი."
        input.focus()
      }
      session = current
      stopping = false
      paint(true, "გისმენთ… წერტილის ადგილას შეგიძლია თქვა „წერტილი“.")
      timer = window.setTimeout(cancel, 60000)
      current.start()
    } catch { finish(failed, true) }
  })
})()
