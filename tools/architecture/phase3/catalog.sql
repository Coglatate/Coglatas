-- Run in a freshly migrated disposable database. Preserve FK column order.
SELECT coalesce(json_agg(r ORDER BY r."table", r.columns, r.principal), '[]')
FROM (
    SELECT d.relname AS "table", p.relname AS principal, c.condeferrable, c.condeferred,
           array_agg(a.attname ORDER BY k.i) AS columns,
           array_agg(b.attname ORDER BY k.i) AS "principalKey",
           array_agg(NOT a.attnotnull ORDER BY k.i) AS nullable,
           CASE c.confdeltype WHEN 'a' THEN 'NoAction' WHEN 'r' THEN 'Restrict'
               WHEN 'c' THEN 'Cascade' WHEN 'n' THEN 'SetNull' WHEN 'd' THEN 'SetDefault' END AS "deleteBehavior"
    FROM pg_constraint c
    JOIN pg_class d ON d.oid = c.conrelid
    JOIN pg_class p ON p.oid = c.confrelid
    CROSS JOIN LATERAL generate_subscripts(c.conkey, 1) k(i)
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[k.i]
    JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = c.confkey[k.i]
    WHERE c.contype = 'f' AND d.relnamespace = 'public'::regnamespace
    GROUP BY c.oid, d.relname, p.relname, c.confdeltype
) r;
