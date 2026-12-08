import { CURRENCIES } from '../types/exchangeRate.ts'
import type { ExchangeRateDataset, RawSheet } from '../types/exchangeRate.ts'

export function buildRawSheets(dataset: ExchangeRateDataset): RawSheet[] {
  const summaryHeaders = ['currency', 'year', 'month', 'rate_type', 'value', 'source', 'imputation_method']

  const summaryRows = dataset.monthlyRates.map((row) => ({
    currency: row.currency,
    year: row.year,
    month: row.month,
    rate_type: row.rateType,
    value: row.value,
    source: row.source,
    imputation_method: row.imputationMethod,
  }))

  const dailyByCurrency = CURRENCIES.map((currency) => {
    const headers = ['currency', 'year', 'month', 'day', 'rate_type', 'value', 'status', 'source', 'imputation_method']

    const rows = dataset.dailyRates
      .filter((row) => row.currency === currency)
      .map((row) => ({
        currency: row.currency,
        year: row.year,
        month: row.month,
        day: row.day,
        rate_type: row.rateType,
        value: row.value,
        status: row.status,
        source: row.source,
        imputation_method: row.imputationMethod,
      }))

    return { name: currency, headers, rows }
  })

  const movingHeaders = ['label', 'KRW', 'BRL', 'COP', 'CLP', 'PEN', 'ARS', 'MXN', 'PYG', 'GTQ', 'UYU', 'CNY', '원유가(U$/bbl)']
  const movingRows = dataset.movingComparison.map((row) => ({
    label: row.label,
    KRW: row.values.KRW,
    BRL: row.values.BRL,
    COP: row.values.COP,
    CLP: row.values.CLP,
    PEN: row.values.PEN,
    ARS: row.values.ARS,
    MXN: row.values.MXN,
    PYG: row.values.PYG,
    GTQ: row.values.GTQ,
    UYU: row.values.UYU,
    CNY: row.values.CNY,
    '원유가(U$/bbl)': row.values.OIL,
  }))

  return [
    {
      name: 'Summary',
      headers: summaryHeaders,
      rows: summaryRows,
    },
    ...dailyByCurrency,
    {
      name: '이동 比',
      headers: movingHeaders,
      rows: movingRows,
    },
  ]
}
