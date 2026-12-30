// Valid normalized responses, including an empty selection for an omitted answer.
abstract sig Choice {}
one sig A, B, C extends Choice {}

sig Response {
  selected: set Choice
}

fun droppedBEntries: Response -> Choice {
  selected - {response: Response, option: B | #(response.selected) > 1}
}

pred talliesMatch[entries: Response -> Choice, answeredCount: Int] {
  all option: Choice | #(entries.option) =
    (sum response: Response | (option in response.selected => 1 else 0))
  answeredCount = (sum response: Response | (some response.selected => 1 else 0))
  add[add[#(entries.A), #(entries.B)], #(entries.C)] =
    (sum response: Response | #(response.selected))
}

pred OptionalOmissionAndMultipleSelectionAreReachable {
  some disj omitted, answered: Response | no omitted.selected and #(answered.selected) > 1
}

assert CompleteTally {
  talliesMatch[selected, #(selected.Choice)]
}

assert DroppedBStillCounts {
  talliesMatch[droppedBEntries, #(selected.Choice)]
}

// A correct selection relation still fails if omissions enter the denominator.
assert CountingOmissionsStillMatches {
  OptionalOmissionAndMultipleSelectionAreReachable implies talliesMatch[selected, #Response]
}

run OptionalOmissionAndMultipleSelectionAreReachable for 3 but exactly 2 Response, 4 Int expect 1
check CompleteTally for 3 but 2 Response, 4 Int expect 0
check DroppedBStillCounts for 3 but exactly 1 Response, 4 Int expect 1
check CountingOmissionsStillMatches for 3 but exactly 2 Response, 4 Int expect 1
