export const CURRENCIES = [
  'ARS',
  'BRL',
  'CLP',
  'COP',
  'GTQ',
  'MXN',
  'PYG',
  'PEN',
  'CNY',
  'UYU',
  'USD',
] as const

export interface BusinessPlan {
  leading: Partial<Record<(typeof CURRENCIES)[number], number>>
  moving: Partial<Record<(typeof CURRENCIES)[number], number>>
}

export type BusinessPlanType = keyof BusinessPlan

export type BusinessPlanRemoteLoadStatus = 'not_configured' | 'idle' | 'loading' | 'loaded' | 'failed'
export type BusinessPlanAdminAccessStatus = 'unknown' | 'checking' | 'allowed' | 'denied' | 'failed'
export type BusinessPlanSaveStatus = 'idle' | 'saving' | 'verified' | 'unverified' | 'failed'

export interface BusinessPlanHistoryChange {
  currency: CurrencyCode
  planType: BusinessPlanType
  previousValue: number | null
  nextValue: number | null
}

export interface BusinessPlanHistoryEntry {
  changeSetId: string
  legacy: boolean
  periodMonth: string
  createdAt: string
  createdBy: string | null
  changes: BusinessPlanHistoryChange[]
}

export interface BusinessPlanHistoryStatus {
  loading: boolean
  loaded: boolean
  hasMore: boolean
  nextCursor: string | null
  error: string | null
}

export interface BusinessPlanStatus {
  configured: boolean
  loading: boolean
  saving: boolean
  source: 'supabase' | 'local' | 'none'
  remoteLoadStatus: BusinessPlanRemoteLoadStatus
  adminAccessStatus: BusinessPlanAdminAccessStatus
  lastSaveStatus: BusinessPlanSaveStatus
  periodMonth: string | null
  isAuthenticated: boolean
  canEdit: boolean
  userEmail: string | null
  lastUpdatedAt: string | null
  lastUpdatedBy: string | null
  lastVerifiedAt: string | null
  lastSaveMessage: string | null
  error: string | null
}

export type DatasetSource = 'remote' | 'static' | 'cache' | 'supabase' | 'excel' | 'none'

export const DATASET_SOURCE_LABELS: Record<DatasetSource, string> = {
  remote: '외부 API 최신 조회',
  static: '정적 배포 데이터',
  cache: '로컬 캐시',
  supabase: 'Supabase 운영 데이터',
  excel: '업로드 Excel 병합',
  none: '-',
}

export type CurrencyCode = (typeof CURRENCIES)[number]
export type CurrencyFilter = CurrencyCode | 'ALL'

export const YEARS = Array.from(
  { length: new Date().getFullYear() - 2010 + 1 },
  (_, idx) => 2010 + idx,
)
export const MONTHS = Array.from({ length: 12 }, (_, idx) => idx + 1)

export type RateType = 'LOCAL_PER_USD' | 'KRW' | 'MOVING_COMPARISON'

export type CellStatus = 'ok' | 'empty' | 'zero' | 'error'
export type DataSource = 'API' | 'EXCEL' | 'IMPUTED'
export type ImputationMethod = 'NONE' | 'FFILL' | 'LINEAR' | 'MONTHLY_FALLBACK'

export interface MonthlyRate {
  currency: CurrencyCode
  year: number
  month: number
  rateType: Extract<RateType, 'LOCAL_PER_USD' | 'KRW'>
  value: number | null
  status: CellStatus
  source: DataSource
  imputationMethod: ImputationMethod
}

export interface DailyRate {
  currency: CurrencyCode
  year: number
  month: number
  day: number
  date: string
  rateType: Extract<RateType, 'LOCAL_PER_USD' | 'KRW'>
  value: number | null
  status: CellStatus
  source: DataSource
  imputationMethod: ImputationMethod
}

export type MovingColumn =
  | 'KRW'
  | 'BRL'
  | 'COP'
  | 'CLP'
  | 'PEN'
  | 'ARS'
  | 'MXN'
  | 'PYG'
  | 'GTQ'
  | 'UYU'
  | 'CNY'
  | 'OIL'

export interface MovingComparisonRow {
  label: string
  values: Record<MovingColumn, number | null>
  isPercent: boolean
}

export interface RawSheet {
  name: string
  headers: string[]
  rows: Array<Record<string, string | number | null>>
}

export interface ExchangeRateDataset {
  baseDate: string
  fetchedAt: string
  monthlyRates: MonthlyRate[]
  dailyRates: DailyRate[]
  movingComparison: MovingComparisonRow[]
  rawSheets?: RawSheet[]
  coverage?: DatasetCoverage
  hanaTransition?: {version:'hana-transition/1';effectiveFrom:string;quotes:HanaComparisonQuote[];
    krw?: {effectiveFrom:string;quotes:HanaComparisonQuote[];copTrm?: CopTrmEvidence}}
  priceProvenance?: FxPriceProvenance
  referenceArchive?: DashboardReferenceArchive
}

// First adopted daily selections. Dataset dates are not certified trading days.
export interface DashboardReferenceArchive {
  version: 'dashboard-reference-archive/1'
  scope: 'full' | 'window'
  entries: Array<{
    id: string
    date: string
    selectedForDate: string
    selectedAt: string
    recordedAt: string
    basis: 'legacy_dataset_bootstrap' | 'generated_dashboard_selection' | 'verified_stored_selection'
    recoveryId?: string
    rows: Array<[CurrencyCode, DailyRate['rateType'], number]>
    sourceIds: Partial<Record<CurrencyCode, string | null>>
  }>
  sources: Record<string, FxPriceSource>
  recoveries?: Record<string, DashboardReferenceRecovery>
  hanaBackfill?: {
    appliedAt:string
    priorDataVersion:string
    rows:Array<{date:string;currency:CurrencyCode;oldLocal:number;oldKrw:number;local:number;krw:number;usdKrw:number;oldSourceId:string;sourceId:string}>
  }
  revisionOffers: Array<{
    id: string
    date: string
    currency: CurrencyCode
    rateType: DailyRate['rateType']
    selectedValue: number
    offeredValue: number | null
    offeredIdentity: string | null
    offeredSourceId: string | null
    firstSeenAt: string
  }>
  digest: string
}

// A compact recovery receipt compiled from an unchanged historical Git artifact
// and a read-only copy of public reports. It is not a provider certification.
export interface DashboardReferenceRecovery {
  version: 'dashboard-reference-recovery/1'
  id: string
  preparedAt: string
  artifact: {
    commit: string
    productionCommit: string
    path: 'data/fx-full-history.json'
    blob: string
    sha256: string
    dataVersion: string
    baseDate: string
    fetchedAt: string
  }
  selections: Array<{
    currency: CurrencyCode
    unit: string
    reportId: string
    reportSha256: string
    publishedAt: string
    matchedChartPoints: number
    selected: DailyRate
    origin: DailyRate
    conversion: DailyRate | null
    conversionBasis: DailyRate | null
    provider: FxPriceSource | null
  }>
}

// Optional for backward compatibility. Dataset dates are not local sessions.
export interface FxPriceSource {
  provider: 'frankfurter_v1' | 'exchange_rate_api' | 'open_er_api' | 'currency_api' | 'alpha_vantage' | 'hana_bank' | 'unverified_supplemental' | 'manual_backfill'
  bankQuote?:
    | {kind:'initial';rawValue:string;unit:'USD_per_local';bulletin:1}
    | {kind:'cross';rawValue:string;unit:'local_per_USD';bulletin:null}
    | {kind:'krw_cross';rawValue:string;unit:'KRW_per_local';bulletin:1;usdKrw:string}
  endpoint: string | null
  capturedAt: string | null
  responseSha256: string | null
  digestMeaning: 'parsed_json' | 'unavailable'
  providerUpdatedAt: string | null
  providerTimestampLocal: string | null
  providerDate: string | null
  dateMeaning: 'utc_update_date' | 'collection_date_fallback' | 'provider_payload_date' | 'provider_series_date' | 'requested_snapshot_date' | 'unverified'
  priceKind: 'conversion_reference' | 'provider_daily_close' | 'unverified'
  providerTimeZone: string | null
  observedAt: null
  localSessionDate: null
  origin: 'response' | 'cache_without_source_record' | 'injected_without_source_record' | 'manual_input'
  transport: 'direct' | 'corsproxy' | 'allorigins' | 'unknown'
}

export interface HanaComparisonQuote {currency:CurrencyCode;requestedDate:string;date:string;value:number;source:FxPriceSource}
export interface CopTrmEvidence {
  capturedAt:string
  rawSha256:string
  observations:Array<{validFrom:string;validThrough:string;value:number}>
}

export interface FxPriceProvenance {
  version: 'fx-price-provenance/1'
  sources: Record<string, FxPriceSource>
  quotesByDate: Record<string, Record<string, { sourceId: string; value: number }>>
  selectionAudit: Record<string, { assignments: number; replacements: number }>
}

export interface DatasetCoverage {
  dailyFrom: string
  dailyTo: string
  monthlyFrom: string
  monthlyTo: string
  limitedDailyHistory: boolean
  dataVersion: string
}

export type FxDataSourceMode = 'json' | 'supabase' | 'auto'

export interface FxDatasetMetadata {
  baseDate: string
  fetchedAt: string
  dataVersion: string
  dailyRowCount: number
  monthlyRowCount: number
}

export interface DailySeriesQuery {
  currency: CurrencyCode
  year: number
}

export interface DailySeriesResult extends DailySeriesQuery {
  rows: DailyRate[]
  source: 'supabase' | 'cache'
}

export interface RawSheetsDataset {
  rawSheets: RawSheet[]
}

export interface DashboardFilters {
  currency: CurrencyFilter
  year: number
  month: number
  rateType: RateType
}

export interface CurrencyFormatRule {
  minFractionDigits: number
  maxFractionDigits: number
}

export const CURRENCY_FORMAT_RULES: Record<CurrencyCode | 'KRW', CurrencyFormatRule> = {
  KRW: { minFractionDigits: 0, maxFractionDigits: 0 },
  CLP: { minFractionDigits: 0, maxFractionDigits: 1 },
  COP: { minFractionDigits: 0, maxFractionDigits: 1 },
  PYG: { minFractionDigits: 0, maxFractionDigits: 1 },
  BRL: { minFractionDigits: 2, maxFractionDigits: 4 },
  PEN: { minFractionDigits: 2, maxFractionDigits: 4 },
  MXN: { minFractionDigits: 2, maxFractionDigits: 4 },
  GTQ: { minFractionDigits: 2, maxFractionDigits: 4 },
  UYU: { minFractionDigits: 2, maxFractionDigits: 4 },
  CNY: { minFractionDigits: 2, maxFractionDigits: 4 },
  ARS: { minFractionDigits: 2, maxFractionDigits: 2 },
  USD: { minFractionDigits: 2, maxFractionDigits: 4 },
}
