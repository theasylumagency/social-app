import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { visualUuid } from "../../application/visuals/input"
import { reelTransaction } from "./reel-store"
import { studioProfile } from "./studio-access"

export const partSize = 512 * 1024
export class VideoError extends Error {
  constructor(readonly status:number,message:string){super(message)}
}
export function requireVideo(value:unknown, status=400, message="შეამოწმე ვიდეო და შევსებული ველები."):asserts value{
  if(!value)throw new VideoError(status,message)
}
export const noVideo = "ვიდეო ვერ მოიძებნა."
const conflict = "ატვირთვა შეწყდა ან ამ ფაილს უკვე ვამუშავებთ. განაახლე სია."
const busy = "ვიდეოს დამუშავება დროებით მიუწვდომელია. ცოტა ხანში სცადე."
const publicFields = 'id,title,seconds,audio,ai_generated AS "aiGenerated",analysis'
type Scope=[string,string]
export function videoText(text:unknown,max:number){
  requireVideo(typeof text==="string"&&text.length<=max&&!/[\p{Cc}\p{Cs}]/u.test(text.replace(/[\n\r\t]/g,"")))
  return text.trim()
}
async function lockBrand(db:PoolClient,[owner,brand]:Scope){
  const live=await db.query("SELECT id FROM workspaces WHERE owner_user_id=$1 AND id=(SELECT workspace_id FROM brands WHERE id=$2) FOR UPDATE",[owner,brand])
  requireVideo(live.rowCount===1&&await studioProfile(db,owner,brand),403,"შეამოწმე ბრენდი და გამოწერა.")
}
async function worker(db:PoolClient,owner:string){
  const health=await db.query("SELECT 1 FROM reel_worker WHERE owner_id=$1 AND last_seen>now()-interval '90 seconds'",[owner])
  requireVideo(health.rowCount===1,503,busy)
}

export class Originals {
  private readonly ids:Scope
  constructor(private readonly pool:Pool,owner:string,brand:string){this.ids=[owner,brand]}
  async list(){
    return (await this.pool.query(`SELECT ${publicFields} FROM brand_videos WHERE owner_id=$1 AND brand_id=$2 ORDER BY created_at DESC,id`,this.ids)).rows
  }
  async video(id:unknown){
    requireVideo(visualUuid(id))
    const row=(await this.pool.query<{content:Buffer}>("SELECT content FROM brand_videos WHERE owner_id=$1 AND brand_id=$2 AND id=$3",[...this.ids,id])).rows[0]
    requireVideo(row,404,noVideo)
    return row.content
  }
  async begin(input:Record<string,unknown>){
    const {size,aiGenerated,rights}=input
    const title=videoText(input.title,100)
    requireVideo(title&&rights===true&&typeof aiGenerated==="boolean"&&typeof size==="number"&&Number.isSafeInteger(size)&&size>0)
    requireVideo(size<=64*1024*1024,413,"ვიდეოს მაქსიმალური ზომაა 64 მბ.")
    return reelTransaction(this.pool,async db=>{
      await lockBrand(db,this.ids)
      await worker(db,this.ids[0])
      const stats=(await db.query(`SELECT
        (SELECT count(*) FROM brand_video_uploads WHERE owner_id=$1 AND state<>'failed')::int AS pending,
        (SELECT count(*) FROM brand_videos WHERE owner_id=$1 AND brand_id=$2)::int AS total,
        (SELECT coalesce(sum(octet_length(content)),0) FROM brand_videos WHERE owner_id=$1) AS used`,this.ids)).rows[0]
      requireVideo(stats.pending<3,429,"რამდენიმე ფაილი უკვე იტვირთება. დასრულების შემდეგ სცადე.")
      requireVideo(stats.total+stats.pending<100&&Number(stats.used)+(stats.pending+1)*41943040<=2147483648,409,
        "ვიდეოების საცავი შეივსო. წაშალე გამოუყენებელი ვიდეო და ხელახლა სცადე.")
      const id=randomUUID()
      await db.query(`INSERT INTO brand_video_uploads(owner_id,brand_id,id,title,size_bytes,ai_generated)
        VALUES($1,$2,$3,$4,$5,$6)`,[...this.ids,id,title,size,aiGenerated])
      return {id}
    })
  }
  async append(id:unknown,index:unknown,bytes:Buffer){
    requireVideo(visualUuid(id)&&typeof index==="number"&&Number.isInteger(index)&&index>=0&&index<128&&bytes.length>0&&bytes.length<=partSize)
    // The counter and the bytes advance together or not at all. A duplicate
    // chunk, gap, wrong scope, truncated part or late write changes nothing.
    const result=await this.pool.query(`WITH moved AS (
      UPDATE brand_video_uploads SET received=received+$5,updated_at=clock_timestamp()
      WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='uploading' AND received=$4::int*524288
        AND $5=least(524288,size_bytes-received) AND updated_at>now()-interval '20 minutes' RETURNING id)
      INSERT INTO brand_video_chunks(upload_id,part,content) SELECT id,$4::int,$6 FROM moved`,[...this.ids,id,index,bytes.length,bytes])
    requireVideo(result.rowCount===1,409,conflict)
  }
  async enqueue(id:unknown,task:"finish"|"analyze",input:Record<string,unknown>){
    requireVideo(visualUuid(id))
    return reelTransaction(this.pool,async db=>{
      await lockBrand(db,this.ids)
      await worker(db,this.ids[0])
      if(task==="finish"){
        const ready=await db.query(`UPDATE brand_video_uploads SET state='queued',updated_at=now()
          WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='uploading' AND received=size_bytes
            AND updated_at>now()-interval '20 minutes'`,[...this.ids,id])
        requireVideo(ready.rowCount===1,409,conflict)
      }else{
        requireVideo(input.consent===true)
        const context=videoText(input.context??"",1000)
        const count=await db.query(`SELECT 1 FROM brand_videos WHERE owner_id=$1 AND analysis_state IN ('queued','running') UNION ALL SELECT 1 FROM model_usage WHERE owner_id=$1 AND id LIKE 'original-review-%'
          AND occurred_at>now()-interval '1 hour' LIMIT 30`,[this.ids[0]])
        requireVideo((count.rowCount??0)<30,429,"ვიდეოს შეფასება მოგვიანებით სცადე.")
        const result=await db.query(`UPDATE brand_videos SET analysis_state='queued',review_context=$4,
          review_consent_at=now(),analysis_updated_at=now()
          WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND (analysis_state IS NULL OR
            (analysis_state='failed' AND analysis_updated_at<now()-interval '1 minute'))`,[...this.ids,id,context])
        requireVideo(result.rowCount===1,409,"შეფასება უკვე მოითხოვე. განაახლე სია ან სცადე ერთი წუთის შემდეგ.")
      }
    })
  }
  async status(id:unknown,task:unknown){
    requireVideo(visualUuid(id)&&(task==="finish"||task==="analyze"))
    const row=(await this.pool.query(`SELECT ${publicFields},analysis_state FROM brand_videos
      WHERE owner_id=$1 AND brand_id=$2 AND id=$3`,[...this.ids,id])).rows[0]
    if(row){
      const {analysis_state,...video}=row
      if(task==="finish"||analysis_state==="ready")return {video}
      requireVideo(analysis_state&&analysis_state!=="failed",422,"შეფასება ვერ მივიღეთ. ვიდეო შენახულია. აღწერა შეგიძლია თავად დაწერო.")
      return null
    }
    const upload=(await this.pool.query("SELECT state FROM brand_video_uploads WHERE owner_id=$1 AND brand_id=$2 AND id=$3",[...this.ids,id])).rows[0]
    // The worker commits the final insert and removes the upload atomically.
    // A concurrent commit between reads is visible on the next poll.
    if(!upload&&task==="finish"&&(await this.pool.query("SELECT 1 FROM brand_videos WHERE owner_id=$1 AND brand_id=$2 AND id=$3",[...this.ids,id])).rowCount)return null
    requireVideo(upload&&task==="finish",404,noVideo)
    requireVideo(upload.state!=="failed",422,"ვიდეო ვერ დამუშავდა. აირჩიე 3–60 წამის ვერტიკალური MP4 ან MOV ფაილი.")
    return null
  }
  async remove(id:unknown){
    requireVideo(visualUuid(id))
    return reelTransaction(this.pool,async db=>{
      await lockBrand(db,this.ids)
      const args=[...this.ids,id]
      const lock=await db.query("SELECT analysis_state FROM brand_videos WHERE owner_id=$1 AND brand_id=$2 AND id=$3 FOR UPDATE",args)
      requireVideo(lock.rowCount===1,404,noVideo)
      const linked=await db.query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM direct_channel_jobs WHERE owner_id=$1 AND brand_id=$2 AND source_video=$3::uuid)
        OR EXISTS (SELECT 1 FROM (SELECT DISTINCT ON (week_start) body FROM cabinet_week_versions
          WHERE owner_id=$1 AND brand_id=$2 ORDER BY week_start,id DESC) latest
          WHERE body->'items' @> jsonb_build_array(jsonb_build_object('videoId',($3::uuid)::text)))`,args)
      requireVideo(!linked.rowCount&&!["running","queued"].includes(lock.rows[0].analysis_state),409,"ვიდეო პოსტს ან გეგმას უკავშირდება, ან მისი შეფასება მიმდინარეობს.")
      await db.query("DELETE FROM brand_videos WHERE owner_id=$1 AND brand_id=$2 AND id=$3",args)
    })
  }
}
