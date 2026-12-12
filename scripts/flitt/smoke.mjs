// No real card or workspace is accepted. The two inputs are Flitt's public test cards
// on its hosted page. Terminal output contains no payment tokens or merchant keys.
import {randomUUID} from "node:crypto"
import {Pool} from "pg"
import {merchantId,checkout,details,reverse,recur,origin} from "../../src/lib/billing/flitt.mjs"
const pool=new Pool({connectionString:process.env.DATABASE_URL})
const mid=merchantId()
const base=origin+'/payment/check/'
async function run(){
  if(process.argv[2]==='new'){
    const batch=randomUUID()
    for(const scenario of ['decline','approve']){
      const key=randomUUID(), id='unda-qa-'+key
      const target=await checkout(id,{name:'QA '+scenario,period:'check',amount:100},{save:scenario==='approve',returnUrl:base+key+'?done=1'})
      await pool.query(`INSERT INTO flitt_test_checks(id,merchant_id,pid,amount,scenario,url,batch_id)
        VALUES($1,$2,$3,100,$4,$5,$6)`,[id,mid,target.pid,scenario,target.url,batch])
      console.log(scenario.toUpperCase()+' '+base+key)
    }
    return
  }
  const batch=(await pool.query("SELECT batch_id FROM flitt_test_checks WHERE merchant_id=$1 AND created_at>now()-interval '2 hours' ORDER BY created_at DESC LIMIT 1",[mid])).rows[0]?.batch_id
  if(!batch)throw Error('missing batch')
  const rows=(await pool.query("SELECT * FROM flitt_test_checks WHERE batch_id=$1 AND merchant_id=$2",[batch,mid])).rows
  const check=async row=>{
    if(!row)throw Error('missing check')
    const info=await details({...row,save_card:row.scenario==='approve'})
    console.log('TEST',row.scenario,info.state,'callback',row.callback_seen?'yes':'no')
    await pool.query("UPDATE flitt_test_checks SET receipt=$2 WHERE id=$1",[row.id,info.state])
    return info
  }
  const source=rows.find(r=>r.scenario==='approve')
  const failed=await check(rows.find(r=>r.scenario==='decline'))
  const payment=await check(source)
  let child=rows.find(r=>r.scenario==='rebill')
  if(process.argv[2]==='recurring'&&!child&&payment.state==='approved'&&payment.token){
    child=(await pool.query(`INSERT INTO flitt_test_checks(id,merchant_id,amount,scenario,batch_id)
      VALUES($1,$2,100,'rebill',$3) RETURNING *`,['unda-qa-'+randomUUID(),mid,batch])).rows[0]
    await recur({...child,plan:'QA',period:'check',renewal_of:source.id},{...source,save_card:true,token_box:payment.token})
  }
  if(payment.state==='approved'&&!payment.token)console.log("TEST no card token in signed status")
  let again=null
  if(child){
    try{again=await check(child)}catch(error){
      // A merchant permission denial (1059) can leave no Flitt order for this ID.
      // Never retry the charge or infer success. Refund the independent approval.
      if(error?.message!=='gateway error 1018')throw error
      console.log('TEST renewal not found at gateway, no retry')
    }
  }
  if(process.argv[2]==='refund'){
    if(again?.state==='approved')console.log("TEST renewal refund",await reverse(child))
    if(payment.state==='approved')console.log("TEST initial refund",await reverse(source))
  }
  if(failed.state==='declined'&&payment.state==='reversed'&&source.callback_seen&&rows.find(r=>r.scenario==='decline')?.callback_seen){
    console.log('UNDA_FLITT_ONE_TIME_OK')
    if(again?.state==='reversed'&&child.callback_seen)console.log('UNDA_FLITT_TESTS_OK')
  }
}
try{await run()}catch(e){
  const reason=String(e?.message)
  console.error('TEST STOP',/^(gateway (error|HTTP) (unknown|\d+)|missing batch|missing check|order mismatch|status signature|refund mismatch|refund unconfirmed|recurring signature|checkout signature|test mode not confirmed|unexpected initial state|sandbox configuration|invalid checkout URL)$/.test(reason)?reason:'unconfirmed')
  process.exitCode=1
}finally{await pool.end()}
