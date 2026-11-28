import { describe, expect, it } from 'vitest'
import {
  CONSENT_COHORT_RETENTION,
  DAILY_ACTIVE_INSTALLATIONS,
  MONTHLY_ACTIVE_INSTALLATIONS,
  PRODUCT_EVENT_TOTALS,
  STATE_FLAG_RATES,
} from '../../src/public/definitions'

// Every published table carries the contract's metric name, its definition,
// and its "is not" line.
describe('metric definitions', () => {
  it.each([
    [DAILY_ACTIVE_INSTALLATIONS, 'Daily Active Installations', 'day tokens', 'Daily active users'],
    [
      MONTHLY_ACTIVE_INSTALLATIONS,
      'Monthly Active Installations',
      'month tokens',
      'Monthly active users',
    ],
    [CONSENT_COHORT_RETENTION, 'Consent Cohort Retention', 'not clamped', 'user retention'],
    [PRODUCT_EVENT_TOTALS, 'Product Event totals', 'every accepted batch', 'biased low'],
    [STATE_FLAG_RATES, 'State Flag rates', 'Flag Census', 'never crossed'],
  ])(
    '%#: names %s with its definition and its "is not" line',
    (definition, metric, defines, isNot) => {
      expect(definition.metric).toBe(metric)
      expect(definition.definition).toContain(defines)
      expect(definition.isNot).toContain(isNot)
    },
  )
})
