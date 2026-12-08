import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import {
  ALPHA_VANTAGE_HISTORY_CURRENCIES,
  fetchAlphaVantageFXDaily,
} from '../src/lib/api.ts'
import { fetchRemoteExchangeData } from '../src/lib/merger.ts'
import { FULL_DATASET_PATH, STATIC_FALLBACK_PATH, writeDatasetFiles } from './dataset-files.ts'
import type { FxPriceSource, DashboardReferenceRecovery } from '../src/types/exchangeRate'
import {dashboardReferenceDate,retainDashboardReferences} from './dashboard-reference-archive'
import {verifyReferenceRecovery} from './dashboard-reference-recovery'
import {publishedHanaComparisonDates,prepareHanaTransition,prepareHanaKrwTransition,HANA_EFFECTIVE_FROM} from './hana-transition'
import {fetchHanaRates, type HanaQuote} from './hana-rates'
import {HANA_KRW_CURRENCIES,HANA_KRW_EFFECTIVE_FROM,HANA_KRW_HISTORY_FROM,HANA_KRW_HISTORY_THROUGH} from '../src/lib/hana-comparison'

type RepoSupplementalCache = {
  fetchedAt: string
  rates: Record<string, Record<string, number>>
  priceSources?: Record<string, FxPriceSource>
}

type RepoBackfillCache = {
  generatedAt: string
  sourceWorkbook: string
  currencies: string[]
  ratesByDate: Record<string, Record<string, number>>
}

async function loadRepoSupplementalCache(cachePath: string): Promise<RepoSupplementalCache | null> {
  try {
    const raw = await readFile(cachePath, 'utf8')
    return JSON.parse(raw) as RepoSupplementalCache
  } catch {
    return null
  }
}

async function loadRepoBackfillCache(cachePath: string): Promise<RepoBackfillCache | null> {
  try {
    const raw = await readFile(cachePath, 'utf8')
    return JSON.parse(raw) as RepoBackfillCache
  } catch {
    return null
  }
}

async function main() {
  // A missing/corrupt prior full dataset must not silently reset adopted values.
  const previousDataset=JSON.parse(await readFile(FULL_DATASET_PATH,'utf8'))
  let recoveries:DashboardReferenceRecovery[]=[]
  try{
    const saved=JSON.parse(await readFile(resolve(process.cwd(),'data','reference-recoveries.json'),'utf8'))
    if(saved.version!=='dashboard-reference-recovery-set/1'||!Array.isArray(saved.recoveries))throw Error('invalid_reference_recovery_set')
    recoveries=saved.recoveries
    for(const receipt of recoveries)verifyReferenceRecovery(receipt)
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}
  const rawSheetsOutputPath = resolve(process.cwd(), 'public', 'raw-sheets.json')
  const supplementalOutputPath = resolve(process.cwd(), 'public', 'alpha-vantage-history.json')
  const supplementalCachePath = resolve(process.cwd(), 'data', 'alpha-vantage-history.json')
  const backfillCachePath = resolve(process.cwd(), 'data', 'fx-backfill-history.json')
  const rawSheetsRepoPath = resolve(process.cwd(), 'data', 'raw-sheets.json')
  const repoSupplementalCache = await loadRepoSupplementalCache(supplementalCachePath)
  const repoBackfillCache = await loadRepoBackfillCache(backfillCachePath)
  const supplementalRates = {
    ...(repoSupplementalCache?.rates ?? {}),
  }
  const supplementalPriceSources={...repoSupplementalCache?.priceSources}

  const missingCurrencies = ALPHA_VANTAGE_HISTORY_CURRENCIES.filter(
    (currency) => !supplementalRates[currency],
  )

  for (const currency of missingCurrencies) {
    const rates = await fetchAlphaVantageFXDaily(currency,source=>{supplementalPriceSources[currency]=source})
    if (rates) {
      supplementalRates[currency] = rates
    }
  }

  const effectiveFrom = process.env.FX_HANA_EFFECTIVE_FROM || previousDataset.hanaTransition?.effectiveFrom
  let hanaReference: {effectiveFrom: string; quotes: HanaQuote[];transition:Awaited<ReturnType<typeof prepareHanaTransition>>} | undefined
  const today = dashboardReferenceDate(new Date())
  if(effectiveFrom&&effectiveFrom!==HANA_EFFECTIVE_FROM)throw Error('hana_rollout_date_mismatch')
  if (effectiveFrom && effectiveFrom<=today) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) || effectiveFrom > today) throw Error('hana_effective_date_invalid')
    const legacySelection = previousDataset.dailyRates.some((row: {date:string;currency:string;rateType:string;source:string;imputationMethod:string}) => {
      if (row.date < effectiveFrom || row.rateType !== 'LOCAL_PER_USD' || row.source !== 'API' || row.imputationMethod !== 'NONE'
        || !['BRL','MXN','CLP','COP','PEN','ARS'].includes(row.currency)) return false
      const quote = previousDataset.priceProvenance?.quotesByDate[row.date]?.[row.currency]
      return previousDataset.priceProvenance?.sources[quote?.sourceId]?.provider !== 'hana_bank'
    })
    if (legacySelection) throw Error('hana_cutover_conflicts_with_adopted_history')
    const quotes: HanaQuote[] = []
    for (const row of previousDataset.dailyRates) {
      if (row.rateType !== 'LOCAL_PER_USD' || row.source !== 'API' || row.imputationMethod !== 'NONE') continue
      const quote = previousDataset.priceProvenance?.quotesByDate[row.date]?.[row.currency]
      const source = quote && previousDataset.priceProvenance?.sources[quote.sourceId]
      if(row.date>=HANA_KRW_EFFECTIVE_FROM&&HANA_KRW_CURRENCIES.includes(row.currency)&&source?.bankQuote?.kind!=='krw_cross'){
        throw Error('hana_krw_cutover_conflicts_with_adopted_history')
      }
      if (source?.provider === 'hana_bank' && quote.value === row.value) quotes.push({currency:row.currency,date:row.date,value:row.value,source})
    }
    for(let day=effectiveFrom;day<=today;day=new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10)){
      if(day!==today&&['BRL','MXN','CLP','COP','PEN','ARS'].every(currency=>quotes.some(q=>q.currency===currency&&q.date===day)))continue
      const fresh=await fetchHanaRates(day,fetch,day>=HANA_KRW_EFFECTIVE_FROM?'krw_cross':'initial')
      for(const quote of fresh){
        if(quote.source.bankQuote?.kind==='krw_cross'&&quote.date<HANA_KRW_EFFECTIVE_FROM)continue
        if(!quotes.some(q=>q.currency===quote.currency&&q.date===quote.date))quotes.push(quote)
      }
    }
    const publishedDates=await publishedHanaComparisonDates(process.env.VITE_SUPABASE_URL!,process.env.SUPABASE_SERVICE_ROLE_KEY!)
    const previousDates=previousDataset.dailyRates.filter((r:{date:string;rateType:string})=>r.rateType==='LOCAL_PER_USD'&&r.date<effectiveFrom).map((r:{date:string})=>r.date).sort()
    const dayBefore=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10)
    const oldTransition=await prepareHanaTransition(previousDataset,[...publishedDates.filter(date=>date<effectiveFrom),
      ...previousDates.slice(-1),...(previousDataset.hanaTransition?[]:[dayBefore])],effectiveFrom)
    const beforeKrwCutover=new Date(Date.parse(HANA_KRW_EFFECTIVE_FROM+'T00:00:00Z')-86400000).toISOString().slice(0,10)
    const historicalDates=previousDataset.dailyRates.filter((r:{date:string;currency:string;rateType:string;imputationMethod:string})=>
      r.date>=HANA_KRW_HISTORY_FROM&&r.date<=HANA_KRW_HISTORY_THROUGH&&r.currency==='BRL'
      &&r.rateType==='LOCAL_PER_USD'&&r.imputationMethod==='NONE').map((r:{date:string})=>r.date)
    const transition=await prepareHanaKrwTransition(previousDataset,oldTransition,
      [...publishedDates,dayBefore,previousDataset.baseDate,beforeKrwCutover,...historicalDates],today)
    hanaReference = {effectiveFrom,quotes,transition}
    console.log('Hana reference collection: '+JSON.stringify(quotes.slice(-6).map(q=>({currency:q.currency,date:q.date,value:q.value,kind:q.source.bankQuote?.kind}))))
  }
  const incoming = await fetchRemoteExchangeData(new Date(), {
    referenceDate: today,
    hanaReference,
    supplementalHistoryByCurrency: supplementalRates,
    supplementalPriceSources,
    manualBackfillByDate: repoBackfillCache?.ratesByDate,
  })
  const {dataset,review}=retainDashboardReferences(incoming,previousDataset,new Date().toISOString(),recoveries)
  console.log(`Dashboard reference archive: ${JSON.stringify(review)}`)
  const rawSheets = dataset.rawSheets ?? []
  const coreDataset = { ...dataset }
  delete coreDataset.rawSheets

  await mkdir(dirname(rawSheetsOutputPath), { recursive: true })
  await mkdir(dirname(supplementalOutputPath), { recursive: true })
  await mkdir(dirname(supplementalCachePath), { recursive: true })
  await mkdir(dirname(rawSheetsRepoPath), { recursive: true })
  const { fullDataset, staticFallback } = await writeDatasetFiles(coreDataset)
  await writeFile(
    rawSheetsOutputPath,
    `${JSON.stringify({ rawSheets }, null, 2)}\n`,
    'utf8',
  )
  await writeFile(
    rawSheetsRepoPath,
    `${JSON.stringify({ rawSheets }, null, 2)}\n`,
    'utf8',
  )
  await writeFile(
    supplementalOutputPath,
    `${JSON.stringify({ fetchedAt: new Date().toISOString(), rates: supplementalRates, priceSources:supplementalPriceSources }, null, 2)}\n`,
    'utf8',
  )
  await writeFile(
    supplementalCachePath,
    `${JSON.stringify({ fetchedAt: new Date().toISOString(), rates: supplementalRates, priceSources:supplementalPriceSources }, null, 2)}\n`,
    'utf8',
  )

  console.log(`Generated ${FULL_DATASET_PATH}`)
  console.log(`Generated ${STATIC_FALLBACK_PATH}`)
  console.log(`Full daily rows: ${fullDataset.dailyRates.length}`)
  console.log(`Fallback daily rows: ${staticFallback.dailyRates.length}`)
  console.log(`Generated ${rawSheetsOutputPath}`)
  console.log(`Generated ${supplementalOutputPath}`)
  console.log(`Updated ${rawSheetsRepoPath}`)
  console.log(`Updated ${supplementalCachePath}`)
  console.log(`Base date: ${fullDataset.baseDate}`)
  console.log(`Fetched at: ${fullDataset.fetchedAt}`)

  if (repoBackfillCache?.ratesByDate) {
    const targetCurrencies = ['GTQ', 'PYG', 'UYU']
    const stats = targetCurrencies.map((currency) => {
      const count = coreDataset.dailyRates.filter(
        (row) => row.currency === currency && row.rateType === 'LOCAL_PER_USD' && row.value !== null,
      ).length

      return { currency, dailyNonNullCount: count }
    })

    console.log(`Loaded manual backfill from ${backfillCachePath}`)
    console.table(stats)
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
