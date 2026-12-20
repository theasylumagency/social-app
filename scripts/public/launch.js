// The public site disallows form submissions. Only the public host is carried
// to app.unda.pro, never paths, tracking parameters or URL credentials.
(() => {
  const input = document.getElementById("launch-site")
  const field = document.getElementById("launch-field")
  const status = document.getElementById("launch-error")
  const start = document.getElementById("launch-go")
  if (!input || !field || !status || !start) return

  function hostFrom(text) {
    const value = text.trim()
    if (!value) return ""
    if (/[\s\\\p{Cc}]/u.test(value) || value.length > 260) return null
    const address = /^https?:\/\//i.test(value) ? value : "https://" + value
    if (!/^https?:\/\/[^/?#]/i.test(address) || /[@%]/.test(address.split("/")[2].split(/[?#]/)[0])) return null
    try {
      const {hostname, port, username, password} = new URL(address)
      if (username || password || port || hostname.length + "https:///".length > 250 ||
          !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}$/.test(hostname) ||
          /\.(?:local|localhost|internal|test|invalid|example|onion|arpa)$/.test(hostname) ||
          /(?:^|\.)(?:facebook\.com|fb\.com|fb\.me|instagram\.com)$/.test(hostname)) return null
      return hostname
    } catch { return null }
  }
  function update(showError = false) {
    const host = hostFrom(input.value)
    const url = new URL("https://app.unda.pro/research")
    if (host) url.searchParams.set("website", host)
    start.href = url.href
    if (host === null && showError) {
      input.setAttribute("aria-invalid", "true")
      status.textContent = "მიუთითე ბიზნესის საჯარო ვებსაიტი, მაგალითად unda.pro, ან დატოვე ველი ცარიელი."
      input.focus()
      return false
    }
    status.textContent = ""
    input.removeAttribute("aria-invalid")
    return true
  }
  input.addEventListener("input", () => update())
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing) return
    event.preventDefault()
    start.click()
  })
  start.addEventListener("click", event => {
    if (!update(true)) event.preventDefault()
  })
  window.addEventListener("pageshow", () => update())
  update()
  field.hidden = false
})()
