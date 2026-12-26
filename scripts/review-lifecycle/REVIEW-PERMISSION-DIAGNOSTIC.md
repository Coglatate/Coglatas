# Review token diagnostic limits

This manually dispatched, main-only workflow makes one fixed GET using the
same declared scopes as the review canary apply job. Its output is sanitized
permission metadata only. `permission-metadata-unavailable`, omitted fields,
and general repository push/pull fields are not authorization to mutate
labels and do not prove granular Issues write permission. A current token
cannot establish the previous run's permissions or POST outcome. The endpoint
may deny this token or exclude the repository beyond its first 100 results.
A separate review, exact-head checks, and a deployment decision are required;
this workflow does not enable or execute any canary.
