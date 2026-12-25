// Bounded one-time reconciliation for the four visuals from the original pilot.
// No Graph, outbound calls, billing, secrets, post updates, or generated content.
import pg from "pg"
import sharp from "sharp"
import { strict as assert } from "node:assert"
const apply=process.argv[2]==="apply"
const db=new pg.Client({host:"/var/run/postgresql",database:"unda",user:"unda",connectionTimeoutMillis:5000})
try{
  await db.connect()
  await db.query(apply?"BEGIN ISOLATION LEVEL REPEATABLE READ":"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
  await db.query("SET LOCAL lock_timeout='3s'")
  const shots=await db.query(`SELECT g.id,g.workspace_id,g.brand_id,s.space,a.content
    FROM visual_generations g JOIN visual_assets a ON a.generation_id=g.id
      JOIN workspaces w ON w.id=g.workspace_id JOIN brands b ON b.workspace_id=w.id AND b.id=g.brand_id
      JOIN facebook_spaces s ON s.owner_id=w.owner_user_id AND s.brand_id=g.brand_id AND s.expires_at IS NULL
    WHERE lower(s.page->>'name')='unda' AND g.status='succeeded'
      AND g.created_at>='2026-12-25 08:26+04' AND g.created_at<'2026-12-25 08:30+04'
      AND NOT EXISTS (SELECT 1 FROM brand_profiles bp WHERE bp.brand_id=g.brand_id AND bp.archived)
    ORDER BY g.created_at LIMIT 5`)
  assert.equal(shots.rowCount,4)
  const space=shots.rows[0].space
  const media=await db.query(`SELECT p.id,p.created_at,p.status,m.image IS NOT NULL AS square, coalesce(m.photo,p.photo) AS jpeg
    FROM facebook_posts p JOIN facebook_spaces s ON s.space=p.space LEFT JOIN facebook_card_media m ON m.post=p.id
    WHERE p.space=$1 AND p.page->>'id'=s.page->>'id' AND p.page->>'businessId'=s.page->>'businessId'
      AND p.created_at>='2026-12-25 08:30+04' AND p.created_at<'2026-12-25 08:46+04'
      AND p.status IN ('draft','scheduled','published') AND (m.image IS NOT NULL OR p.photo IS NOT NULL)
    ORDER BY p.created_at LIMIT 18`,[space])
  const matched=new Set()
  let changed=0
  for(const v of shots.rows){
    assert(space.equals(v.space))
    const pipeline=sharp(v.content,{limitInputPixels:20_000_000,failOn:"warning"}).rotate()
    const square=await pipeline.clone().resize(1080,1080,{fit:"cover"}).flatten({background:"#ffffff"}).jpeg({quality:87}).toBuffer()
    const photo=await pipeline.clone().resize(2048,2048,{fit:"inside",withoutEnlargement:true}).flatten({background:"#ffffff"}).jpeg({quality:87}).toBuffer()
    const matches=media.rows.filter(p=>(p.square?square:photo).equals(p.jpeg))
    const accepted=matches.filter(p=>p.status!=="draft")
    assert.equal(accepted.length,1)
    matched.add(accepted[0].id)
    if(apply){
      const result=await db.query(`UPDATE visual_generations g SET metadata=g.metadata ||
          jsonb_build_object('firstAttachedAt',$4::timestamptz,'firstAttachedBrandId',g.brand_id)
        WHERE g.workspace_id=$1 AND g.brand_id=$2 AND g.id=$3 AND g.status='succeeded'
        AND NOT (g.metadata ? 'firstAttachedAt')`,[v.workspace_id,v.brand_id,v.id,matches[0].created_at])
      changed+=result.rowCount??0
    }
  }
  assert.equal(matched.size,2)
  assert.equal(media.rows.filter(p=>p.status!=="draft").length,4)
  await db.query(apply?"COMMIT":"ROLLBACK")
  console.log("TRACK",apply?"SAVED":"DRY_RUN","EXACT_MATCHES",shots.rowCount,"POSTS",matched.size,"UPDATED",changed)
}catch{
  await db.query("ROLLBACK").catch(()=>{})
  console.error("TRACK_STOP")
  process.exitCode=1
}finally{await db.end()}
