# Main CI OpenAPI input for client generation

The Main CI .NET producer generates the OpenAPI 3.1 contract from its
prebuilt assembly, validates it, and stages it with `source-sha`. The
standalone `main-openapi-contract` artifact publishes those same staged files.
This lets client and fixture experiments download the contract for one
revision without transferring the .NET build bundle.

From a checkout of the revision you intend to use, select its exact
successful Main .NET producer run. Download the artifact while it is
available and check the revision before passing the contract to a generator.

```bash
gh run download "$RUN_ID" --name main-openapi-contract --dir artifacts/client-input
test "$(tr -d '\r\n' < artifacts/client-input/source-sha)" = "$(git rev-parse HEAD)"
test -s artifacts/client-input/openapi/coglatas-openapi.json
```

Stop if the artifact or expected revision is unavailable. The standalone
upload is advisory and retains the producer bundle's one-day retention.
The current consumers and contract verification continue through their
existing workflow steps.

## Isolated C# client qualification

Kiota 1.40.0 build `baf6a48ac357dd890745fd6fba110510a4f13a41` is a
candidate under #772. The verifier accepts a provisioned local tool and
compares generated C# files and the Kiota lock from two clean directories.
It also supports comparison with a reviewed manifest for the same revision.
Set `TRIAL` to an existing temporary directory and run:

```bash
python3 scripts/ci/verify-kiota-pilot.py artifacts/client-input \
  --revision "$(git rev-parse HEAD)" --kiota "$KIOTA_EXE" \
  --client-output "$TRIAL/client" > "$TRIAL/generated-evidence.json"
```

For a drift check, supply `--expected` with the reviewed manifest and omit
`--client-output`. The manifest binds the revision, OpenAPI digest, Kiota
build, operations and generated file digests. The pilot selects
`GET /api/auth/me` and `GET /api/v1/core/survey-templates`, and supplies the
base URL through the request adapter. It checks source metadata for cookie
authorization, optional cursor input, the required nullable next cursor,
and the documented 400 and 403 error envelope.

## Generate server fixtures

The fixture exporter uses the existing server DTOs and System.Text.Json.
It needs the repository .NET SDK and normal backend dependencies:

```bash
dotnet run --file scripts/ci/fixtures/emit-server-api-fixtures.cs -- "$TRIAL/fixtures"
node frontend/scripts/verify-server-auth-fixture.mjs "$TRIAL/fixtures"
```

The exporter writes five synthetic JSON responses. Angular, C# and HTTP mock
tests can use those files independently of Kiota. The Angular probe feeds
the generated current-user body through the existing mapper.

## Run the generated read client

For the wire check, create a temporary .NET 11 console project at `$TRIAL`
and place the generated files in `client/`. Copy
`scripts/ci/fixtures/kiota-current-user-wire.cs` to `Program.cs`. Add
`Microsoft.Kiota.Http.HttpClientLibrary [2.2.0]` and
`Microsoft.Kiota.Serialization.Json [2.2.0]` from NuGet.org. These are the
only direct runtime packages for the JSON-only read pilot. Enable
`RestorePackagesWithLockFile`, create the lock, restore in
locked mode, and pass the generated fixture directory to the project:

```bash
dotnet run --project "$TRIAL/Wire.csproj" --no-restore -- "$TRIAL/fixtures"
```

The in-process HTTP handler checks requests, typed decoding of the actual
server DTO bodies, a 401 response, and cancellation. The survey-template
test checks opaque cursor encoding, a final null cursor,
and typed HTTP 400 and 403. Cookie admission and hosted integration depend
on their existing tests.

The local trial used .NET runtime 10.0.16 for Kiota and SDK 11.0.101 for the
client. The locked graph adds three transitive packages to the two direct
references: `Microsoft.Kiota.Abstractions` 2.2.0,
`Microsoft.IO.RecyclableMemoryStream` 3.0.1 and `Std.UriTemplate` 2.0.13.
That reduces the trial runtime graph from nine packages to five. NuGet
signature verification passed for the tool and all five runtime packages.
The package metadata lists MIT for the generator, Kiota libraries and
memory stream package, and Apache-2.0 for the URI template package. A
NuGet.org advisory query of this temporary graph returned zero matches.
The generator
ships its own dependency manifest with 84 entries, including the tool.
Product package adoption and CI enforcement
remain subject to #804 tool and runtime review, including license,
supply-chain and platform evidence. Removing the standalone upload and
pilot files rolls back the experiment.

## Angular evaluation

The current-user operation generated five TypeScript files in the local trial.
Kiota reported Preview maturity and recommended
`@microsoft/kiota-bundle@1.0.0-preview.116`. Angular's existing HttpClient
layer owns cookie and CSRF orchestration. A generated transport adoption
would require separate Angular runtime review and browser compatibility
evidence. Defer that adoption. The backend contract and raw fixtures can
still be used to check the Angular DTO and HTTP boundaries.

## PATCH presence

Keep `PATCH /api/tasks/{taskItemId}` outside the read pilot. To check its
deadline field, generate it twice into a separate temporary console
project using `--include-path '/api/tasks/{taskItemId}#PATCH'`. Use the
namespace `Coglatas.NullablePilot` for the default generation and
`Coglatas.NullableBackingPilot` with `--backing-store` for the second.
Compile the generated files with `kiota-task-deadline-wire.cs` as the
console entry point, referencing Application and Domain, and restore
`Microsoft.Kiota.Bundle [2.2.0]` in locked mode for this separate
default-serializer comparison. It serializes locally
and checks the resulting JSON using the server's real
`TaskUpdateDetailsRequest` converter. It sends no HTTP request.

The default writer omits a null deadline even after an explicit assignment.
The backing-store writer proxy preserves omission, explicit clearing and a
populated deadline. This result covers request serialization. The connector
response probe in #3861 still loses the distinction while parsing JSON.
Any mutation adoption needs separate validation of request and response
types, CSRF, and retry policy.
