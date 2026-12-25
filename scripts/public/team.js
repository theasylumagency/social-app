// Picking a role keeps its marks on the sheet and fades the rest. Picking it
// again brings the whole sheet back. Without JavaScript the sheet is complete.
(() => {
  const team = document.getElementById("team")
  if (!team) return
  const bar = team.querySelector(".team-bar")
  const strip = team.querySelector(".team-roles")
  const about = team.querySelector(".team-about")
  const roles = [...team.querySelectorAll("[data-role]")]
  const traces = [...team.querySelectorAll("[data-trace]")]

  function show(button) {
    const name = button.getAttribute("aria-pressed") === "true" ? "" : button.dataset.role
    for (const role of roles) role.setAttribute("aria-pressed", String(role.dataset.role === name))
    for (const trace of traces) trace.classList.toggle("dim", name !== "" && trace.dataset.trace !== name)
    about.textContent = name ? button.querySelector("span").textContent : ""
    // On narrow screens the roles stay above the sheet while it moves to the mark.
    if (!name || getComputedStyle(bar).position !== "sticky") return
    strip.scrollTo({left: button.offsetLeft - (strip.clientWidth - button.offsetWidth) / 2})
    const mark = traces.find(trace => trace.dataset.trace === name)
    window.scrollTo({top: mark.getBoundingClientRect().top + window.scrollY - bar.offsetHeight - 32})
  }
  for (const role of roles) role.addEventListener("click", () => show(role))
})()
