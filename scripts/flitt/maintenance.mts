import {Pool} from "pg"
import {merchantId} from "../../src/lib/billing/flitt.mjs"
import {renewPilots,sandboxStore} from "../../src/lib/billing/orders"
import {processCreditPayments} from "../../src/lib/billing/credit-payments"
if(!process.env.DATABASE_URL)throw Error("Missing database")
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:3})
const store=sandboxStore(pool)
let failed=0
try{
  failed+=await renewPilots(pool)
  const mid=merchantId()
  const jobs=await pool.query(`SELECT DISTINCT workspace_id FROM sandbox_checkouts
    WHERE merchant_id=$1 AND demo_refund_at IS NULL AND (
      (refund_requested_at IS NOT NULL AND (refund_sent_at IS NULL OR refund_sent_at<now()-interval '5 minutes')) OR
      (demo_renew AND demo_expired_at IS NULL AND cycle_end<=now() AND token_box IS NOT NULL)
    ) ORDER BY workspace_id LIMIT 30`,[mid])
  for(const job of jobs.rows){
    try{
      await store.reconcileRefund(job.workspace_id)
      await store.renewDue(job.workspace_id)
    }catch{failed++}
  }
  const pending=await pool.query(`UPDATE sandbox_checkouts SET last_reconcile_at=now() WHERE id IN (
    SELECT id FROM sandbox_checkouts WHERE merchant_id=$1 AND state IN ('processing','created')
    AND (last_reconcile_at IS NULL OR last_reconcile_at<now()-CASE WHEN created_at>now()-interval '1 day'
    THEN interval '1 minute' ELSE interval '1 hour' END) ORDER BY last_reconcile_at NULLS FIRST,created_at LIMIT 20)
    RETURNING id`,[mid])
  for(const row of pending.rows){
    try{await store.notify(row.id)}catch{failed++}
  }
  await pool.query("UPDATE flitt_test_checks SET url=NULL WHERE url IS NOT NULL AND created_at < now()-interval '30 minutes'")
  await pool.query("UPDATE sandbox_checkouts SET token_box=NULL WHERE token_box IS NOT NULL AND (demo_refund_at IS NOT NULL OR demo_expired_at IS NOT NULL OR (NOT demo_renew AND cycle_end<=now() AND state='approved'))")
  failed += await processCreditPayments(pool)
  const reviews=await pool.query('SELECT count(*) AS n FROM flitt_test_events WHERE needs_review')
  if(failed||Number(reviews.rows[0].n))console.warn('UNDA test payments pending review',Number(reviews.rows[0].n),'errors',failed)
}finally{await pool.end()}
