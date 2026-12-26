# Canonical export fingerprint without an attachment buffer

The protected export request, legacy status and grant checks, and stored
source reauthorization require the existing survey-feedback-csv/v1 digest,
not a downloadable file. These paths now hash the same authorized CSV rows
incrementally without retaining the complete canonical attachment in memory.
Non-CSV attachment generation likewise avoids the redundant canonical CSV
buffer. Actual CSV delivery still returns its complete canonical bytes.

The fingerprint encoding, BOM, quoting, CRLF, spreadsheet-text protection,
row and byte limits, redaction, source metadata versions, idempotency,
authorization reads and expiry checks are unchanged. The shared projection
enforces those rules in both fingerprint-only and materialized modes.
There is no migration, new endpoint, worker activation or source authority.

Regression coverage pins a separately calculated v1 digest for a fixed
Unicode/quote/formula-protection fixture including hidden metadata,
compares all four attachment formats, checks request denial parity, exact
2 MiB acceptance and one-byte overflow, and metadata row limits.
Existing hosted export lifecycle and authorization tests remain required.

The optimization avoids a full canonical CSV byte buffer on digest-only
paths; it still performs the same projection, redaction, per-row encoding
and source metadata hashing. Allocation, latency and throughput gains are
not measured by these functional tests. Fresh hosted CI is required.
