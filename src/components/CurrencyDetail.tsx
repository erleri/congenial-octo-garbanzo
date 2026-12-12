import { useMemo, type ReactNode } from 'react'
import MarketQuoteLink from './MarketQuoteLink'
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { formatCellValue } from '../lib/formatters'
import type {
  CurrencyCode,
  CurrencyFilter,
  DailyRate,
  ExchangeRateDataset,
} from '../types/exchangeRate'
import { MONTHS, YEARS } from '../types/exchangeRate'

interface CurrencyDetailProps {
  data: ExchangeRateDataset
  currencyFilter: CurrencyFilter
  periodFrom: string
  periodTo: string
  rangeNotice: string | null
  relatedReport?: ReactNode
}

interface DetailDotProps {
  cx?: number
  cy?: number
  payload?: {
    isLatest?: boolean
  }
}

const DETAIL_GRID_STROKE = '#eef1f5'
const DETAIL_AVERAGE_STROKE = '#a8b0bd'
const DETAIL_LINE_STROKE = '#1f2a44'
const DETAIL_TOOLTIP_STYLE = {
  borderRadius: '6px',
  border: '1px solid #d9dee7',
  boxShadow: 'none',
  color: '#111827',
  fontSize: '12px',
} as const

function periodToNumber(period: string): number {
  const [yearText, monthText] = period.split('-')
  return Number(yearText) * 100 + Number(monthText)
}

function buildMatrix(
  rows: DailyRate[],
  currency: CurrencyCode,
  rateType: 'LOCAL_PER_USD' | 'KRW',
  monthColumns: Array<{ year: number; month: number }>,
) {
  const filtered = rows.filter((row) => row.currency === currency && row.rateType === rateType)

  return Array.from({ length: 31 }, (_, idx) => {
    const day = idx + 1
    const values = monthColumns.map(({ year, month }) =>
      filtered.find((row) => row.year === year && row.month === month && row.day === day),
    )

    return {
      day,
      values,
    }
  })
}

type MatrixRow = ReturnType<typeof buildMatrix>[number]

function getTooltipSource(item: unknown): string {
  if (typeof item !== 'object' || item === null || !('payload' in item)) {
    return 'API'
  }

  const payload = (item as { payload?: { source?: unknown } }).payload
  return payload?.source === 'IMPUTED' ? '보정' : 'API'
}

function formatRateValue(value: unknown, currency: CurrencyCode): string {
  return typeof value === 'number'
    ? formatCellValue(value, 'ok', currency)
    : String(value ?? '-')
}

function renderLatestDetailDot({ cx, cy, payload }: DetailDotProps) {
  if (!payload?.isLatest || typeof cx !== 'number' || typeof cy !== 'number') {
    return null
  }

  return (
    <circle
      cx={cx}
      cy={cy}
      r={3}
      fill={DETAIL_LINE_STROKE}
      stroke="#ffffff"
      strokeWidth={1.5}
    />
  )
}

function CurrencyDetail({
  data,
  currencyFilter,
  periodFrom,
  periodTo,
  rangeNotice,
  relatedReport,
}: CurrencyDetailProps) {
  const currency = currencyFilter === 'ALL' ? 'BRL' : (currencyFilter as CurrencyCode)

  const fromValue = periodFrom ? periodToNumber(periodFrom) : 0
  const toValue = periodTo ? periodToNumber(periodTo) : Number.MAX_SAFE_INTEGER

  const monthColumns = useMemo(() => {
    const rangeSet = new Set<string>()

    for (const row of data.dailyRates) {
      if (row.currency !== currency || row.rateType !== 'LOCAL_PER_USD') {
        continue
      }

      const ym = row.year * 100 + row.month
      if (ym >= fromValue && ym <= toValue) {
        rangeSet.add(`${row.year}-${String(row.month).padStart(2, '0')}`)
      }
    }

    const listed = [...rangeSet]
      .map((period) => {
        const [yearText, monthText] = period.split('-')
        return { year: Number(yearText), month: Number(monthText), value: periodToNumber(period) }
      })
      .sort((a, b) => a.value - b.value)
      .map(({ year, month }) => ({ year, month }))

    if (listed.length > 0) {
      return listed
    }

    return [...YEARS]
      .flatMap((year) => MONTHS.map((month) => ({ year, month, value: year * 100 + month })))
      .filter((item) => item.value >= fromValue && item.value <= toValue)
      .map(({ year, month }) => ({ year, month }))
  }, [currency, data.dailyRates, fromValue, toValue])

  const localMatrix = useMemo(
    () => buildMatrix(data.dailyRates, currency, 'LOCAL_PER_USD', monthColumns),
    [currency, data.dailyRates, monthColumns],
  )

  const dailySeries = useMemo(
    () => {
      const rows = data.dailyRates
        .filter((row) => {
          const ym = row.year * 100 + row.month
          return row.currency === currency && row.rateType === 'LOCAL_PER_USD' && ym >= fromValue && ym <= toValue
        })
        .sort((a, b) => a.date.localeCompare(b.date))

      const latestValidIndex = rows.findLastIndex((row) => typeof row.value === 'number')

      return rows.map((row, index) => ({
          ts: new Date(`${row.date}T00:00:00Z`).getTime(),
          fullDate: row.date,
          value: typeof row.value === 'number' ? row.value : null,
          source: row.source,
          isLatest: index === latestValidIndex,
        }))
    },
    [currency, data.dailyRates, fromValue, toValue],
  )

  const monthlyAverageLines = useMemo(() => {
    const groups = new Map<
      string,
      {
        year: number
        month: number
        startTs: number
        endTs: number
        values: number[]
      }
    >()

    for (const item of dailySeries) {
      if (typeof item.value !== 'number' || !Number.isFinite(item.value)) {
        continue
      }

      const [yearText, monthText] = item.fullDate.split('-')
      const year = Number(yearText)
      const month = Number(monthText)
      const key = `${year}-${String(month).padStart(2, '0')}`
      const existing = groups.get(key)

      if (existing) {
        existing.startTs = Math.min(existing.startTs, item.ts)
        existing.endTs = Math.max(existing.endTs, item.ts)
        existing.values.push(item.value)
        continue
      }

      groups.set(key, {
        year,
        month,
        startTs: item.ts,
        endTs: item.ts,
        values: [item.value],
      })
    }

    return [...groups.entries()]
      .map(([key, group]) => {
        const sum = group.values.reduce((acc, value) => acc + value, 0)
        return {
          key,
          year: group.year,
          month: group.month,
          startTs: group.startTs,
          endTs: group.endTs,
          average: sum / group.values.length,
        }
      })
      .sort((a, b) => a.startTs - b.startTs)
  }, [dailySeries])

  const monthlyAvg = (rateType: 'LOCAL_PER_USD' | 'KRW', year: number, month: number) => {
    return data.monthlyRates.find(
      (item) =>
        item.currency === currency &&
        item.year === year &&
        item.month === month &&
        item.rateType === rateType,
    )
  }

  const renderMatrix = (rateType: 'LOCAL_PER_USD' | 'KRW') => {
    const matrix: MatrixRow[] = rateType === 'LOCAL_PER_USD' ? localMatrix : []

    return (
      <div className="table-scroll sticky-table-wrapper" tabIndex={0} role="region" aria-label={`${currency} 일별 환율표 · ${periodFrom} — ${periodTo}`} >
        <table className="dense-table daily-rate-table" style={{minWidth:52+monthColumns.length*116}}>
          <caption className="sr-only">{currency}/USD · {periodFrom} — {periodTo} 일별 환율</caption>
          <colgroup><col style={{width:52}}/>{monthColumns.map(({year,month})=><col key={`${year}-${month}`}/>)}</colgroup>
          <thead>
            <tr>
              <th scope="col">일자</th>
              {monthColumns.map(({ year, month }) => (
                <th scope="col" key={`${rateType}-${year}-${month}`}>
                  {year}.{String(month).padStart(2, '0')}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.map((row) => (
              <tr key={`${rateType}-day-${row.day}`}>
                <th scope="row">{row.day}</th>
                {row.values.map((item, idx) => {
                  const classes = [item?.status === 'zero' ? 'cell-zero' : '']

                  if (item?.source === 'IMPUTED' && item?.imputationMethod === 'FFILL') {
                    classes.push('cell-imputed')
                  }

                  return (
                    <td key={`${rateType}-day-${row.day}-month-${idx + 1}`} className={classes.filter(Boolean).join(' ')}>
                      {formatCellValue(
                        item?.value ?? null,
                        item?.status ?? 'empty',
                        rateType === 'KRW' ? 'KRW' : currency,
                      )}
                      {item?.source === 'IMPUTED' && item?.imputationMethod === 'FFILL' ? (
                        <span className="imputed-badge" title="전일 또는 결측값으로 인한 일별 보정">
                          보정
                        </span>
                      ) : null}
                    </td>
                  )
                })}
              </tr>
            ))}
            <tr>
              <th scope="row">월평균</th>
              {monthColumns.map(({ year, month }) => {
                const avg = monthlyAvg(rateType, year, month)
                return (
                  <td key={`${rateType}-avg-${year}-${month}`} className={avg?.status === 'zero' ? 'cell-zero' : ''}>
                    {formatCellValue(
                      avg?.value ?? null,
                      avg?.status ?? 'empty',
                      rateType === 'KRW' ? 'KRW' : currency,
                    )}
                  </td>
                )
              })}
            </tr>
          </tbody>
        </table>
      </div>
    )
  }

  return (
    <div className="panel daily-results">
      {rangeNotice ? (
        <p className="inline-notice warning-notice">{rangeNotice}</p>
      ) : null}

      <div className="chart-card">
        <div className="daily-chart-heading">
          <h3>{currency}/USD <span className="chart-heading-note">일별 환율 · 월평균 점선</span></h3>
          <MarketQuoteLink currency={currency} />
        </div>
        <ResponsiveContainer width="100%" height={320}>
          <LineChart data={dailySeries} margin={{ top: 8, right: 12, bottom: 2, left: 0 }}>
            <CartesianGrid strokeDasharray="2 4" vertical={false} stroke={DETAIL_GRID_STROKE} />
            <XAxis
              type="number"
              dataKey="ts"
              scale="time"
              domain={['dataMin', 'dataMax']}
              minTickGap={22}
              tickFormatter={(value: number) => {
                const date = new Date(value)
                return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
              }}
              tick={{ fill: '#6b7280', fontSize: 11 }}
              tickLine={false}
              axisLine={{ stroke: '#d9dee7' }}
            />
            <YAxis
              domain={(['auto', 'auto'] as const)}
              tickFormatter={(value: number) => formatCellValue(value, 'ok', currency)}
              width={72}
              tick={{ fill: '#6b7280', fontSize: 11 }}
              tickLine={false}
              axisLine={{ stroke: '#d9dee7' }}
            />
            <Tooltip
              labelFormatter={(_label, payload) => payload?.[0]?.payload?.fullDate ?? ''}
              formatter={(value: unknown, _name: unknown, item: unknown) => {
                const source = getTooltipSource(item)
                return [formatRateValue(value, currency), `일별 환율 (${source})`]
              }}
              labelStyle={{ color: '#667085', fontSize: '12px' }}
              contentStyle={DETAIL_TOOLTIP_STYLE}
            />
            {monthlyAverageLines.map((line) => (
              <ReferenceLine
                key={line.key}
                segment={[
                  { x: line.startTs, y: line.average },
                  { x: line.endTs, y: line.average },
                ]}
                stroke={DETAIL_AVERAGE_STROKE}
                strokeDasharray="5 5"
                strokeWidth={1}
              />
            ))}
            <Line
              type="monotone"
              dataKey="value"
              stroke={DETAIL_LINE_STROKE}
              strokeWidth={2}
              dot={renderLatestDetailDot}
              activeDot={{ r: 3, strokeWidth: 1, stroke: '#ffffff' }}
              connectNulls
            />
          </LineChart>
        </ResponsiveContainer>
      </div>

      {monthlyAverageLines.length>0&&<div className="table-help" aria-label="차트 월평균">
        <span>점선 · 월평균 </span>
        {monthlyAverageLines.slice(-3).map(line=><span key={line.key}> · {line.key.replace('-','.')} {formatCellValue(line.average,'ok',currency)}</span>)}
        {monthlyAverageLines.length>3&&<details><summary>이전 평균 {monthlyAverageLines.length-3}개월</summary><ul>
          {monthlyAverageLines.slice(0,-3).map(line=><li key={line.key}>{line.key.replace('-','.')} {formatCellValue(line.average,'ok',currency)}</li>)}
        </ul></details>}
      </div>}
      {relatedReport}
      <details key={`${currency}:${periodFrom}:${periodTo}`} className="table-card daily-table-details">
        <summary><span>일별 환율표 <small>{periodFrom} — {periodTo}</small></span><span className="daily-table-toggle"><span className="when-closed">펼치기 ＋</span><span className="when-open">접기 −</span></span></summary>
        <p className="table-help">
          표시: <span className="imputed-badge">보정</span> = 전일 또는 결측값 보정
        </p>
        {monthColumns.length>2&&<p className="mobile-table-hint">표를 좌우로 이동하면 다른 달의 환율을 볼 수 있습니다.</p>}
        {renderMatrix('LOCAL_PER_USD')}
      </details>
    </div>
  )
}

export default CurrencyDetail
