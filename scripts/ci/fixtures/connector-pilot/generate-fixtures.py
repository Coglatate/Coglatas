"""Extract synthetic local fixture bodies from the versioned catalog contract."""
import argparse
import json
from pathlib import Path

CONTRACT = Path(__file__).with_name("catalog-v1.openapi.json")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New directory for generated fixtures.")
    args = parser.parse_args()
    document = json.loads(CONTRACT.read_bytes())
    responses = document["paths"]["/v1/items"]["get"]["responses"]
    args.output.mkdir()
    for status, name in (("200", "first"), ("200", "last"), ("429", "limited")):
        body = responses[status]["content"]["application/json"]["examples"][name]["value"]
        (args.output / f"{status}-{name}.json").write_bytes(
            (json.dumps(body, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")
        )


if __name__ == "__main__":
    main()
