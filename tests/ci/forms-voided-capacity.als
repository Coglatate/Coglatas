open util/ordering[State]

sig Intent {}
abstract sig Action {}
one sig Accepted, Voided, Declined extends Action {}

sig State {
  recorded: set Intent,
  voided: set Intent,
  action: lone Action,
  target: lone Intent
}

pred trace[accountVoided: Int] {
  no first.(recorded + voided)
  no first.action
  no first.target

  all later: State - first |
    let earlier = later.prev |
    let used = (accountVoided = 1 => earlier.recorded else earlier.recorded - earlier.voided) |
    one later.target and (
      (later.action = Accepted and
        later.target not in earlier.recorded and no used and
        later.recorded = earlier.recorded + later.target and later.voided = earlier.voided)
      or
      (later.action = Voided and
        later.target in earlier.recorded - earlier.voided and
        later.recorded = earlier.recorded and later.voided = earlier.voided + later.target)
      or
      (later.action = Declined and
        later.target not in earlier.recorded and some used and
        later.recorded = earlier.recorded and later.voided = earlier.voided)
    )
}

// Establish that accept, void, and a later attempt are actually reachable.
pred DecliningAfterVoidIsReachable {
  trace[1]
  first.next.action = Accepted
  first.next.next.action = Voided
  last.action = Declined
}

assert VoidMaintainsCumulativeCapacity {
  trace[1] implies all state: State | lone state.recorded
}

assert CountingOnlyVisibleResponsesMaintainsCapacity {
  trace[0] implies all state: State | lone state.recorded
}

run DecliningAfterVoidIsReachable for 4 but exactly 4 State, exactly 2 Intent, 4 Int expect 1
check VoidMaintainsCumulativeCapacity for 4 but exactly 4 State, exactly 2 Intent, 4 Int expect 0
check CountingOnlyVisibleResponsesMaintainsCapacity for 4 but exactly 4 State, exactly 2 Intent, 4 Int expect 1
