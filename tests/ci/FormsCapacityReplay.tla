--------------------------- MODULE FormsCapacityReplay ---------------------------
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Keys, Payloads, Capacity, MaxRequests, TestCapacityFirst
VARIABLES history, receiptByKey

Init ==
  /\ history = <<>>
  /\ receiptByKey = [key \in Keys |-> 0]

Submit(key, payload) ==
  LET receipt == receiptByKey[key]
      full == Cardinality({k \in Keys : receiptByKey[k] # 0}) = Capacity
      outcome == IF receipt # 0 THEN
                   IF history[receipt].payload # payload THEN "conflict"
                   ELSE IF TestCapacityFirst /\ full THEN "exhausted" ELSE "replayed"
                 ELSE IF full THEN "exhausted" ELSE "accepted"
      returned == CASE outcome = "accepted" -> Len(history) + 1
                       [] outcome = "replayed" -> receipt
                       [] OTHER -> 0
  IN /\ Len(history) < MaxRequests
     /\ history' = Append(history, [key |-> key, payload |-> payload, outcome |-> outcome, receipt |-> returned])
     /\ receiptByKey' = IF outcome = "accepted" THEN [receiptByKey EXCEPT ![key] = returned]
                         ELSE receiptByKey

Next == (\E key \in Keys, payload \in Payloads : Submit(key, payload))
        \/ (Len(history) = MaxRequests /\ UNCHANGED <<history, receiptByKey>>)

AcceptedBefore(index) == {n \in 1..(index - 1) : history[n].outcome = "accepted"}

\* Reference uses the preceding observed events rather than the receipt map.
ResponseContract ==
  \A index \in 1..Len(history) :
    LET step == history[index]
        before == AcceptedBefore(index)
        matchingKey == {n \in before : history[n].key = step.key}
    IN IF matchingKey = {} THEN
         IF Cardinality(before) < Capacity THEN
           step.outcome = "accepted" /\ step.receipt = index
         ELSE step.outcome = "exhausted" /\ step.receipt = 0
       ELSE \E n \in matchingKey :
         IF history[n].payload = step.payload THEN
           step.outcome = "replayed" /\ step.receipt = n
         ELSE step.outcome = "conflict" /\ step.receipt = 0

DurableStateContract ==
  LET accepted == AcceptedBefore(Len(history) + 1)
  IN /\ Cardinality(accepted) <= Capacity
     /\ \A key \in Keys :
          LET rows == {n \in accepted : history[n].key = key}
          IN rows = IF receiptByKey[key] = 0 THEN {} ELSE {receiptByKey[key]}

================================================================================
