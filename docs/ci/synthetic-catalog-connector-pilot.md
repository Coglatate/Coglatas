# Synthetic catalog connector pilot

The versioned [catalog contract](../../scripts/ci/fixtures/connector-pilot/catalog-v1.openapi.json)
is the single synthetic vendor input for this experiment. The first-party
Coglatas API continues to use the existing Main CI OpenAPI producer.

The catalog exposes one read-only GET. It accepts an optional opaque
cursor and returns a required items array with a required nullable next
cursor. Each item has a required string ID. An omitted label is unspecified
and an explicit null records a clear. HTTP 429 maps to the generated catalog
error carrying the vendor code. Credentials, retry policy, and product
permission decisions are outside the fixture.

## Reproduction

In each of two fresh trial directories, copy `catalog-v1.openapi.json`
under that same name. Generate transport and fixtures using the provisioned
Kiota 1.40.0 candidate from #772 and Python:

```bash
kiota generate --openapi catalog-v1.openapi.json --output client \
  --language CSharp --namespace-name Coglatas.ConnectorPilot \
  --class-name CatalogClient --include-path '/v1/items#GET' --clean-output
python3 "$REPO/scripts/ci/fixtures/connector-pilot/generate-fixtures.py" fixtures
```

Compare the C# files, Kiota lock, and fixture JSON bytes between directories.
Keep generator logs local. Create a temporary .NET 11 console project at
the trial root, use `catalog-wire.cs` as its `Program.cs`, and reference
exactly `Microsoft.Kiota.Bundle [2.2.0]` in that project. Generate its package
lock, restore in locked mode and run `dotnet run --no-restore -- fixtures`.
The test asserts request cursor behavior, both page boundaries, the
independently specified raw label distinction, and the typed 429.
To repeat the presence probe with Kiota's backing store, generate into
another trial directory with `--backing-store` and run the same fixture
with `dotnet run --no-restore -p:DefineConstants=KIOTA_BACKING_STORE -- fixtures`.

## Decision

Adopt the fixture extraction pattern for this isolated pilot. Require
revision-bound evidence and approval before packaging a production
generator. Defer this generated transport as a semantic adapter. Kiota
collapses omitted and explicit-null labels into the same model value and
keeps no presence flag. The backing-store variant also omitted the label
key in both cases. A consumer that needs this distinction must retain
it at the raw wire boundary. C# and Angular consumers can already share
the generated raw examples for those checks.

Two independent runs produced the same six C# files, Kiota lock, and three
fixtures. The generated client compiled and passed the local harness.
Changing the required item field from `id` to `itemId` and regenerating
made the independent harness fail to compile at the expected references.
The pilot replaces manual fixture copies and produces the request builders
and wire DTOs. There was no maintained handwritten adapter for this
synthetic connector to measure against. The pilot has no runtime consumer
and can be removed with one revert.
