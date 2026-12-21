-- Encerra alertas que não são mais emitidos; preserva a trilha e os lançamentos.
WITH latest AS (
  SELECT DISTINCT ON (user_id,base,issue_key) user_id,base,issue_key,status,details,methodology
  FROM reconciliation_issues
  WHERE details->>'code'='MISSING_FEE'
  ORDER BY user_id,base,issue_key,seq DESC
)
INSERT INTO reconciliation_issues(user_id,base,issue_key,status,details,cause,methodology)
SELECT user_id,base,issue_key,'RESOLVED',details,'{"action":"methodology.feeDefault"}'::jsonb,methodology
FROM latest WHERE status<>'RESOLVED';
