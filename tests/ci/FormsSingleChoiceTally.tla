---------------------- MODULE FormsSingleChoiceTally ----------------------
EXTENDS Naturals, Sequences, FiniteSets

CONSTANT DropB
VARIABLES responses, counts

Choices == {"A", "B", "C"}
MaxResponses == 3

Init ==
  /\ responses = <<>>
  /\ counts = [choice \in Choices |-> 0]

Accept(choice) ==
  /\ Len(responses) < MaxResponses
  /\ responses' = Append(responses, choice)
  /\ counts' = IF DropB /\ choice = "B"
                THEN counts
                ELSE [counts EXCEPT ![choice] = @ + 1]

Next ==
  \/ \E choice \in Choices : Accept(choice)
  \/ /\ Len(responses) = MaxResponses
      /\ UNCHANGED <<responses, counts>>

TypeInvariant ==
  /\ Len(responses) \in 0..MaxResponses
  /\ \A index \in 1..Len(responses) : responses[index] \in Choices
  /\ counts \in [Choices -> 0..MaxResponses]

CountInvariant ==
  \A choice \in Choices :
    counts[choice] = Cardinality({index \in 1..Len(responses) : responses[index] = choice})

TotalInvariant == counts["A"] + counts["B"] + counts["C"] = Len(responses)
=============================================================================
