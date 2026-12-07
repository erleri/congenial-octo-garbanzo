// The dashboard and report preparation deliberately share these selections.
// These are stored dataset dates, not a claim about local trading sessions.
import {HANA_KRW_CURRENCIES,hanaComparison} from './hana-comparison.js'

export function getDashboardDaily(rows, currency, date) {
  return rows.find(row => row.currency === currency && row.date === date && row.rateType === 'LOCAL_PER_USD')
}

export function getDashboardPreviousDaily(rows, currency, date) {
  return rows.filter(row => row.currency === currency && row.rateType === 'LOCAL_PER_USD'
    && row.date < date && typeof row.value === 'number')
    .sort((a, b) => b.date.localeCompare(a.date))[0]
}

export function getPreviousObservedBasisDate(previous, rows) {
  if(previous.imputationMethod!=='FFILL')return previous.date
  return (rows??[]).filter(r=>r.currency===previous.currency&&r.rateType==='LOCAL_PER_USD'
    &&r.date<=previous.date&&r.value===previous.value&&r.source==='API'&&r.imputationMethod==='NONE')
    .sort((a,b)=>b.date.localeCompare(a.date))[0]?.date??previous.date
}

export function getDashboardDailyChange(current, previous, dataset) {
  if(current&&previous&&dataset?.hanaTransition&&current.date>=dataset.hanaTransition.effectiveFrom){
    const krw=dataset.hanaTransition.krw
    if(krw&&current.date>=krw.effectiveFrom&&HANA_KRW_CURRENCIES.includes(current.currency)){
      if(current.imputationMethod==='FFILL'&&current.value===previous.value)return 0
      const basisDate=getPreviousObservedBasisDate(previous,dataset.dailyRates)
      if(basisDate<krw.effectiveFrom){
        const q=hanaComparison(dataset,current.currency,basisDate,'krw_cross')
        return q&&Number.isFinite(current.value)?current.value/q.value-1:null
      }
    }else{
      const q=hanaComparison(dataset,current.currency,previous.date)
      if(q)return current.value/q.value-1
      if(previous.date<dataset.hanaTransition.effectiveFrom)return null
    }
  }
  return current?.value !== undefined && current.value !== null
    && previous?.value !== undefined && previous.value !== null && previous.value !== 0
    ? (current.value - previous.value) / previous.value : null
}
