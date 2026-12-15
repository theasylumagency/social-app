import {createHash} from "node:crypto"
import type {PoolClient} from "pg"
import {respond,selectChoice,type Choice,type Followup,type Context,type Answer} from "../../lib/brand/decision-replies"
import type {ConversationEntry,Discuss,Discussion} from "../../lib/brand/discussion"
import type {Outline} from "../../lib/brand/week"
import {networks,shortDate} from "../../lib/brand/strategy"

const digest=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex")
export class DiscussionConflict extends Error {}
type Scope=[owner:string,brand:string,period:string]
export function targets(plan:Outline|null){
  const seen=new Map<string,number>()
  return (plan?.items??[]).map(p=>{
    const base=digest([p.channel,p.title])
    const index=seen.get(base)??0;seen.set(base,index+1)
    return p.thread??"post-"+digest([base,index]).slice(0,24)
  })
}
export async function discussion(db:PoolClient,scope:Scope,plan:Outline|null=null):Promise<Discussion>{
  const rows=(await db.query<Omit<ConversationEntry,"options">&{choices:Choice[]}>(`
    SELECT request_id AS id,version,target,subject,message AS text,reply,created_at AS date,outcome,choices
    FROM cabinet_discussions WHERE owner_id=$1 AND brand_id=$2 AND period=$3 ORDER BY seq DESC LIMIT 80`,scope)).rows
  return {targets:targets(plan),entries:rows.map(({choices,...row})=>({...row,options:choices.map(c=>c.label)}))}
}

// Called with the owner and brand locked in the same transaction as the change.
// Neither a client nor an outside model can supply an executable change.
export async function converse(db:PoolClient,scope:Scope,version:string,cmd:Discuss,ctx:Context){
  const [owner,brand,period]=scope
  const requestHash=digest([period,cmd])
  const duplicate=(await db.query("SELECT request_hash FROM cabinet_discussions WHERE owner_id=$1 AND brand_id=$2 AND request_id=$3",[owner,brand,cmd.key])).rows[0]
  if(duplicate){
    if(duplicate.request_hash!==requestHash)throw new DiscussionConflict()
    return null
  }
  if(version!==cmd.version)throw new DiscussionConflict()
  if(cmd.target!=="main"){
    if(ctx.kind!=="week")throw new DiscussionConflict()
    const index=targets(ctx.plan).indexOf(cmd.target)
    if(index<0)throw new DiscussionConflict()
    ctx={...ctx,item:index}
  }
  const post=ctx.kind==="week"&&ctx.item!==null?ctx.plan.items[ctx.item]:null
  const subject=ctx.kind==="strategy"?ctx.plan.objective:post?post.title+" · "+networks[post.channel]+" · "+shortDate(post.date):ctx.plan.focus
  const {input}=cmd
  let result:Answer,text:string,reason:string,parent:string|null=null
  if(input.kind==="message"){
    text=reason=input.text
    const previous=(await db.query<{followup:Followup|null;outcome:string;choices:Choice[];version:string}>(`
      SELECT followup,outcome,choices,version FROM cabinet_discussions
      WHERE owner_id=$1 AND brand_id=$2 AND period=$3 AND target=$4 ORDER BY seq DESC LIMIT 1`,[...scope,cmd.target])).rows[0]
    result=respond(ctx,input.text,previous?.version===version?previous:undefined)
  }else if(input.kind==="acceptWeek"){
    if(ctx.kind!=="week"||!ctx.canAccept||cmd.target!=="main")throw new DiscussionConflict()
    text=reason="კვირის გეგმა დამტკიცებულია"
    result=selectChoice(ctx,{label:"ვეთანხმები",do:{kind:"acceptWeek"}})
  }else{
    const last=(await db.query<{id:string;version:string;choices:Choice[];message:string}>(`
      SELECT request_id AS id,version,choices,message FROM cabinet_discussions
      WHERE owner_id=$1 AND brand_id=$2 AND period=$3 AND target=$4 ORDER BY seq DESC LIMIT 1`,[...scope,cmd.target])).rows[0]
    const choice=last?.choices[input.index]
    if(!last||last.id!==input.parent||last.version!==version||!choice)throw new DiscussionConflict()
    parent=last.id
    text=choice.label
    reason=choice.do.kind==="strategy"?last.message:(last.message+" · "+text).slice(0,1200)
    result=selectChoice(ctx,choice)
  }
  const before=ctx.kind==="week"?{focus:ctx.plan.focus,items:ctx.plan.items,stage:ctx.plan.stage}:
    {objective:ctx.plan.objective,priority:ctx.plan.priority,format:ctx.plan.format,brief:ctx.plan.brief}
  await db.query(`INSERT INTO cabinet_discussions
      (owner_id,brand_id,period,target,request_id,request_hash,version,subject,message,reply,choices,before_state,outcome,parent_id,followup)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [...scope,cmd.target,cmd.key,requestHash,version,subject,text,result.reply,JSON.stringify(result.choices),before,result.outcome,parent,result.followup??null])
  return result.change?{change:result.change,reason}:null
}

export function reviseOutline(plan:Outline,update:NonNullable<Awaited<ReturnType<typeof converse>>>):Outline{
  const {change}=update
  if(change.kind==="acceptWeek")return plan
  if(change.kind==="strategy")throw new DiscussionConflict()
  if(change.kind==="focusWeek")return {...plan,focus:change.text,comparison:""}
  // Keep the conversation attached through renames and through reordering
  // two placements with identical titles on the same channel.
  const threads=targets(plan)
  const linked=plan.items.map((p,i)=>({...p,thread:threads[i]!}))
  if(change.kind==="title")return {...plan,items:linked.map((p,i)=>i===change.index?{...p,title:change.text,why:"თემა შეიცვალა. გადაამოწმე, რამდენად ემსახურება ის კვირის ამოცანას."}:p),comparison:"",preparation:""}
  const indexes=new Set(change.indexes)
  const items=linked.flatMap((p,index)=>{
    if(!indexes.has(index))return [p]
    if(change.kind==="omit")return []
    if(change.kind==="move")return [{...p,date:change.date}]
    return [{...p,format:change.format}]
  }).sort((a,b)=>a.date.localeCompare(b.date))
  if(change.kind==="omit")return {...plan,items,basis:items.length?
    "ერთი პუბლიკაცია ამოვიღეთ. დარჩენილი პუბლიკაციების დანიშნულება კალენდარშია აღწერილი.":"ამ კვირის გეგმიდან ყველა პუბლიკაცია ამოვიღეთ.",comparison:"",preparation:""}
  return {...plan,items}
}
