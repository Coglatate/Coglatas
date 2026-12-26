// Bounded relational tally of valid, unweighted responses from PR #3266.
abstract sig Choice {}
one sig A, B, C extends Choice {}

sig Response {
  choice: one Choice
}

fun recorded[omitted: set Response]: Response -> Choice {
  (Response - omitted) <: choice
}

pred countsMatch[entries: Response -> Choice] {
  all option: Choice | #(entries.option) = #(choice.option)
  add[add[#(entries.A), #(entries.B)], #(entries.C)] = #Response
}

pred RepeatedChoiceIsReachable {
  some disj first, second: Response | first.choice = second.choice
}

assert CompleteTally {
  countsMatch[recorded[none]]
}

assert DroppedBStillCounts {
  countsMatch[recorded[choice.B]]
}

run RepeatedChoiceIsReachable for 3 but exactly 2 Response, 4 Int expect 1
check CompleteTally for 3 but 4 Int expect 0
check DroppedBStillCounts for 3 but exactly 1 Response, 4 Int expect 1
