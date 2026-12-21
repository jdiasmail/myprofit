import { type Data, type Issue, report } from '@carteira/domain'
import { sql } from 'drizzle-orm'
import type { Query } from './db.ts'
import { digest } from './security.ts'

function key(issue: Issue) {
  // Um déficit continua o mesmo incidente enquanto mudam as operações que o compõem.
  const ids = issue.code === 'NEGATIVE_BALANCE' ? [] : issue.eventIds
  return digest(JSON.stringify([issue.code, issue.accountId, issue.assetId, ids]))
}

export async function recordChanges(
  query: Query,
  userId: string,
  data: Data,
  cause: Record<string, unknown>,
) {
  // Executado na mesma transação, uma vez por lote confirmado, nunca por linha.
  for (const base of ['USD', 'BRL'] as const) {
    const { issues, version } = report(data, base, '0', true)
    const incoming = issues.map((details) => ({ issue_key: key(details), details }))
    await query(sql`
      WITH previous AS (
        SELECT DISTINCT ON (issue_key) issue_key,status,details
        FROM reconciliation_issues
        WHERE user_id=${userId} AND base=${base}
        ORDER BY issue_key,seq DESC
      ), observed AS (
        SELECT DISTINCT ON (issue_key) issue_key,details
        FROM jsonb_to_recordset(${JSON.stringify(incoming)}::jsonb) AS items(issue_key text,details jsonb)
        ORDER BY issue_key,details
      )
      INSERT INTO reconciliation_issues(user_id,base,issue_key,status,details,cause,methodology)
      SELECT ${userId},${base},issue_key,
        CASE WHEN p.issue_key IS NULL THEN 'OPEN'
             WHEN o.issue_key IS NULL THEN 'RESOLVED'
             WHEN p.status='RESOLVED' THEN 'REOPENED'
             ELSE 'UPDATED' END,
        coalesce(o.details,p.details),${JSON.stringify(cause)}::jsonb,${version}
      FROM previous p FULL OUTER JOIN observed o USING (issue_key)
      WHERE (o.issue_key IS NULL AND p.status<>'RESOLVED')
        OR (o.issue_key IS NOT NULL AND (p.status='RESOLVED' OR p.details IS DISTINCT FROM o.details))
      ORDER BY issue_key
    `)
  }
}
