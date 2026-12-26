# AQ Azure VM continuous deployment

This opt-in pipeline deploys the exact licensed runtime produced by a successful
current Main CI push (or a Qodana-only failed run under the explicit synthetic-data test exception described below). It does not build the Angular or runtime image on the VM,
publish the licensed image publicly, silently enable any AQ feature flags or
certify the release. It does not supersede the existing AQ acceptance decision. Keep
AQ_AZURE_CD_ENABLED unset until the owner approves the applicable deployment
scope and verifies the target with synthetic data. This is a new single-tenant
Coglatas deployment, not an AQ-only API or separate executable. It is not an
in-place migration of existing Sakura or GCP volumes.

## Prerequisites

- A dedicated x86-64 Ubuntu Azure VM with Docker Engine, Compose v2, Azure CLI,
  Git, Python 3, curl, tar, flock and the Azure VM agent. Allow outbound HTTPS,
  DNS and Cloudflare Tunnel connectivity. Use a persistent disk with space for
  the loaded images, incoming bundles, PostgreSQL, uploads and backups.
- No inbound public HTTP, PostgreSQL or SSH is required by the CD. Use Azure
  administrative access to configure the host. The origin is bound only to
  127.0.0.1:18080. Reserve Docker subnet 172.30.51.0/24 on this dedicated host;
  the trusted immediate proxy is its gateway, not an entire private CIDR.
- A private Azure Blob container. The GitHub OIDC identity gets Storage Blob
  Data Contributor on this container and Run Command permission on the exact VM
  (Virtual Machine Contributor on that VM is a broader built-in alternative).
  The VM's system-assigned identity gets Storage Blob Data Reader on this
  container only. Do not use storage account keys or SSH secrets. Keep anonymous
  access disabled; public network access to the authenticated storage endpoint
  must be available from the hosted runner and VM. Configure an artifact
  retention lifecycle and a separate encrypted, access-controlled backup target.
- A GitHub environment named aq-azure-production with deployment branches
  restricted to main and owner-required review, including prevention of
  self-review where available. Configure the Azure federation subject for the
  actual GitHub OIDC subject format and this exact environment, audience
  api://AzureADTokenExchange, issuer https://token.actions.githubusercontent.com.
  Name-based subject: repo:Coglatate/Coglatas:environment:aq-azure-production.
  For an immutable or customized subject, use the exact configured claim instead.
- Environment secrets AZURE_CLIENT_ID, AZURE_TENANT_ID, AZURE_SUBSCRIPTION_ID;
  environment variables AZURE_RESOURCE_GROUP, AZURE_VM_NAME,
  AZURE_STORAGE_ACCOUNT, AZURE_STORAGE_CONTAINER. The existing protected
  syncfusion-licensed-build environment remains responsible for Main CI.
- Repository variable AQ_AZURE_CD_ENABLED=true is the explicit CD opt-in.
  Unset it to stop new automatic and manual deployment jobs. This does not
  cancel an already running VM operation or withdraw the existing route.
- Repository variable `AQ_AZURE_CD_TEST_ONLY=true` permits deployment to the
  owner-designated synthetic-data test target when the completed Main CI run
  failed only in the two named Qodana jobs. All non-Qodana failures still block
  deployment; required runtime, build, frontend, security, specification and
  functional checks must succeed. Unset this variable before admitting real
  users. The protected environment, reviewer approval, OIDC and release gates
  are unchanged; Main CI itself still reports Qodana failures.

## Host configuration

Create /srv/coglatas-aq as root with mode 0700. Create deploy.env from the
example in this directory, owned by root with mode 0600. Use a unique high
entropy hexadecimal DB_PASSWORD and the real DNS hostname. Never source or
commit the environment file. The database password must remain stable across
deployments; change it only through a separately coordinated database operation.
For a new Azure database use AQ_TENANT_SLUG=default, the slug inserted by
MultiTenantFoundation. For an existing database the configured slug must match
an active, nondeleted tenant. The preflight checks the existing tenant before
stopping the app; it does not rename or create an alternate tenant. The
historical Azure example used aq, which is incompatible with a fresh migrated
database. Correct that configuration only after checking the actual tenant.
Keep the default tenant slug stable.
AQ_ENABLE_PUBLIC_SURVEYS defaults to false and maps to the runtime setting
AQ__EnablePublicSurveys. Only set it true after separate owner approval and
the public-route checks in docs/verification/aq-restricted-pilot-admission.md.

### Recover a published survey returning HTTP 404

A successful page load is not evidence of public API admission. Check the
nonsecret setting on the actual application container using the existing
deployment project and release files:

```sh
sudo docker ps --filter label=com.docker.compose.project=coglatas-aq \
  --filter label=com.docker.compose.service=app --format '{{.ID}}'
# For the uniquely identified running application container:
sudo docker exec <container-id> printenv AQ__EnablePublicSurveys
```

If the service was approved for public survey intake but the flag is missing
or false, the authorized operator should correct only
`AQ_ENABLE_PUBLIC_SURVEYS=true` in the root-only host deploy.env, retain the
existing database, tenant slug and keys, and dispatch the normal protected
Azure CD against an admitted exact Main candidate. Do not regenerate survey
codes or recreate volumes. If the flag is already true, investigate the
current publication/code binding, active tenant and workspace, and live
runtime identity instead of changing the switch. Use a separately approved
synthetic entry for read-and-submit smoke tests; never submit test data to a
live participant survey. New deployments verify the container setting matches
the rendered configuration and retain only the boolean in
`public-surveys-setting` alongside the root-only release evidence. This does
not itself prove public response availability or authorize activation.


`AQ_ENABLE_WORKSPACE_SURVEY_EXPORTS` defaults to `false`. An admitted test
deployment can set it to `true` to use the Workspace Survey CSV routes with
the production application runtime. The setting uses a dedicated subdirectory
in the persistent uploads volume. Its Linux filesystem must support the
durable claim adapter. The operator starts generation or retries it from the
export status panel. Verify download with synthetic data and an authorized
Workspace account. Monitor storage consumption and use the approved durable
export retention procedure for stored artifacts.
The deployment does not grant access to held features or imply release GO.
The optional initial admin seed uses the
existing supported bootstrap contract; set its three account fields and enable
it for first startup only. Disable the seed and remove its password after
provisioning; redeploy to remove the bootstrap settings from the container.

Install cloudflared using its official package and install a named,
remotely-managed Cloudflare Tunnel as a host system service. Keep the token
on the VM, not in GitHub. Configure the DNS hostname in AQ_PUBLIC_HOST to
route to http://127.0.0.1:18080 (not HTTPS to the origin); preserve the public
Host and HTTPS forwarded scheme, redirect HTTP to HTTPS at Cloudflare, and
bypass caching for authenticated and API traffic. Do not use a Quick Tunnel.
Do not admit real users until the applicable owner and release gates are met.
This CD checks the public HTTPS readiness and CSRF endpoint without a Cloudflare
Access service token; an Access-protected route needs a separately approved
probe adaptation before enabling CD.

## First deployment and updates

After merging the deployment PR, configure the environment and VM. Confirm the
current Main CI completed and satisfies the admission policy above, and its main-build-artifacts artifact
is available (currently retained seven days). Enable the repository variable
and run AQ Azure CD manually from main, approving the environment job. Later Main pushes start a read-only gate that polls the exact push's Main CI
run (up to three hours) and deploys only if the admission policy passes.
A non-eligible or superseded run does not deploy; if CI is subsequently rerun
and becomes eligible, manually dispatch AQ Azure CD from main. A non-eligible CI, superseded
Main, mismatched producer SHA, invalid transfer hash, mismatched Docker image
ID, failed migration or failed readiness/security probe must not receive an
AQ_DEPLOY_OK acknowledgement.

The VM serializes deployments, downloads the private bundle using its managed
identity, verifies the SHA-256 bundle and image identity, pulls pinned
prerequisites, stops the app, saves a database dump and upload/key archive for
existing databases, migrates from the same Main source, and starts the exact
image. No automatic volume deletion, prune, database downgrade or rollback
is performed. A failed post-stop operation stops the unverified application and requires
operator recovery. It verifies the live container image ID, public readiness,
HSTS and Secure cookie issuance. State is under /srv/coglatas-aq; current and
last-success refer to the last successful release, not necessarily the live
container after a failed deployment. Inspect actual Docker state as well.

Check the dedicated project's containers with docker ps --filter
label=com.docker.compose.project=coglatas-aq. Inspect root-only receive.log
under releases/ and pre-deployment archives under backups/. The local
backups and archive-list checks are not a restore drill. Establish off-host
backup retention, tested restoration, and recovery procedures before real data.
If an update fails, stop admission, inspect the VM and migration state, and
perform an owner-approved compatible recovery. Never automatically roll back
an image across an uncertain or changed database schema. A VM Run Command has
a finite execution limit; investigate an uncertain timeout before retrying.
The action can return either a combined Linux provisioning result with
explicit stdout/stderr sections or separate component stdout/stderr results.
The CI verifier requires a successful result, exactly one matching commit and
bundle digest receipt in stdout, and no remote stderr; it rejects ambiguous,
failed, or malformed responses without logging raw remote output. If the VM
has the matching successful receipt and healthy containers but acknowledgement
fails, investigate that boundary before triggering another deployment. Disable
the CD opt-in before merging a repair if an automatic deployment is not desired.

The first deployment must separately exercise public HTTPS sign-in, role and
tenant isolation, AQ survey lifecycle, file storage and restart persistence,
and recovery with synthetic data. A successful CD receipt alone is not an
AQ release GO decision or evidence of production capacity. The existing
Main CI, required checks, release supply-chain workflow, and held capabilities
remain unchanged. The governance registry explicitly scopes the new OIDC
permission to the protected deploy job; this addition requires owner review.

## Static qualification

Run bash deploy/azure/test-contract.sh on a Docker Compose v2 host. The
independent unprivileged contract workflow does not contact Azure or request
secrets. It checks shell syntax and the rendered Compose boundary; live
Azure, Cloudflare, migration and authenticated browser verification are
separate. The contract also tests the shared candidate checker with synthetic
GitHub API responses; the test does not contact GitHub or Azure.

References:
- https://learn.microsoft.com/azure/developer/github/connect-from-azure-openid-connect
- https://learn.microsoft.com/azure/virtual-machines/linux/run-command
- https://developers.cloudflare.com/tunnel/get-started/
