import {testModeProbe} from '../../src/lib/billing/flitt.mjs'
try{
  await testModeProbe()
  console.log('UNDA_TEST_MODE_VERIFIED')
}catch(e){
  const why=String(e?.message)
  console.error('NOT ENABLED',/^(gateway (error|HTTP) (unknown|\d+)|order mismatch|status signature|checkout signature|test mode not confirmed|unexpected initial state|sandbox configuration|invalid checkout URL)$/.test(why)?why:'unconfirmed')
  process.exitCode=1
}
