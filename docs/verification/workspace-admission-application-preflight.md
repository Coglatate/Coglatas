# Workspace admission Application preflight and credential candidate

Status: **UNWIRED / NO_AUTHORIZATION_OR_RUNTIME_APPROVAL**.

Independent sibling of #3025. The initial proposal is restricted to active,
authenticated Tenant accounts without an existing Workspace membership. A
verified identity must come from an independently qualified source; no
generic verified-email property was established in the current account model.
No fallback from a claimed email, domain or a shared link is permitted.
Issuance/review/revocation require a current active Workspace Owner/Admin.
System-role claims alone do not grant this new authority.

The authority reader contract requires current persisted account/session,
Tenant/Workspace and membership facts, and explicit verified identity evidence.
The preflight checks returned scope and session binding and refuses a
changed request context after the awaited read. It is not an atomic mutation
authorization boundary. Future store integration must obtain these facts and
perform current authority/eligibility checks inside the transaction with the
existing membership command and audit/invalidation. No reader adapter,
registration or endpoint is supplied here.

The credential utility issues a canonical 256-bit opaque token, hashes it
under a distinct namespace via the existing SHA-256 hasher contract and
compares a canonical stored hash in constant time. The issuance result must
never be logged or serialized wholesale; both credential properties are excluded
from default JSON serialization as a narrow accidental-disclosure guard. The future issuer must persist only
the hash, return the raw value only after a proven commit, bind the lookup to
current scoped state, and enforce rate limits and no-store responses.
Token handling, browser route and QR transport need separate acceptance.

Tests use synthetic state. No membership, session, automatic enrollment,
public route, production migration, RLS or feature activation is introduced.
