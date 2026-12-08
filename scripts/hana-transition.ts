import {createHash} from 'node:crypto'
import type {ExchangeRateDataset,HanaComparisonQuote} from '../src/types/exchangeRate'
import {fetchHanaKrwComparisons,fetchHanaRates} from './hana-rates'
import {hanaComparison,HANA_KRW_CURRENCIES,HANA_KRW_EFFECTIVE_FROM,HANA_KRW_HISTORY_FROM} from '../src/lib/hana-comparison'
import {readSavedCountryOfficialPrice} from './currency-report/country-price-connection.js'
export {HANA_EFFECTIVE_FROM} from '../src/lib/hana-comparison'

// Only publicly released report dates are needed. Pagination must finish before collection.
export async function publishedHanaComparisonDates(url:string,key:string,fetchImpl=fetch) {
 const dates=new Set<string>()
 for(let offset=0;;){
  const target=new URL('/rest/v1/currency_reports',url)
  target.search=new URLSearchParams({select:'date:report->>observedDate',currency:'in.(BRL,MXN,CLP,COP,PEN,ARS)',withdrawn_at:'is.null',order:'currency,base_date',offset:String(offset),limit:'1000'}).toString()
  const r=await fetchImpl(target,{headers:{apikey:key,Authorization:`Bearer ${key}`,Prefer:'count=exact'},signal:AbortSignal.timeout(20000)})
  if(!r.ok)throw Error('hana_comparison_history_unavailable')
  const rows=await r.json() as {date:string}[]
  if(!Array.isArray(rows)||rows.some(row=>!/^\d{4}-\d{2}-\d{2}$/.test(row.date)))throw Error('hana_comparison_history_invalid')
  for(const row of rows)dates.add(row.date)
  offset+=rows.length
  const total=r.headers.get('content-range')?.match(/\/(\d+)$/)?.[1]
  if(!rows.length||total!==undefined&&offset>=Number(total))break
 }
 return [...dates].sort()
}

export async function prepareHanaTransition(previous:ExchangeRateDataset,dates:string[],effectiveFrom:string,
 collect=fetchHanaRates,now=()=>new Date().toISOString()) {
 if(previous.hanaTransition&&previous.hanaTransition.effectiveFrom!==effectiveFrom)throw Error('hana_cutover_date_changed')
 const quotes:HanaComparisonQuote[]=structuredClone(previous.hanaTransition?.quotes??[])
 for(const requestedDate of [...new Set(dates)].sort()){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)||new Date(requestedDate).toISOString().slice(0,10)!==requestedDate)throw Error('hana_comparison_date_invalid')
  const probe={hanaTransition:{version:'hana-transition/1' as const,effectiveFrom,quotes},fetchedAt:now()}
  if(['BRL','MXN','CLP','COP','PEN','ARS'].every(currency=>hanaComparison(probe,currency as HanaComparisonQuote['currency'],requestedDate)))continue
  const fresh=await collect(requestedDate)
  for(const q of fresh){
   if(quotes.some(prior=>prior.requestedDate===requestedDate&&prior.currency===q.currency))throw Error('hana_comparison_cache_invalid')
   quotes.push({...q,requestedDate})
  }
  const complete={hanaTransition:{version:'hana-transition/1' as const,effectiveFrom,quotes},fetchedAt:now()}
  if(!['BRL','MXN','CLP','COP','PEN','ARS'].every(currency=>hanaComparison(complete,currency as HanaComparisonQuote['currency'],requestedDate)))throw Error('hana_comparison_incomplete')
 }
 const transition={version:'hana-transition/1' as const,effectiveFrom,quotes}
 for(const q of quotes)if(!hanaComparison({hanaTransition:transition,fetchedAt:now()},q.currency,q.requestedDate))throw Error('hana_comparison_quote_invalid')
 return transition
}

export async function fetchCopTrm(from:string,through:string,fetchImpl=fetch,now=()=>new Date().toISOString()) {
 const url=new URL('https://www.datos.gov.co/resource/32sa-8pi3.json')
 url.search=new URLSearchParams({
  $select:'valor,unidad,vigenciadesde,vigenciahasta',
  $where:`vigenciahasta >= '${from}T00:00:00' and vigenciadesde <= '${through}T00:00:00'`,
  $order:'vigenciadesde',$limit:'1001',
 }).toString()
 const response=await fetchImpl(url,{signal:AbortSignal.timeout(15000),redirect:'error'})
 if(!response.ok)throw Error('cop_trm_http_'+response.status)
 const raw=Buffer.from(await response.arrayBuffer()),capturedAt=now()
 const rawSha256=createHash('sha256').update(raw).digest('hex')
 const result=readSavedCountryOfficialPrice('COP',{url:url.href,httpStatus:200,capturedAt,
  sha256:rawSha256,rawBase64:raw.toString('base64')},capturedAt)
 return {capturedAt,rawSha256,observations:result.observations.map(({validFrom,validThrough,value})=>({validFrom,validThrough,value}))}
}

export async function prepareHanaKrwTransition(previous:ExchangeRateDataset,
 transition:NonNullable<ExchangeRateDataset['hanaTransition']>,dates:string[],today:string,
 collect=fetchHanaKrwComparisons,loadTrm=fetchCopTrm,now=()=>new Date().toISOString()) {
 const effectiveFrom=HANA_KRW_HISTORY_FROM
 const previousStart=previous.hanaTransition?.krw?.effectiveFrom
 if(previousStart&&previousStart!==HANA_KRW_EFFECTIVE_FROM&&previousStart!==effectiveFrom)throw Error('hana_krw_cutover_date_changed')
 const quotes=structuredClone(previous.hanaTransition?.krw?.quotes??[])
 const krw:NonNullable<typeof transition.krw>={effectiveFrom,quotes}
 const probe=()=>({hanaTransition:{...transition,krw},fetchedAt:now()})
 const requested=[...new Set(dates)].filter(date=>date<=today).sort()
 if(requested.some(date=>!/^\d{4}-\d{2}-\d{2}$/.test(date)))throw Error('hana_krw_comparison_date_invalid')
 for(const date of requested.filter(date=>date<HANA_KRW_EFFECTIVE_FROM)){
  if(HANA_KRW_CURRENCIES.every(currency=>hanaComparison(probe(),currency,date,'krw_cross')))continue
  try{
   for(const q of await collect(date)){
    if(!quotes.some(old=>old.currency===q.currency&&old.requestedDate===date))quotes.push({...q,requestedDate:date})
   }
  }catch{
   console.warn('Hana same-basis comparison unavailable for '+date)
  }
 }
 for(const q of quotes)if(!hanaComparison(probe(),q.currency,q.requestedDate,'krw_cross'))throw Error('hana_krw_comparison_quote_invalid')
 try{krw.copTrm=await loadTrm(requested[0]??today,today)}
 catch{console.warn('COP certified TRM unavailable for movement corroboration')}
 console.log(JSON.stringify({hanaKrwEffectiveFrom:effectiveFrom,bridgeQuotes:quotes.length,trmPeriods:krw.copTrm?.observations.length??0}))
 return {...transition,krw}
}
