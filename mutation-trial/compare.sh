set -euo pipefail
export DOTNET_CLI_TELEMETRY_OPTOUT=1
export DOTNET_NOLOGO=true
dotnet --version
dotnet --list-runtimes
git rev-parse HEAD "$(git merge-base HEAD origin/main)"
for source in FeedbackHistoricalLabels FeedbackNumericStatistics SurveyFeedbackAggregation SurveyFeedbackContracts; do
    cp "src/Coglatas.Application/SurveyFeedback/$source.cs" "mutation-trial/Source/$source.cs"
done
sha256sum mutation-trial/Source/*.cs
dotnet tool install dotnet-stryker --version 5.2.0 --tool-path "$RUNNER_TEMP/stryker" --configfile mutation-trial/NuGet.Config
cd mutation-trial/Tests
dotnet restore --locked-mode --configfile ../NuGet.Config
cp Incumbent.cs "$RUNNER_TEMP/Incumbent.cs"
for arm in incumbent regression; do
    python3 - "$arm" "$RUNNER_TEMP/Incumbent.cs" <<'PY'
from pathlib import Path
import sys
arm, source = sys.argv[1:]
code = Path(source).read_text()
start = code.index("    [Fact]\n    public void " + (
    "AggregationKeepsNullAnswersOutOfTheQuestionDenominator" if arm == "incumbent"
    else "AggregationCountsMultipleChoicesAndLeavesAnUnansweredNumericQuestionEmpty"))
end = code.index("    private static FeedbackValueSnapshot")
Path("Incumbent.cs").write_text(code[:start] + code[end:])
PY
    dotnet test --no-restore --logger 'console;verbosity=normal'
    /usr/bin/time -f "$arm elapsed=%e peak_kib=%M" "$RUNNER_TEMP/stryker/dotnet-stryker" --mutation-level Basic --concurrency 2 --reporter cleartext --reporter json --mutate SurveyFeedbackAggregation.cs
    report=$(find StrykerOutput -name mutation-report.json | sort | tail -1)
    sha256sum "$report"
    cp "$report" "$RUNNER_TEMP/$arm.json"
done
python3 - "$RUNNER_TEMP" <<'PY'
from collections import Counter
import json
from pathlib import Path
import sys

def mutants(arm):
    report = json.loads((Path(sys.argv[1]) / (arm + ".json")).read_text())
    files = [file for path, file in report["files"].items() if Path(path).name == "SurveyFeedbackAggregation.cs"]
    assert len(files) == 1
    file = files[0]
    return {(entry["mutatorName"], json.dumps(entry["location"], sort_keys=True),
             entry.get("replacement", "")): entry for entry in file["mutants"]}

old, new = mutants("incumbent"), mutants("regression")
assert old.keys() == new.keys()
for arm, results in (("incumbent", old), ("regression", new)):
    print(arm, dict(Counter(item["status"] for item in results.values())))
transitions = []
for key in old:
    before, after = old[key], new[key]
    if before["status"] != after["status"]:
        transitions.append((before["status"], after["status"]))
        print("transition", key, before["id"], before["status"], after["status"])
assert transitions == [("NoCoverage", "Killed")], transitions
PY
