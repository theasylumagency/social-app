import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import test from "node:test"

const script = readFileSync(new URL("./u40-voice.js", import.meta.url), "utf8")

// No browser, network, DOM library, microphone or real navigation.
function page(support = "SpeechRecognition") {
  const nodes = new Map()
  class Element extends EventTarget {
    style = {}
    children = []
    attributes = {}
    constructor(id) {
      super()
      if (id) { this.id = id; nodes.set(id, this) }
    }
    setAttribute(name, value) { this.attributes[name] = value }
    append(...children) {
      for (const child of children) {
        child.parentElement = this
        this.children.push(child)
        if (child.id) nodes.set(child.id, child)
      }
    }
    contains(other) { return other === this || this.children.some(child => child.contains(other)) }
    closest() { return null }
    focus() { this.focused = true }
    setRangeText(text, from, to, mode) {
      assert.equal(mode, "end")
      this.value = this.value.slice(0, from) + text + this.value.slice(to)
      this.selectionStart = this.selectionEnd = from + text.length
    }
    emit(name) { this.dispatchEvent(new Event(name)) }
  }
  const sessions = []
  class Recognition {
    constructor() { sessions.push(this) }
    start() { this.started = true }
    abort() { this.aborted = true; this.onend() }
    stop() { this.onend() }
    result(text) { this.onresult({ results: [[{transcript:text}]] }) }
  }
  let timer
  const window = Object.assign(new Element(), {
    [support]: Recognition,
    getComputedStyle: () => ({position:"static",color:"#222"}),
    setTimeout: callback => { timer = callback },
    clearTimeout: () => { timer = undefined },
  })
  const document = Object.assign(new Element(), {
    getElementById: id => nodes.get(id),
    createElement: () => new Element(),
    createElementNS: () => new Element(),
  })
  const field = new Element("launch-field")
  const input = Object.assign(new Element("launch-site"), {
    value:"", maxLength:260, isConnected:true, form:new Element(),
    offsetTop:25, offsetLeft:0, offsetHeight:48, offsetWidth:300,
  })
  field.append(input)
  let updates = 0
  input.addEventListener("input", e => { if (e.bubbles) updates++ })
  const boot = () => runInNewContext(script, { document, window, Event })
  boot()
  boot()
  const button = nodes.get("launch-voice")
  const status = nodes.get("launch-voice-status")
  return {input, field, button, status, sessions, window, document,
    click: () => button.emit("click"), updates: () => updates, timeout: () => timer()}
}

test("the deferred script is idempotent, accessible and opt-in", () => {
  const {field, button, status, sessions} = page()
  assert.equal(field.children.length,3)
  assert.equal(button.type,"button")
  assert.equal(button.attributes["aria-controls"],"launch-site")
  assert.equal(button.attributes["aria-pressed"],"false")
  assert.match(button.attributes["aria-label"],/კარნახი/)
  assert.equal(status.attributes.role,"status")
  assert.equal(sessions.length,0)
  assert.equal(button.style.left,"256px")
})

test("Georgian dictation inserts the final address in the selection and only notifies input", () => {
  const {input, click, sessions, button, updates, status} = page("webkitSpeechRecognition")
  input.value = "https://site/products"
  input.selectionStart = 8
  input.selectionEnd = 12
  click()
  const active = sessions[0]
  assert.ok(active.started)
  assert.equal(active.lang,"ka-GE")
  assert.equal(active.continuous,false)
  assert.equal(active.interimResults,false)
  assert.equal(button.attributes["aria-pressed"],"true")
  active.result("rodo დეფისი home წერტილი ge")
  assert.equal(input.value,"https://site/products")
  click()
  assert.equal(input.value,"https://rodo-home.ge/products")
  assert.equal(updates(),1)
  assert.equal(button.attributes["aria-pressed"],"false")
  assert.match(status.textContent,/გადაამოწმე/)
  active.onend()
  assert.equal(updates(),1)
})

test("denied, unsupported and failed recognition retain a manual input path", () => {
  const fallback = page("unsupported")
  fallback.click()
  assert.equal(fallback.sessions.length,0)
  assert.ok(fallback.input.focused)
  assert.match(fallback.status.textContent,/კლავიატურის/)
  const {input, status, sessions, click, updates} = page()
  input.value = "unda.pro"
  click()
  sessions[0].result("rodo dot ge")
  sessions[0].onerror({error:"not-allowed"})
  sessions[0].onend()
  assert.match(status.textContent,/წვდომა/)
  assert.equal(input.value,"unda.pro")
  click()
  sessions[1].onend()
  assert.match(status.textContent,/ვერ ამოვიცანით/)
  assert.equal(updates(),0)
})

test("late results cannot overwrite edits, follow submission, persist after hiding, or exceed maxlength", () => {
  for (const cancel of [
    p => p.input.emit("input"), p => p.input.form.emit("submit"),
    p => p.window.emit("pagehide"), p => p.timeout(),
  ]) {
    const p = page()
    p.click()
    const active = p.sessions[0]
    p.input.value = "typed"
    cancel(p)
    assert.ok(active.aborted)
    active.result("late dot ge")
    active.onend()
    assert.equal(p.input.value,"typed")
    assert.equal(p.updates(),0)
  }
  const p = page()
  p.click()
  p.sessions[0].result("a".repeat(261))
  p.sessions[0].onend()
  assert.equal(p.input.value,"")
  assert.match(p.status.textContent,/გრძელია/)
})
