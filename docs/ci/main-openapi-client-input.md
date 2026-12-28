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
existing workflow steps. Removing the standalone upload rolls back the
pilot. Kiota version pinning, generation and wire verification remain under
#772.
