# Federation decision for review (#3875, #3876)

Retain local session validation. Defer external authentication until an owner
selects a tenant and provider profile. No live provider, endpoint, credential,
key store or production configuration is involved.

## What the pilot measures

Run `dotnet run --project experiments/iam/identity -p:BuildInParallel=false`.
The pilot uses the installed Microsoft.AspNetCore.App shared framework and
ephemeral data protection. Synthetic input starts **after** provider validation.
The tenant allowlist and exact issuer/subject pair select a single local account.
A matching email cannot link an unknown subject. A conflicting link fails closed.
Separate request scopes exercise actual cookie issuance and authentication,
including denial after membership suspension, account disablement or session
revocation. The directory and session are single-account fixtures in memory.
The issuer check tests local trust selection only.

In Coglatas, IAuthService already covers invites, login, credential changes
and logout. AuthenticationCookieSignIn binds the local session and user.
DbSessionCookieAuthenticationEvents checks the current session and role and
refreshes capability claims with route-specific membership requirements.
The pilot uses a synthetic validation callback. It does not exercise those
production classes, browser behavior, a database or remote protocols.

## Responsibility and admission

| Candidate | Decision for the next experiment |
| --- | --- |
| Existing cookies and DB sessions | Reuse after admission. Keep self-service session revocation with #530. |
| ASP.NET Core Identity | Compare stores and recovery for account management only if session invalidation, invitation and password migration are specified. |
| [ASP.NET Core OIDC](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/configure-oidc-web-authentication) | First client candidate for one trusted provider. Require an isolated callback test before adding a package. |
| [OpenIddict](https://documentation.openiddict.com/) | Evaluate client complexity for multiple profiles. No approved requirement to issue tokens or operate an authorization server. |
| [Keycloak](https://www.keycloak.org/docs/latest/server_admin/) | Consider managed or self-hosted brokering for multiple IdPs only with an operator, outage plan and recovery drill. |
| [Sustainsys.Saml2](https://saml2.sustainsys.com/en/v2/asp.net-core.html) | Defer until a SAML-only tenant justifies direct integration over brokering. |
| [Fido2NetLib](https://github.com/passwordless-lib/fido2-net-lib) | Compare local passkey enrollment and recovery with provider MFA before selecting credential custody. |

No external candidate was installed. Exact versions, compatibility, terms,
maintenance and transitive review remain open under #804. Workload credentials,
rotation and revocation (#3877) and SCIM directory changes (#3881) require
separate lifecycle tests. Neither is a login flow.

## Required before activation

1. Bind server-selected tenant and configured provider to a single-use challenge.
   Verify protocol middleware rejects invalid issuer, audience, nonce, callback,
   state, correlation and replay against a disposable local IdP. Exercise CSRF
   controls and local return URLs. None of these protocol cases ran here.
2. Require authenticated confirmation for linking and enforce unique mappings
   transactionally. Show a generic failure for conflicts or unavailable accounts.
   Keep audited recovery independent of a failed provider. Issue a fresh local
   session only after current tenant admission. Never copy remote roles.
3. Test local logout and provider logout separately, including provider outage,
   membership removal, unlinking and revocation of existing sessions. Roll out
   by tenant after approval. Roll back by disabling challenges, rejecting pending
   callbacks and revoking affected sessions while retaining local recovery.
