/** Use only local, trusted paths and a plan pinned at source approval.
 * node --import tsx scripts/original-card.mts render|verify plan.json master.jpg plate.png card.png
 */
import { readFile, writeFile } from "node:fs/promises"
import { assembleOriginalCard, verifyOriginalCard, type OriginalPlan } from "../src/infrastructure/visuals/original-card"
const [action, json, master, background, output] = process.argv.slice(2)
if (!json || !master || !background || !output || !/\.png$/i.test(output) ||
    (action !== "render" && action !== "verify")) throw Error("render|verify plan.json master.jpg plate.png card.png")
const plan: OriginalPlan = JSON.parse(await readFile(json,"utf8"))
const source = await readFile(master)
const plate = await readFile(background)
if (action === "render") {
  const { png } = await assembleOriginalCard(source,plate,plan)
  await writeFile(output,png,{flag:"wx"})
}
console.log(JSON.stringify(await verifyOriginalCard(source,plate,plan,await readFile(output)), null, 2))
