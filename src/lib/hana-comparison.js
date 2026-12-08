// Comparable quotes are separate from the immutable values in older reports.
export const HANA_EFFECTIVE_FROM='2026-11-19'
export const HANA_KRW_EFFECTIVE_FROM='2026-12-08'
export const HANA_KRW_HISTORY_FROM=HANA_EFFECTIVE_FROM
export const HANA_KRW_HISTORY_THROUGH='2026-12-07'
export const HANA_KRW_CURRENCIES=Object.freeze(['BRL','MXN','CLP','COP'])
const number=raw=>typeof raw==='string'&&/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw)?Number(raw.replaceAll(',','')):NaN
export function validHanaQuote(currency,date,value,s) {
 const b=s?.bankQuote,initial=HANA_KRW_CURRENCIES.includes(currency),raw=number(b?.rawValue)
 if(![...HANA_KRW_CURRENCIES,'PEN','ARS'].includes(currency)||s?.provider!=='hana_bank'||s.providerDate!==date
  ||s.providerTimeZone!=='Asia/Seoul'||!Number.isFinite(raw)||raw<=0
  ||s.endpoint!==`https://www.kebhana.com/cms/rate/wpfxd651_${initial?'01':'10'}i_01.do`)return false
 if(initial&&b.kind==='krw_cross'){
  const usd=number(b.usdKrw)
  return Number.isFinite(usd)&&usd>0&&value===usd/raw&&b.unit==='KRW_per_local'&&b.bulletin===1
 }
 return value===(initial?1/raw:raw)&&b.kind===(initial?'initial':'cross')
  &&b.unit===(initial?'USD_per_local':'local_per_USD')&&b.bulletin===(initial?1:null)
}
export function hanaComparison(data,currency,date,kind) {
 const transition=data?.hanaTransition
 if(transition?.version!=='hana-transition/1'||!Array.isArray(transition.quotes))return null
 const krw=kind==='krw_cross'
 const matches=(krw?transition.krw?.quotes??[]:transition.quotes).filter(q=>q.currency===currency&&q.requestedDate===date)
 if(matches.length!==1)return null
 const q=matches[0],s=q.source
 if(!/^\d{4}-\d{2}-\d{2}$/.test(q.date)||q.date>date||!validHanaQuote(currency,q.date,q.value,s)
  ||(s.bankQuote.kind==='krw_cross')!==krw||s.origin!=='response'
  ||s.digestMeaning!=='parsed_json'||!/^[a-f0-9]{64}$/.test(s.responseSha256??'')
  ||!Number.isFinite(Date.parse(s.capturedAt))||!Number.isFinite(Date.parse(data.fetchedAt))
  ||Date.parse(s.capturedAt)>Date.parse(data.fetchedAt))return null
 return q
}
