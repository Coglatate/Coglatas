# AQ export download grant receipt validation

The protected feedback UI now validates a download grant receipt before
clearing the pending durable grant key or requesting attachment content.
An empty completion, missing or blank grant identity, or invalid supplied
expiry is treated as an unconfirmed receipt. The existing error path
releases the action busy state without issuing a content request or
starting an automatic retry. A subsequent explicit durable save reuses
the original grant key. Optional absent expiry remains compatible with
the existing client contract; server-side authorization and expiry
remain authoritative. A valid expired receipt settles the grant request
but does not authorize content retrieval; another explicit save uses a
new key.

Angular regressions cover all four invalid or empty receipt cases and the
valid expired receipt, checking the absence of premature downloads and
the correct durable grant identity on explicit retry. Existing protected
boundary, authorization and late-response tests remain unchanged.
Fresh hosted CI is required; no API, production activation, storage,
or authority policy change is included.
