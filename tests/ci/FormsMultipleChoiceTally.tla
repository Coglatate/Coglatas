--------------------- MODULE FormsMultipleChoiceTally ----------------------
EXTENDS Naturals, Sequences, FiniteSets

CONSTANT DropBOnMultipleSelections
VARIABLES responses, counts, answered

Choices == {"A", "B", "C"}
MaxResponses == 2
SelectionSets == SUBSET Choices

Init ==
  /\ responses = <<>>
  /\ counts = [choice \in Choices |-> 0]
  /\ answered = 0

Submit(selection) ==
  /\ Len(responses) < MaxResponses
  /\ responses' = Append(responses, selection)
  /\ counts' = [choice \in Choices |->
       counts[choice] +
         IF choice \in selection
            /\ ~(DropBOnMultipleSelections /\ choice = "B" /\ Cardinality(selection) > 1)
         THEN 1 ELSE 0]
  /\ answered' = answered + IF selection = {} THEN 0 ELSE 1

Next ==
  \/ \E selection \in SelectionSets : Submit(selection)
  \/ /\ Len(responses) = MaxResponses
     /\ UNCHANGED <<responses, counts, answered>>

TypeInvariant ==
  /\ Len(responses) \in 0..MaxResponses
  /\ \A index \in 1..Len(responses) : responses[index] \in SelectionSets
  /\ counts \in [Choices -> 0..MaxResponses]
  /\ answered \in 0..MaxResponses

CountInvariant ==
  \A choice \in Choices :
    counts[choice] = Cardinality({index \in 1..Len(responses) : choice \in responses[index]})

AnswerInvariant ==
  answered = Cardinality({index \in 1..Len(responses) : responses[index] # {}})
=============================================================================
