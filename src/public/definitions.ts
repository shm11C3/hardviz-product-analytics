/**
 * Every published table names its metric with the contract's term and carries
 * its "is not" line, as HardwareVisualizer's design requires.
 */
export interface MetricDefinition {
  metric: string
  definition: string
  isNot: string
}

export const DAILY_ACTIVE_INSTALLATIONS: MetricDefinition = {
  metric: 'Daily Active Installations',
  definition: 'Distinct day tokens accepted for the UTC day.',
  isNot: 'Daily active users, or all installations that ran on the day.',
}

export const MONTHLY_ACTIVE_INSTALLATIONS: MetricDefinition = {
  metric: 'Monthly Active Installations',
  definition: 'Distinct month tokens accepted for the UTC month.',
  isNot: "Monthly active users, or the sum or maximum of the month's daily counts.",
}

export const CONSENT_COHORT_RETENTION: MetricDefinition = {
  metric: 'Consent Cohort Retention',
  definition:
    'Monthly Active Installations in month M that carry cohort C, divided by the size of C: the Monthly Active Installations in month C that carry C. The ratio is not clamped; a value above 1 is a data-quality signal.',
  isNot: 'Installation retention or user retention.',
}

export const PRODUCT_EVENT_TOTALS: MetricDefinition = {
  metric: 'Product Event totals',
  definition:
    'Screen views and capability uses summed over every accepted batch, per UTC day and OS family.',
  isNot:
    'Usage per installation. Dividing by Active Installations gives an indicative mean that is biased low, because counters not flushed before shutdown are lost.',
}

export const STATE_FLAG_RATES: MetricDefinition = {
  metric: 'State Flag rates',
  definition:
    'Flag total divided by the Flag Census, the accepted batches that carried a complete flag set, for the same UTC day and OS family. A value introduced by a later schema version is read over the Flag Census of that schema version or later, with its total summed over the same versions. Summed over several days, a rate is a share of installation-days.',
  isNot:
    'A share of Active Installations, or over several days a share of installations. Flags are never crossed with other flags, versions, or cohorts.',
}
